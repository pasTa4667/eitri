import type { DatabaseSync } from 'node:sqlite';
import { isDeepStrictEqual } from 'node:util';
import { digest, fail, uuid } from '../domain.ts';
import type { Action, Case } from '../domain.ts';
import { FrozenBrowserValidator } from '../frozen-browser.ts';
import type { FrozenBrowserAdmissionObservation, RecoveryInventory } from '../frozen-browser.ts';
import { sha256 } from '../workspace.ts';
import type { WorkspaceStore } from '../workspace.ts';
import type { ValidationRecords } from './records.ts';
import type {
  ActionSource,
  OfflineWorkerJournalOptions,
  WorkerAssociationObservation,
  WorkerConsumedAdmissionObservation,
  WorkerConsumedHistoryObservation,
  WorkerExecutionCapture,
  WorkerExecutionFactsObservation,
  WorkerJournalBinding,
} from './types.ts';
import { consumedAdmissionObservation, validateLiveWorkerExecutionFacts } from './worker-facts.ts';
import type { WorkerExecutionScope } from './worker-execution-scope.ts';

export type WorkerJournalPorts = Readonly<{
  transaction<T>(work: () => T): T;
  closing(): boolean;
  serial<T>(work: () => Promise<T>): Promise<T>;
  workspaces(): WorkspaceStore;
  // A worker scope finished draining; Controller re-evaluates workflow settle.
  drained(): void;
}>;

