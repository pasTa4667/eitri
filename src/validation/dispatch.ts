import { isDeepStrictEqual } from 'node:util';
import { ControlError, digest, fail } from '../domain.ts';
import type {
  Action,
  AdmittedCheckRequest,
  Case,
  Check,
  CheckCallbackResult,
  CheckExecution,
} from '../domain.ts';
import { FrozenBrowserValidator, frozenBrowserRequest } from '../frozen-browser.ts';
import type { FrozenBrowserAcceptance, FrozenBrowserConsumption } from '../frozen-browser.ts';
import { sha256 } from '../workspace.ts';
import type { SavedReceipt, WorkspaceStore } from '../workspace.ts';
import { sameAction } from './action-source.ts';
import type { NativeExecutionAnchor } from './browser-check.ts';
import { parseCheckExecution } from './check-execution.ts';
import { checkpointEvidence } from './checkpoint.ts';
import type { ValidationRecords } from './records.ts';
import type { ActionSources } from './source.ts';
import type {
  DispatchedCheckExecution,
  OfflineActionWorkspace,
  OfflineWorkerJournalOptions,
  OfflineWorkspaceOptions,
} from './types.ts';
import { captureWorkerExecutionAnchor, sourceAuthorityValue } from './worker-facts.ts';
import { WorkerExecutionScope } from './worker-execution-scope.ts';
import type { WorkerJournal } from './worker-journal.ts';

export type CheckAdapter = (
  request: AdmittedCheckRequest,
  source?: OfflineActionWorkspace,
) => Promise<CheckCallbackResult>;

export type DispatchOptions = Readonly<{
  offlineWorkspace?: OfflineWorkspaceOptions;
  offlineWorkerJournal?: OfflineWorkerJournalOptions;
  offlineWorkerAcceptance?: true;
  offlineWorkerConsumption?: true;
  check?: CheckAdapter;
}>;

export type CheckAllowance = Readonly<{ c: Case; deadlineAt: number; remainingMs: number }>;

export type DispatchPorts = Readonly<{
  serial<T>(work: () => Promise<T>): Promise<T>;
  workspaces(): WorkspaceStore;
  // Today's Controller.checkAllowance (ADR-0007 authority port).
  authorize(id: string, action: Action, signal?: AbortSignal): CheckAllowance;
  // The check-stop session transition; always reports an uncertain execution.
  stop(id: string, action: Action, reason: string): CheckExecution;
  fault(point: string, id: string): void;
}>;

