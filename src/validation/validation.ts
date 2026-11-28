import { randomUUID } from 'node:crypto';
import { mkdir, lstat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { ControlError, fail, text, uuid } from '../domain.ts';
import {
  WorkspaceStore,
  caseId,
  repositoryId,
  sha256,
  virtualPath,
  workspaceLimits,
} from '../workspace.ts';
import { hasFields, offlineSourceDigest, sameAction } from './action-source.ts';
import { CheckDispatch } from './dispatch.ts';
import {
  consumedBrowserEvidence,
  simulatedEvidence,
  workspaceCheckpointEvidence,
} from './evidence.ts';
import type { CheckRun } from './evidence.ts';
import type { CheckAdapter, CheckAllowance } from './dispatch.ts';
import { ValidationRecords } from './records.ts';
import { ActionSources } from './source.ts';
import type {
  OfflineWorkerJournalOptions,
  OfflineWorkspaceOptions,
  WorkerAssociationObservation,
  WorkerConsumedAdmissionObservation,
  WorkerConsumedHistoryObservation,
  WorkerExecutionFactsObservation,
} from './types.ts';
import { WorkerJournal } from './worker-journal.ts';
import type { Action, Case, Check, CheckExecution } from '../domain.ts';
import type { ActionLease } from '../budget/index.ts';

export type ValidationOptions = {
  offlineWorkspace?: OfflineWorkspaceOptions;
  offlineWorkerJournal?: OfflineWorkerJournalOptions;
  offlineWorkerAcceptance?: true;
  offlineWorkerConsumption?: true;
  check?: CheckAdapter;
  fault?: (point: string, caseId: string) => void;
};

// Controller-owned capabilities (ADR-0007). Every call runs on Controller state; the
// module never begins a SQLite transaction of its own.
export type ValidationPorts = Readonly<{
  transaction<T>(work: () => T): T;
  closing(): boolean;
  getCase(id: string): Case;
  hasCases(): boolean;
  // Raw catalogue value of the case's live action, if any (owned by the active-work budget).
  actionRecord(caseId: string, actionId: string): string | undefined;
  // Session transition after the workspace binding becomes uncertain; runs inside transaction().
  park(caseId: string, reason: string): void;
  // Today's checkAllowance: authenticates a live tool action and charges the case.
  authorize(caseId: string, action: Action, signal?: AbortSignal): CheckAllowance;
  // The check-stop session transition; always reports an uncertain execution.
  stop(caseId: string, action: Action, reason: string): CheckExecution;
  // A worker scope finished draining; Controller re-evaluates workflow settle.
  workerDrained(): void;
}>;

// Static option checks, run before Controller.open touches storage. Error order is unchanged.
export function normalizeValidationOptions<O extends ValidationOptions>(options: O): O {
  options = { ...options };
  if (options.offlineWorkerConsumption !== undefined && options.offlineWorkerConsumption !== true)
    fail('invalid-offline-worker-consumption');
  if (
    options.offlineWorkerConsumption &&
    (!options.offlineWorkspace || !options.offlineWorkerJournal || !options.offlineWorkerAcceptance)
  )
    fail('offline-worker-consumption-configuration-required');
  if (options.offlineWorkerAcceptance !== undefined && options.offlineWorkerAcceptance !== true)
    fail('invalid-offline-worker-acceptance');
  if (
    options.offlineWorkerAcceptance &&
    (!options.offlineWorkspace || !options.offlineWorkerJournal)
  )
    fail('offline-worker-acceptance-configuration-required');
  if (options.offlineWorkerJournal !== undefined) {
    const journal = options.offlineWorkerJournal;
    if (
      !journal ||
      typeof journal !== 'object' ||
      Array.isArray(journal) ||
      !options.offlineWorkspace ||
      !hasFields(journal, ['directory', 'ownerId', 'configurationDigest']) ||
      !text(journal.directory, 4096) ||
      !uuid(journal.ownerId) ||
      journal.ownerId !== journal.ownerId.toLowerCase()
    )
      fail('invalid-offline-worker-journal');
    options.offlineWorkerJournal = {
      directory: resolve(journal.directory),
      ownerId: journal.ownerId,
      configurationDigest: sha256(journal.configurationDigest),
    };
  }
  if (options.offlineWorkspace) {
    const offline = options.offlineWorkspace;
    const workerScenarioId = offline.workerScenarioId;
    if (
      workerScenarioId !== undefined &&
      workerScenarioId !== 'synthetic-click-v1' &&
      workerScenarioId !== 'profile-name-v1' &&
      workerScenarioId !== 'fixture-profile-v1' &&
      workerScenarioId !== 'fixture-cart-v1'
    )
      fail('invalid-offline-worker-scenario');
    if (workerScenarioId !== undefined && !options.offlineWorkerJournal)
      fail('offline-worker-scenario-journal-required');
    if (!Array.isArray(offline.baseline) || offline.baseline.length > workspaceLimits.files)
      fail('workspace-size-limit');
    options = {
      ...options,
      offlineWorkspace: Object.freeze({
        workerScenarioId: workerScenarioId ?? 'synthetic-click-v1',
        repositoryId: repositoryId(offline.repositoryId),
        regressionDirectory: virtualPath(offline.regressionDirectory),
        baseline: offline.baseline.map((file) => {
          if (
            !file ||
            !hasFields(file, ['virtualPath', 'bytes']) ||
            !(file.bytes instanceof Uint8Array) ||
            file.bytes.byteLength > workspaceLimits.fileBytes
          )
            return fail('workspace-file-size-limit');
          return { virtualPath: virtualPath(file.virtualPath), bytes: Buffer.from(file.bytes) };
        }),
      }),
    };
  }
  return options;
}

export class Validation {
  private records: ValidationRecords;
  private workspaces?: WorkspaceStore;
  private workers: WorkerJournal;
  private sources: ActionSources;
  private dispatch: CheckDispatch;
  private queue: Promise<unknown> = Promise.resolve();
  private directory: string;
  private db: DatabaseSync;
  private options: ValidationOptions;
  private ports: ValidationPorts;
  constructor(
    directory: string,
    db: DatabaseSync,
    options: ValidationOptions,
    ports: ValidationPorts,
  ) {
    this.directory = directory;
    this.db = db;
    this.options = options;
    this.ports = ports;
    this.records = new ValidationRecords(db, options, (id) => ports.getCase(id));
    this.workers = new WorkerJournal(db, options, this.records, {
      transaction: (work) => ports.transaction(work),
      closing: () => ports.closing(),
      serial: (work) => this.serial(work),
      workspaces: () => this.workspaces!,
      drained: () => ports.workerDrained(),
    });
    const sources = (this.sources = new ActionSources(this.records, {
      closing: () => ports.closing(),
      serial: (work) => this.serial(work),
      workspaces: () => this.workspaces!,
      park: (id, error) => this.parkWorkspace(id, error),
      authorize: (id, action, signal) => ports.authorize(id, action, signal),
      fault: (point, id) => this.options.fault?.(point, id),
    }));
    this.dispatch = new CheckDispatch(options, this.records, sources, this.workers, {
      serial: (work) => this.serial(work),
      workspaces: () => this.workspaces!,
      authorize: (id, action, signal) => ports.authorize(id, action, signal),
      stop: (id, action, reason) => ports.stop(id, action, reason),
      fault: (point, id) => this.options.fault?.(point, id),
    });
  }
  // Runs the configured check for a leased tool action and admits what it returns. The
  // caller persists evidence, running its guard before each step (ADR-0007). Authority is
  // re-checked against the persisted action, so only the lease's action and signal are used.
  async runCheck(
    id: string,
    lease: Pick<ActionLease, 'action' | 'signal'>,
    kind: Check['kind'],
  ): Promise<CheckRun> {
    const { action, signal } = lease;
    const checkId = randomUUID();
    const result = await this.dispatch.dispatch(id, action, kind, signal);
    const guard = () => {
      signal.throwIfAborted();
      this.dispatch.validateAction(id, action);
    };
    if (result.type === 'workspace-checkpoint')
      return workspaceCheckpointEvidence(action, checkId, result, guard);
    if (result.type === 'consumed-browser')
      return consumedBrowserEvidence(checkId, result.history, signal, () =>
        this.dispatch.captureConsumedAuthority(id, action, signal),
      );
    if (result.type !== 'completed') return { type: 'stopped', execution: result };
    return simulatedEvidence(action, checkId, result.check, guard);
  }
  // Settles the action's source; runs inside finishAction's transaction.
  actionFinished(
    action: Action,
    c: Case,
    uncertain: boolean,
    failed: boolean | 'sign-in-required',
  ) {
    this.records.finishSource(action, c, uncertain, failed);
  }
  inspectWorkerAssociation(id: string, actionId: string): Promise<WorkerAssociationObservation> {
    return this.workers.inspectAssociation(id, actionId);
  }
  inspectWorkerExecutionFacts(id: string, actionId: string): WorkerExecutionFactsObservation {
    return this.workers.inspectExecutionFacts(id, actionId);
  }
  inspectWorkerConsumedHistory(
    id: string,
    actionId: string,
  ): Promise<WorkerConsumedHistoryObservation> {
    return this.workers.inspectConsumedHistory(id, actionId);
  }
  inspectWorkerConsumedAdmission(
    id: string,
    actionId: string,
  ): Promise<WorkerConsumedAdmissionObservation> {
    return this.workers.inspectConsumedAdmission(id, actionId);
  }
  // Runs on every case save: revokes worker scopes the case no longer authorises.
  caseChanged(c: Case) {
    this.workers.caseChanged(c);
  }
  drainState(): Readonly<{ busy: boolean; drainFailed: boolean }> {
    return this.workers.state();
  }
  // Records the planned binding; runs inside the admission transaction.
  planWorkspace(id: string) {
    if (this.options.offlineWorkspace)
      this.records.saveBinding({
        caseId: id,
        repositoryId: this.options.offlineWorkspace.repositoryId,
        sourceDigest: this.records.sourceDigest!,
        state: 'planned',
      });
  }
  // Close step 1: revoke every live worker scope.
  revokeWorkers() {
    this.workers.revokeAll();
  }
  // Close step 2: wait for the workspace queue, then worker drains and inspections. True
  // when a drain awaited here rejected; the sticky failure is read through drainState().
  async drain(): Promise<boolean> {
    await this.queue;
    return this.workers.drain();
  }
  close(): Promise<void> | undefined {
    return this.workspaces?.close();
  }
  async open() {
    await this.openWorkspaces();
    await this.workers.open();
  }
  private async openWorkspaces() {
    const row = this.db.prepare("SELECT value FROM metadata WHERE key='offline_workspace'").get();
    const offline = this.options.offlineWorkspace;
    if (!offline) {
      if (
        row ||
        this.db.prepare('SELECT case_id FROM workspace_bindings LIMIT 1').get() ||
        this.db.prepare('SELECT action_id FROM action_sources LIMIT 1').get()
      )
        fail('offline-workspace-required');
      return;
    }
    this.records.sourceDigest = offlineSourceDigest(offline);
    if (row) {
      const saved = JSON.parse(String(row.value));
      if (
        !saved ||
        !hasFields(saved, ['version', 'sourceDigest', 'state']) ||
        saved.version !== 1 ||
        saved.sourceDigest !== this.records.sourceDigest ||
        !['opening', 'ready'].includes(saved.state)
      )
        fail('offline-workspace-configuration-mismatch');
    } else {
      if (this.ports.hasCases()) fail('offline-workspace-migration-required');
      this.db.prepare('INSERT INTO metadata VALUES (?,?)').run(
        'offline_workspace',
        JSON.stringify({
          version: 1,
          sourceDigest: this.records.sourceDigest,
          state: 'opening',
        }),
      );
    }
    const directory = join(this.directory, 'workspaces');
    if (!row) await mkdir(directory, { mode: 0o700 });
    else {
      for (const name of ['workspace-owner', 'journal.sqlite']) {
        const stat = await lstat(join(directory, name));
        if (!stat.isFile() || stat.isSymbolicLink()) fail('offline-workspace-store-missing');
      }
    }
    this.workspaces = await WorkspaceStore.open({
      directory,
      regressionDirectory: offline.regressionDirectory,
      fault: (point, id) => this.options.fault?.(`workspace-${point}`, id),
    });
    this.db.prepare("UPDATE metadata SET value=? WHERE key='offline_workspace'").run(
      JSON.stringify({
        version: 1,
        sourceDigest: this.records.sourceDigest,
        state: 'ready',
      }),
    );
  }
  serial<T>(work: () => Promise<T>): Promise<T> {
    if (this.ports.closing()) return Promise.reject(new ControlError('controller-closed'));
    const next = this.queue.then(work);
    this.queue = next.catch(() => {});
    return next;
  }
  ready(id: string): boolean {
    return !this.options.offlineWorkspace || this.records.binding(id).state === 'ready';
  }
  parkWorkspace(id: string, error: unknown) {
    const reason = error instanceof ControlError ? error.code : 'workspace-recovery-failed';
    this.ports.transaction(() => {
      this.records.saveBinding({
        caseId: id,
        repositoryId: this.options.offlineWorkspace!.repositoryId,
        sourceDigest: this.records.sourceDigest!,
        state: 'uncertain',
        reason,
      });
      this.ports.park(id, reason);
    });
  }
  async provision(id: string) {
    if (!this.options.offlineWorkspace) return;
    await this.serial(async () => {
      try {
        const binding = this.records.binding(id);
        if (binding.state === 'uncertain') return;
        let workspace;
        if (binding.state === 'planned') {
          this.records.saveBinding({ ...binding, state: 'provisioning' });
          this.options.fault?.('after-workspace-provision-intent', id);
          workspace = await this.workspaces!.provision({
            caseId: caseId(id),
            repositoryId: binding.repositoryId,
            baseline: this.options.offlineWorkspace!.baseline,
          });
          this.options.fault?.('after-workspace-provision-effect', id);
        } else workspace = await this.workspaces!.inspect(caseId(id));
        if (
          workspace.caseId !== id ||
          workspace.repositoryId !== binding.repositoryId ||
          workspace.state !== 'ready'
        )
          return fail('workspace-binding-not-ready');
        if (binding.state === 'ready') {
          if (workspace.baseRevision !== binding.baseRevision) fail('workspace-base-mismatch');
        } else {
          if (
            workspace.checkpoint.revision !== workspace.baseRevision ||
            workspace.checkpoint.sequence !== 0
          )
            fail('workspace-provisioning-uncertain');
          const frozen = await this.workspaces!.freeze(caseId(id), workspace.baseRevision);
          const baseline = await this.workspaces!.readFrozen(frozen, new AbortController().signal);
          if (
            offlineSourceDigest({ ...this.options.offlineWorkspace!, baseline }) !==
            binding.sourceDigest
          )
            fail('workspace-initial-source-mismatch');
          this.records.saveBinding({
            ...binding,
            state: 'ready',
            baseRevision: workspace.baseRevision,
          });
        }
      } catch (error) {
        this.parkWorkspace(id, error);
      }
    });
  }
  async recover(id: string) {
    if (!this.options.offlineWorkspace) return;
    try {
      for (const actionId of this.records.sourceIds(id)) {
        const s = this.records.source(id, actionId);
        const live = this.ports.actionRecord(id, s.action.id);
        if (s.state === 'selecting' || s.state === 'selected')
          this.records.saveSource({
            action: s.action,
            kind: s.kind,
            ...(s.workerIntent ? { workerIntent: s.workerIntent } : {}),
            ...(s.workerExecutionFacts ? { workerExecutionFacts: s.workerExecutionFacts } : {}),
            state: 'interrupted',
            reason: 'interrupted-source-selection',
            frozen: s.state === 'selected' ? s.frozen : null,
          });
        if (live && !sameAction(s.action, JSON.parse(live))) fail('invalid-action-source');
        if ((s.state === 'selecting' || s.state === 'selected') && !live)
          fail('orphan-action-source');
      }
      for (const actionId of this.records.sourceIds(id)) {
        const s = this.records.source(id, actionId);
        if (s.state !== 'selecting' && s.frozen)
          await this.workspaces!.readFrozen(s.frozen, new AbortController().signal);
      }
    } catch (error) {
      this.parkWorkspace(id, error);
    }
  }
}