// Worker journal access: the offline_worker_journal binding, live worker execution scopes,
// their drains, and the read-only inspections. Never begins a transaction outside ports.
export class WorkerJournal {
  // Transitional during Phase A: dispatchCheck (moves in A5b) registers scopes here.
  readonly scopes = new Map<Action, WorkerExecutionScope>();
  private drains = new Set<Promise<void>>();
  private drainFailed = false;
  private inspections = new Set<Promise<unknown>>();
  private db: DatabaseSync;
  private options: Readonly<{ offlineWorkerJournal?: OfflineWorkerJournalOptions }>;
  private records: ValidationRecords;
  private ports: WorkerJournalPorts;
  constructor(
    db: DatabaseSync,
    options: Readonly<{ offlineWorkerJournal?: OfflineWorkerJournalOptions }>,
    records: ValidationRecords,
    ports: WorkerJournalPorts,
  ) {
    this.db = db;
    this.options = options;
    this.records = records;
    this.ports = ports;
  }
  private async inventory(binding: WorkerJournalBinding): Promise<RecoveryInventory> {
    const journal = await FrozenBrowserValidator.open({
      directory: binding.directory,
      workspace: this.ports.workspaces(),
      mode: 'journal-only',
      expectedIdentity: {
        ownerId: binding.ownerId,
        configurationDigest: sha256(binding.configurationDigest),
      },
    });
    try {
      return await journal.inventory();
    } finally {
      await journal.close();
    }
  }
  async open() {
    const row = this.db
      .prepare("SELECT value FROM metadata WHERE key='offline_worker_journal'")
      .get();
    const configured = this.options.offlineWorkerJournal;
    if (!configured) {
      if (row) fail('offline-worker-journal-required');
      return;
    }
    const binding: WorkerJournalBinding = { version: 1, ...configured };
    if (row && digest(JSON.parse(String(row.value))) !== digest(binding))
      fail('offline-worker-journal-configuration-mismatch');
    await this.inventory(binding);
    if (!row)
      this.db
        .prepare('INSERT INTO metadata VALUES (?,?)')
        .run('offline_worker_journal', JSON.stringify(binding));
  }
  track(inspection: Promise<unknown>) {
    this.inspections.add(inspection);
    void inspection.finally(() => this.inspections.delete(inspection)).catch(() => {});
  }
  inspectAssociation(id: string, actionId: string): Promise<WorkerAssociationObservation> {
    const inspection = this.readAssociation(id, actionId);
    this.track(inspection);
    return inspection;
  }
  private async readAssociation(
    id: string,
    actionId: string,
  ): Promise<WorkerAssociationObservation> {
    if (!uuid(id) || !uuid(actionId)) fail('invalid-worker-association-id');
    if (this.ports.closing()) fail('controller-closed');
    const configured = this.options.offlineWorkerJournal ?? fail('offline-worker-journal-required');
    const reading = await this.ports.serial(async () => {
      for (const scope of this.scopes.values()) {
        const inventory = scope.inventory();
        if (inventory) return { inventory };
      }
      return {
        inventory: Promise.resolve(await this.inventory({ version: 1, ...configured })),
      };
    });
    const inventory = await reading.inventory;
    const source = this.records.source(id, actionId);
    const intent = source.workerIntent;
    if (!intent) return { state: 'unrecorded' };
    const runs = inventory.runs.filter(
      (run) =>
        run.request.action.caseId === intent.request.action.caseId &&
        run.request.action.actionId === intent.request.action.actionId &&
        run.request.action.epoch === intent.request.action.epoch,
    );
    if (runs.length === 0) return structuredClone({ state: 'absent', intent });
    const run = runs[0];
    if (
      runs.length !== 1 ||
      !isDeepStrictEqual(run.request, intent.request) ||
      digest(run.request) !== intent.requestDigest ||
      digest(intent.request) !== intent.requestDigest ||
      run.requestDigest !== intent.requestDigest ||
      run.configurationDigest !== configured.configurationDigest
    )
      return structuredClone({ state: 'conflict', intent, runs });
    return structuredClone({ state: 'matched', intent, run });
  }
  retainFacts(
    capture: WorkerExecutionCapture,
    observation: FrozenBrowserAdmissionObservation,
  ): undefined {
    this.ports.transaction(() => {
      const original = capture.source;
      const current = this.records.source(original.action.caseId, original.action.id);
      const binding = this.records.workerJournalBinding();
      if (
        !isDeepStrictEqual(binding, capture.binding) ||
        current.state === 'selecting' ||
        !current.frozen ||
        !isDeepStrictEqual(current.action, original.action) ||
        current.kind !== original.kind ||
        !isDeepStrictEqual(current.frozen, original.frozen) ||
        !isDeepStrictEqual(current.workerIntent, original.workerIntent)
      )
        fail('worker-execution-facts-conflict');
      const facts = validateLiveWorkerExecutionFacts(capture, observation);
      if (current.workerExecutionFacts) {
        if (!isDeepStrictEqual(current.workerExecutionFacts, facts))
          fail('worker-execution-facts-conflict');
        return;
      }
      this.records.replaceSource(original.action.id, {
        ...current,
        workerExecutionFacts: facts,
      });
    });
  }
  inspectExecutionFacts(id: string, actionId: string): WorkerExecutionFactsObservation {
    if (!uuid(id) || !uuid(actionId)) fail('invalid-worker-association-id');
    if (this.ports.closing()) fail('controller-closed');
    const source = this.records.source(id, actionId);
    if (!source.workerIntent) return { state: 'unavailable', reason: 'no-worker-intent' };
    return this.executionFactsObservation(source, this.records.workerJournalBinding());
  }
  private executionFactsObservation(
    source: ActionSource,
    binding: WorkerJournalBinding,
  ): WorkerExecutionFactsObservation {
    if (!source.workerIntent) return { state: 'unavailable', reason: 'no-worker-intent' };
    if (!source.workerExecutionFacts)
      return { state: 'unavailable', reason: 'not-retained-by-controller' };
    return structuredClone({
      state: 'retained',
      provenance: 'controller-live-consumption',
      intent: source.workerIntent,
      binding,
      facts: source.workerExecutionFacts,
    });
  }
  /** Correlates retained intent with historical data, not independent execution authority. */
  inspectConsumedHistory(id: string, actionId: string): Promise<WorkerConsumedHistoryObservation> {
    const inspection = this.readConsumedHistory(id, actionId);
    this.track(inspection);
    return inspection;
  }
  /** Offline scenario observations, never a receipt or current authority. */
  inspectConsumedAdmission(
    id: string,
    actionId: string,
  ): Promise<WorkerConsumedAdmissionObservation> {
    const history = this.inspectConsumedHistory(id, actionId);
    const inspection = history.then(consumedAdmissionObservation);
    this.track(inspection);
    return inspection;
  }
  private async readConsumedHistory(
    id: string,
    actionId: string,
  ): Promise<WorkerConsumedHistoryObservation> {
    if (!uuid(id) || !uuid(actionId)) fail('invalid-worker-association-id');
    if (this.ports.closing()) fail('controller-closed');
    const configured = this.options.offlineWorkerJournal ?? fail('offline-worker-journal-required');
    const binding = { ...configured };
    const source = this.records.source(id, actionId);
    if (!source.workerIntent) return { state: 'unrecorded' };
    const intent = structuredClone(source.workerIntent);
    const independentExecutionPins = this.executionFactsObservation(
      source,
      this.records.workerJournalBinding(),
    );
    return this.ports.serial(async (): Promise<WorkerConsumedHistoryObservation> => {
      if (this.scopes.size !== 0) fail('worker-history-busy');
      const selected = await FrozenBrowserValidator.readHistoricalSelection({
        directory: binding.directory,
        expectedIdentity: {
          ownerId: binding.ownerId,
          configurationDigest: sha256(binding.configurationDigest),
        },
        action: intent.request.action,
      });
      if (!selected) return structuredClone({ state: 'absent', intent });
      const observed = selected.kind === 'legacy-execution' ? selected : selected.acceptance;
      if (
        !isDeepStrictEqual(observed.request, intent.request) ||
        digest(observed.request) !== intent.requestDigest ||
        digest(intent.request) !== intent.requestDigest ||
        observed.requestDigest !== intent.requestDigest ||
        observed.configurationDigest !== binding.configurationDigest
      )
        return structuredClone({
          state: 'conflict',
          intent,
          reason: 'request-mismatch',
          observed: { provenance: 'worker-journal', value: selected },
        });
      if (selected.kind === 'legacy-execution')
        return structuredClone({
          state: 'conflict',
          intent,
          reason: 'legacy-execution',
          observed: { provenance: 'worker-journal', value: selected },
        });
      return structuredClone({
        intent,
        acceptance: { provenance: 'worker-journal', value: selected.acceptance },
        independentExecutionPins,
        ...(selected.kind === 'consumed'
          ? {
              state: 'consumed',
              history: { provenance: 'worker-journal' as const, value: selected.history },
            }
          : { state: 'accepted-unconsumed' }),
      });
    });
  }
  revoke(action: Action, scope: WorkerExecutionScope): Promise<void> {
    scope.revoke();
    const drainage = scope.close();
    if (this.drains.has(drainage)) return drainage;
    this.drains.add(drainage);
    const cleanup = () => {
      if (this.scopes.get(action) === scope) this.scopes.delete(action);
      this.drains.delete(drainage);
      this.ports.drained();
    };
    void drainage
      .then(cleanup, () => {
        this.drainFailed = true;
        cleanup();
      })
      .catch(() => {});
    return drainage;
  }
  // Revokes scopes whose case no longer authorises them; runs on every case save.
  caseChanged(c: Case) {
    for (const [action, scope] of this.scopes)
      if (
        action.caseId === c.id &&
        (c.status !== 'running' ||
          c.epoch !== action.epoch ||
          c.native !== 'ready' ||
          c.remainingMs <= 0)
      )
        this.revoke(action, scope);
  }
  state(): Readonly<{ busy: boolean; drainFailed: boolean }> {
    return { busy: this.drains.size !== 0, drainFailed: this.drainFailed };
  }
  revokeAll() {
    for (const [action, scope] of this.scopes) this.revoke(action, scope);
  }
  // Waits for scope drains, then inspections; true when a drain awaited here rejected.
  // The sticky drainFailed flag is read separately through state().
  async drain(): Promise<boolean> {
    const closed = await Promise.allSettled(this.drains);
    await Promise.allSettled(this.inspections);
    return closed.some((result) => result.status === 'rejected');
  }
}