// Check dispatch: from an admitted tool action to a dispatched check execution or a stop.
export class CheckDispatch {
  private options: DispatchOptions;
  private records: ValidationRecords;
  private sources: ActionSources;
  private workers: WorkerJournal;
  private ports: DispatchPorts;
  constructor(
    options: DispatchOptions,
    records: ValidationRecords,
    sources: ActionSources,
    workers: WorkerJournal,
    ports: DispatchPorts,
  ) {
    this.options = options;
    this.records = records;
    this.sources = sources;
    this.workers = workers;
    this.ports = ports;
  }
  captureConsumedAuthority(id: string, supplied: Action, signal: AbortSignal) {
    const action = structuredClone(supplied);
    const capture = () => {
      const { c } = this.ports.authorize(id, action, signal);
      const source = this.records.source(id, action.id);
      if (
        source.state !== 'selected' ||
        !sameAction(source.action, action) ||
        (source.kind !== 'baseline' && source.kind !== 'browser') ||
        !source.workerIntent ||
        !source.workerExecutionFacts
      )
        return fail('consumed-check-authority-unavailable');
      const workspace = this.records.binding(id);
      const revision =
        source.kind === 'baseline'
          ? (c.base ?? (workspace.state === 'ready' ? workspace.baseRevision : null))
          : c.candidate;
      if (!revision || source.frozen.revision !== revision) fail('consumed-check-revision-changed');
      const binding = this.records.workerJournalBinding();
      const anchor: NativeExecutionAnchor = {
        action,
        kind: source.kind,
        frozen: source.frozen,
        intent: source.workerIntent,
        binding: {
          version: 1,
          ownerId: binding.ownerId,
          configurationDigest: binding.configurationDigest,
        },
        facts: source.workerExecutionFacts,
      };
      return structuredClone({ anchor, source, binding });
    };
    const original = capture();
    return {
      anchor: structuredClone(original.anchor),
      assertCurrent: () => {
        if (!isDeepStrictEqual(capture(), original)) fail('consumed-check-authority-changed');
      },
    };
  }
  validateAction(id: string, action: Action) {
    try {
      this.ports.authorize(id, action);
    } catch (error) {
      this.ports.stop(
        id,
        action,
        error instanceof ControlError ? error.code : 'check-dispatch-denied',
      );
      throw error;
    }
  }
  async dispatch(
    id: string,
    action: Action,
    kind: Check['kind'],
    signal: AbortSignal,
  ): Promise<DispatchedCheckExecution> {
    let request: AdmittedCheckRequest;
    let source: OfflineActionWorkspace | undefined;
    const edits: SavedReceipt[] = [];
    let live = true;
    let workerScope: WorkerExecutionScope | undefined;
    let callbackSettled = false;
    const consumption: {
      observation:
        | { state: 'not-completed' | 'failed' }
        | { state: 'completed'; value: FrozenBrowserConsumption };
    } = { observation: { state: 'not-completed' } };
    const callback = this.options.check;
    const revoke = () => {
      live = false;
      if (workerScope) this.workers.revoke(action, workerScope);
    };
    try {
      this.ports.fault('before-check-dispatch', id);
      let allowance = this.ports.authorize(id, action, signal);
      if (allowance.c.status !== 'running') fail('check-dispatch-denied');
      if (!callback) return this.ports.stop(id, action, 'validation-not-configured');
      if (this.options.offlineWorkspace) {
        source = await this.sources.select(id, action, kind, signal, () => live);
        if (kind === 'checkpoint') {
          const selected = source;
          source = Object.freeze({
            ...selected,
            edit: async (expected, input) => {
              const receipt = await selected.edit(expected, input);
              edits.push(structuredClone(receipt));
              return receipt;
            },
          });
        }
        allowance = this.ports.authorize(id, action, signal);
      }
      const { c, remainingMs } = allowance;
      if (c.status !== 'running') fail('check-dispatch-denied');
      if (this.options.offlineWorkerJournal && (kind === 'baseline' || kind === 'browser')) {
        const selected = this.records.source(id, action.id);
        if (selected.state !== 'selected' || selected.workerIntent)
          return fail('invalid-worker-intent');
        const workerRequest = frozenBrowserRequest({
          frozen: selected.frozen,
          action: { caseId: id, actionId: action.id, epoch: action.epoch },
          scenarioId: this.options.offlineWorkspace!.workerScenarioId!,
          role: kind === 'baseline' ? 'baseline' : 'candidate',
          allowanceMs: Math.min(60_000, remainingMs),
        });
        this.records.saveSource({
          ...selected,
          workerIntent: { request: workerRequest, requestDigest: digest(workerRequest) },
        });
        this.ports.fault('after-worker-intent', id);
        if (this.options.offlineWorkerAcceptance) {
          const retained = sourceAuthorityValue(this.records.source(id, action.id));
          const assertCurrentAuthority = (): true => {
            this.sources.authority(id, action, signal, () => live);
            if (
              !isDeepStrictEqual(sourceAuthorityValue(this.records.source(id, action.id)), retained)
            )
              fail('worker-acceptance-source-changed');
            return true;
          };
          if (this.options.offlineWorkerConsumption) {
            const capture = captureWorkerExecutionAnchor(
              this.records.source(id, action.id),
              this.records.workerJournalBinding(),
            );
            workerScope = new WorkerExecutionScope(
              workerRequest,
              () =>
                this.ports.serial(async () => {
                  assertCurrentAuthority();
                  const binding = this.options.offlineWorkerJournal!;
                  return FrozenBrowserValidator.open({
                    directory: binding.directory,
                    workspace: this.ports.workspaces(),
                    mode: 'consumption-only',
                    expectedIdentity: {
                      ownerId: binding.ownerId,
                      configurationDigest: sha256(binding.configurationDigest),
                    },
                  });
                }),
              () => {
                assertCurrentAuthority();
                return this.ports.authorize(id, action, signal).remainingMs;
              },
              (observation) => this.workers.retainFacts(capture, observation),
            );
            this.workers.scopes.set(action, workerScope);
            source = Object.freeze({
              ...source!,
              workerAcceptance: Object.freeze({ accept: workerScope.accept }),
              workerConsumption: Object.freeze({
                consume: () => {
                  const observed = workerScope!.consume().then(
                    (value) => {
                      if (consumption.observation.state !== 'failed')
                        consumption.observation = {
                          state: 'completed',
                          value: structuredClone(value),
                        };
                      return value;
                    },
                    (error: unknown) => {
                      consumption.observation = { state: 'failed' };
                      throw error;
                    },
                  );
                  void observed.catch(() => {});
                  return observed;
                },
              }),
            });
          } else
            source = Object.freeze({
              ...source!,
              workerAcceptance: Object.freeze({
                accept: () =>
                  this.ports.serial(async () => {
                    assertCurrentAuthority();
                    const binding = this.options.offlineWorkerJournal!;
                    const journal = await FrozenBrowserValidator.open({
                      directory: binding.directory,
                      workspace: this.ports.workspaces(),
                      mode: 'acceptance-only',
                      expectedIdentity: {
                        ownerId: binding.ownerId,
                        configurationDigest: sha256(binding.configurationDigest),
                      },
                    });
                    let accepted: FrozenBrowserAcceptance;
                    try {
                      assertCurrentAuthority();
                      accepted = await journal.accept(workerRequest, assertCurrentAuthority);
                      assertCurrentAuthority();
                    } finally {
                      await journal.close();
                    }
                    assertCurrentAuthority();
                    return accepted;
                  }),
              }),
            });
        }
      }
      const entry = this.ports.authorize(id, action, signal);
      if (entry.c.status !== 'running') fail('check-dispatch-denied');
      request = Object.freeze({
        caseId: id,
        actionId: action.id,
        epoch: action.epoch,
        kind,
        deadlineAt: entry.deadlineAt,
        remainingMs: entry.remainingMs,
        signal,
      });
    } catch (error) {
      revoke();
      return this.ports.stop(
        id,
        action,
        error instanceof ControlError ? error.code : 'check-dispatch-denied',
      );
    }
    let execution: CheckCallbackResult;
    let abort!: () => void;
    let workerAbort!: () => void;
    try {
      const interrupted = new Promise<never>((_resolve, reject) => {
        abort = () => {
          if (callbackSettled) return;
          revoke();
          try {
            this.ports.stop(id, action, 'check-allowance-exhausted');
          } catch (error) {
            reject(error);
            return;
          }
          reject(new ControlError('check-allowance-exhausted'));
        };
        workerAbort = () => {
          if (callbackSettled) return;
          live = false;
          reject(new ControlError('action-source-revoked'));
        };
        signal.addEventListener('abort', abort, { once: true });
        workerScope?.signal.addEventListener('abort', workerAbort, { once: true });
      });
      if (signal.aborted) {
        abort();
        await interrupted;
      }
      const result: unknown = await Promise.race([
        (async () => {
          try {
            if (!live) fail('action-source-revoked');
            return await (source ? callback(request, source) : callback(request));
          } finally {
            callbackSettled = true;
            revoke();
          }
        })(),
        interrupted,
      ]);
      try {
        execution = parseCheckExecution(result, kind);
      } catch {
        return this.ports.stop(id, action, 'invalid-check-execution');
      }
    } catch {
      return signal.aborted
        ? { type: 'uncertain' }
        : this.ports.stop(id, action, 'check-callback-failed');
    } finally {
      revoke();
      signal.removeEventListener('abort', abort);
      workerScope?.signal.removeEventListener('abort', workerAbort);
    }
    try {
      this.ports.authorize(id, action, signal);
    } catch (error) {
      return this.ports.stop(
        id,
        action,
        error instanceof ControlError ? error.code : 'check-dispatch-denied',
      );
    }
    switch (execution.type) {
      case 'workspace-checkpoint': {
        try {
          if (!source || kind !== 'checkpoint' || edits.length !== 1)
            return fail('checkpoint-edit-required');
          const selected = source.selection;
          const evidence = await this.ports.serial(() =>
            checkpointEvidence(
              this.ports.workspaces(),
              this.records.binding(id).repositoryId,
              selected,
              edits[0],
              execution.configuration,
              signal,
              () => {
                const { c } = this.ports.authorize(id, action, signal);
                if (
                  c.phase !== 'implementation' ||
                  !isDeepStrictEqual(this.sources.selected(id, action, kind), selected)
                )
                  fail('checkpoint-source-changed');
              },
            ),
          );
          return { type: 'workspace-checkpoint', ...evidence };
        } catch (error) {
          return this.ports.stop(
            id,
            action,
            error instanceof ControlError ? error.code : 'checkpoint-verification-failed',
          );
        }
      }
      case 'consumed-browser': {
        try {
          if (!workerScope) return fail('consumed-check-scope-required');
          await this.workers.revoke(action, workerScope);
          if (consumption.observation.state !== 'completed')
            return fail('consumed-check-consumption-required');
          const authority = this.captureConsumedAuthority(id, action, signal);
          const delivered = consumption.observation.value;
          if (
            !isDeepStrictEqual(authority.anchor.facts.consumedRun, {
              acceptanceId: delivered.acceptanceId,
              runId: delivered.run.runId,
              requestDigest: delivered.run.requestDigest,
            })
          )
            fail('consumed-check-consumption-mismatch');
          const binding = this.records.workerJournalBinding();
          const acquisition = this.ports.serial(async () => {
            authority.assertCurrent();
            if (this.workers.scopes.size !== 0) fail('worker-history-busy');
            const history = await FrozenBrowserValidator.readConsumedReport({
              directory: binding.directory,
              expectedIdentity: {
                ownerId: binding.ownerId,
                configurationDigest: sha256(binding.configurationDigest),
              },
              consumedRun: {
                ...authority.anchor.facts.consumedRun,
                requestDigest: sha256(authority.anchor.facts.consumedRun.requestDigest),
              },
            });
            authority.assertCurrent();
            if (history.state !== 'settled') fail('consumed-check-not-settled');
            return history;
          });
          this.workers.track(acquisition);
          const history = await acquisition;
          authority.assertCurrent();
          return { type: 'consumed-browser', history: structuredClone(history) };
        } catch (error) {
          return this.ports.stop(
            id,
            action,
            error instanceof ControlError ? error.code : 'consumed-check-handoff-failed',
          );
        }
      }
      case 'completed':
        return execution;
      case 'infrastructure':
      case 'unrelated-failure':
      case 'cancelled':
      case 'uncertain':
      case 'cleanup-incomplete':
        this.ports.stop(id, action, `check-${execution.type}`);
        return execution;
    }
  }
}
