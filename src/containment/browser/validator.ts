// The contained browser validator's lifecycle: open/validate/accept/consume/execute/finalize/close
// over one owned run journal. Internal to src/containment/browser/; reached through index.ts.
import { resolve, join } from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { types } from 'node:util';
import { checksum } from '../../artifacts.ts';
import { digest, fail } from '../../domain.ts';
import { caseId, sha256 } from '../../workspace.ts';
import type { WorkspaceStore } from '../../workspace.ts';
import { dockerCli } from './docker-cli.ts';
import type { DockerClient, DockerResult } from './docker-cli.ts';
import {
  applicationDependencies,
  baseId,
  baseTag,
  entrypoint,
  labelOwner,
  labelRun,
  limits,
  matchesEngine,
  reviewedPolicy,
} from './configuration.ts';
import {
  acceptanceCapacity,
  acknowledgment,
  consumedHistory,
  evidence,
  frozenBrowserRequest,
  guardJournalFiles,
  key,
  openJournal,
  owners,
  parseAcceptance,
  recordAcceptance,
  recordRequest,
  recordRun,
  recoveryRun,
  writeJournal,
} from './journal.ts';
import type {
  Assets,
  ConsumedAcceptanceRecord,
  HistoricalJournal,
  JournalIdentities,
  JournalRecord,
  Meta,
  Run,
} from './journal.ts';
import {
  applicationVariant,
  classify,
  envSet,
  inspectApplied,
  isApplication,
  labels,
  protocol,
  single,
  verifyImage,
} from './observation.ts';
import type { Manifest } from './observation.ts';
import { admissionSnapshot } from './report.ts';
import { tar } from './tar.ts';
import type {
  FrozenBrowserAcceptance,
  FrozenBrowserAcceptanceJournal,
  FrozenBrowserAdmissionObserver,
  FrozenBrowserCleanup,
  FrozenBrowserCleanupReconciliation,
  FrozenBrowserConsumedReport,
  FrozenBrowserConsumedRunKey,
  FrozenBrowserConsumption,
  FrozenBrowserConsumptionJournal,
  FrozenBrowserCurrentAllowance,
  FrozenBrowserEvidence,
  FrozenBrowserJournal,
  FrozenBrowserJournalIdentity,
  FrozenBrowserOutcome,
  FrozenBrowserReport,
  FrozenBrowserRequest,
  HistoricalWorkerSelection,
  RecoveryInventory,
  RecoveryRecord,
} from './types.ts';
import {
  array,
  containerId,
  exact,
  id,
  imageId,
  integer,
  object,
  parseJson,
  same,
} from './values.ts';

type ConsumptionAdmission =
  | Readonly<{ kind: 'new'; run: Run }>
  | Readonly<{ kind: 'existing'; run: Run }>;

function currentAllowance(sample: FrozenBrowserCurrentAllowance): number {
  const value: unknown = sample();
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) return value;
  if (types.isPromise(value)) void Promise.prototype.then.call(value, undefined, () => {});
  return fail('worker-authority-denied');
}
function requireCurrentAuthority(assertCurrentAuthority: () => true): void {
  const result: unknown = assertCurrentAuthority();
  if (result === true) return;
  if (types.isPromise(result)) void Promise.prototype.then.call(result, undefined, () => {});
  fail('worker-authority-denied');
}

/** Borrows WorkspaceStore. Requires one trusted owner and no malicious same-UID writers.
 * SQLite FULL sync covers process crashes, not an independently verified power-loss guarantee.
 * COPY reservations bound supplied inputs, not shared daemon disk or resolver traffic.
 * The optional `docker` client is a trusted seam (like reconcileGeneratedStageDocker's `client`):
 * set only by trusted code, never by configuration or model input. It defaults to the OrbStack CLI.
 */
export class FrozenBrowserValidator {
  private directory: string;
  // Only execution reads the workspace; inventory and acceptance roles open without one.
  private workspace: WorkspaceStore | undefined;
  private db: DatabaseSync;
  private meta: Meta;
  private records: JournalRecord[];
  private journalQueue: Promise<unknown> = Promise.resolve();
  private get runs(): Run[] {
    return this.records.flatMap((record) => {
      const run = recordRun(record);
      return run ? [run] : [];
    });
  }
  private assets: Assets;
  private marker: Buffer;
  private identities: JournalIdentities;
  private active: {
    request: FrozenBrowserRequest;
    digest: string;
    controller: AbortController;
    promise: Promise<FrozenBrowserReport>;
  } | null = null;
  private consumption: {
    acceptance: FrozenBrowserAcceptance;
    controller: AbortController;
    promise: Promise<FrozenBrowserConsumption>;
  } | null = null;
  private forwardGuards = new Map<AbortSignal, () => number>();
  private reads = new Set<Promise<RecoveryInventory>>();
  private closing: Promise<void> | null = null;
  private broken = false;
  private docker: DockerClient;
  private constructor(
    directory: string,
    workspace: WorkspaceStore | undefined,
    docker: DockerClient,
    db: DatabaseSync,
    meta: Meta,
    records: JournalRecord[],
    assets: Assets,
    marker: Buffer,
    identities: JournalIdentities,
  ) {
    this.directory = directory;
    this.workspace = workspace;
    this.docker = docker;
    this.db = db;
    this.meta = meta;
    this.records = records;
    this.assets = assets;
    this.marker = marker;
    this.identities = identities;
  }
  /** Requires an existing owned journal. Recovery may write SQLite but performs no worker effects. */
  static open(options: {
    workspace?: WorkspaceStore;
    directory: string;
    docker?: DockerClient;
    mode: 'journal-only';
    expectedIdentity?: FrozenBrowserJournalIdentity;
  }): Promise<FrozenBrowserJournal>;
  static open(options: {
    workspace?: WorkspaceStore;
    directory: string;
    docker?: DockerClient;
    mode: 'acceptance-only';
    expectedIdentity: FrozenBrowserJournalIdentity;
  }): Promise<FrozenBrowserAcceptanceJournal>;
  static open(options: {
    workspace: WorkspaceStore;
    directory: string;
    docker?: DockerClient;
    mode: 'consumption-only';
    expectedIdentity: FrozenBrowserJournalIdentity;
  }): Promise<FrozenBrowserConsumptionJournal>;
  static open(options: {
    workspace: WorkspaceStore;
    directory: string;
    docker?: DockerClient;
    expectedIdentity?: FrozenBrowserJournalIdentity;
  }): Promise<FrozenBrowserValidator>;
  static async open(options: {
    workspace?: WorkspaceStore;
    directory: string;
    docker?: DockerClient;
    mode?: 'journal-only' | 'acceptance-only' | 'consumption-only';
    expectedIdentity?: FrozenBrowserJournalIdentity;
  }): Promise<
    | FrozenBrowserValidator
    | FrozenBrowserConsumptionJournal
    | FrozenBrowserAcceptanceJournal
    | FrozenBrowserJournal
  > {
    const mode = options.mode;
    const workspace = options.workspace;
    if (
      mode !== undefined &&
      mode !== 'journal-only' &&
      mode !== 'acceptance-only' &&
      mode !== 'consumption-only'
    )
      fail('invalid-validator-mode');
    const expected =
      options.expectedIdentity === undefined
        ? undefined
        : exact(admissionSnapshot(options.expectedIdentity), ['ownerId', 'configurationDigest']);
    const expectedIdentity = expected
      ? { ownerId: id(expected.ownerId), configurationDigest: sha256(expected.configurationDigest) }
      : undefined;
    if ((mode === 'acceptance-only' || mode === 'consumption-only') && !expectedIdentity)
      fail('worker-journal-identity-required');
    const validator = await FrozenBrowserValidator.acquireJournal({
      workspace,
      directory: resolve(options.directory),
      docker: options.docker,
      expectedIdentity,
      storage: mode === undefined ? 'create-or-open' : 'existing-only',
    });
    try {
      for (const run of validator.runs) {
        if (run.result.kind === 'pending') {
          run.result = {
            kind: 'recorded',
            outcome: { kind: 'uncertain', code: 'interrupted-run-no-replay' },
            evidence: null,
          };
          await validator.save(run);
        }
        if (
          mode === undefined &&
          (run.result.kind === 'recorded' ||
            (run.result.kind === 'settled' && run.result.report.cleanup.kind === 'incomplete'))
        )
          await validator.finalize(run);
      }
      if (mode === 'consumption-only')
        return Object.freeze({
          accept: (request: FrozenBrowserRequest, assertCurrentAuthority: () => true) =>
            validator.accept(request, assertCurrentAuthority),
          consume: (
            acceptance: FrozenBrowserAcceptance,
            sample: FrozenBrowserCurrentAllowance,
            signal: AbortSignal,
            observeAdmission?: FrozenBrowserAdmissionObserver,
          ) => validator.consume(acceptance, sample, signal, observeAdmission),
          inventory: () => validator.inventory(),
          close: () => validator.close(),
        });
      if (mode === 'acceptance-only')
        return Object.freeze({
          accept: (request: FrozenBrowserRequest, assertCurrentAuthority: () => true) =>
            validator.accept(request, assertCurrentAuthority),
          inventory: () => validator.inventory(),
          close: () => validator.close(),
        });
      if (mode === 'journal-only')
        return Object.freeze({
          inventory: () => validator.inventory(),
          close: () => validator.close(),
        });
      return validator;
    } catch (error) {
      await validator.close();
      throw error;
    }
  }
  /** Creates the journal if absent and returns its identity: no recovery and no Docker effects. */
  static async create(directory: string): Promise<FrozenBrowserJournalIdentity> {
    const validator = await FrozenBrowserValidator.acquireJournal({
      directory: resolve(directory),
      storage: 'create-or-open',
    });
    try {
      return {
        ownerId: validator.meta.owner,
        configurationDigest: sha256(validator.meta.configurationDigest),
      };
    } finally {
      await validator.close();
    }
  }
  /** Repairs one consumed run's historical cleanup without execution or evidence export. */
  static async reconcileConsumed(
    options: Readonly<{
      workspace: WorkspaceStore;
      directory: string;
      docker?: DockerClient;
      expectedIdentity: FrozenBrowserJournalIdentity;
      consumedRun: FrozenBrowserConsumedRunKey;
    }>,
  ): Promise<FrozenBrowserCleanupReconciliation> {
    const workspace = options.workspace;
    const directory = resolve(options.directory);
    if (options.expectedIdentity === undefined) fail('worker-journal-identity-required');
    const expected = exact(admissionSnapshot(options.expectedIdentity), [
      'ownerId',
      'configurationDigest',
    ]);
    const expectedIdentity = {
      ownerId: id(expected.ownerId),
      configurationDigest: sha256(expected.configurationDigest),
    };
    const selected = exact(admissionSnapshot(options.consumedRun), [
      'acceptanceId',
      'runId',
      'requestDigest',
    ]);
    const consumedRun: FrozenBrowserConsumedRunKey = {
      acceptanceId: id(selected.acceptanceId),
      runId: id(selected.runId),
      requestDigest: sha256(selected.requestDigest),
    };
    const validator = await FrozenBrowserValidator.acquireJournal({
      workspace,
      directory,
      docker: options.docker,
      expectedIdentity,
      storage: 'existing-only',
    });
    try {
      const record = validator.records.find(
        (record) =>
          record.kind === 'consumed-acceptance' &&
          record.acceptance.acceptanceId === consumedRun.acceptanceId &&
          record.acceptance.requestDigest === consumedRun.requestDigest &&
          record.execution.run.intent.runId === consumedRun.runId &&
          record.execution.run.intent.requestDigest === consumedRun.requestDigest,
      );
      if (!record || record.kind !== 'consumed-acceptance')
        return fail('validator-identity-conflict');
      await validator.guard();
      const run = record.execution.run;
      if (run.result.kind === 'pending') {
        run.result = {
          kind: 'recorded',
          outcome: { kind: 'uncertain', code: 'interrupted-run-no-replay' },
          evidence: null,
        };
        await validator.save(run);
      }
      if (
        run.result.kind === 'recorded' ||
        (run.result.kind === 'settled' && run.result.report.cleanup.kind === 'incomplete')
      )
        await validator.finalize(run);
      const observation = recoveryRun(run);
      if (observation.state !== 'settled') return fail('validator-result-not-recorded');
      return { acceptanceId: record.acceptance.acceptanceId, run: observation };
    } finally {
      await validator.close();
    }
  }
  /** Reads exactly one consumed run without recovery, worker effects, or report admission. */
  static async readConsumedReport(
    options: Readonly<{
      directory: string;
      expectedIdentity: FrozenBrowserJournalIdentity;
      consumedRun: FrozenBrowserConsumedRunKey;
    }>,
  ): Promise<FrozenBrowserConsumedReport> {
    const directory = resolve(options.directory);
    if (options.expectedIdentity === undefined) fail('worker-journal-identity-required');
    const expected = exact(admissionSnapshot(options.expectedIdentity), [
      'ownerId',
      'configurationDigest',
    ]);
    const expectedIdentity = {
      ownerId: id(expected.ownerId),
      configurationDigest: sha256(expected.configurationDigest),
    };
    const selected = exact(admissionSnapshot(options.consumedRun), [
      'acceptanceId',
      'runId',
      'requestDigest',
    ]);
    const consumedRun: FrozenBrowserConsumedRunKey = {
      acceptanceId: id(selected.acceptanceId),
      runId: id(selected.runId),
      requestDigest: sha256(selected.requestDigest),
    };
    const journal = await FrozenBrowserValidator.acquireJournal({
      directory,
      expectedIdentity,
      storage: 'existing-only',
      historical: true,
    });
    try {
      const record = journal.records.find(
        (record) =>
          record.kind === 'consumed-acceptance' &&
          record.acceptance.acceptanceId === consumedRun.acceptanceId &&
          record.acceptance.requestDigest === consumedRun.requestDigest &&
          record.execution.run.intent.runId === consumedRun.runId &&
          record.execution.run.intent.requestDigest === consumedRun.requestDigest,
      );
      if (!record || record.kind !== 'consumed-acceptance')
        return fail('validator-identity-conflict');
      await journal.guard();
      return structuredClone(consumedHistory(record));
    } finally {
      journal.close();
    }
  }
  /** Selects one action's detached journal history without recovery or report admission. */
  static async readHistoricalSelection(
    options: Readonly<{
      directory: string;
      expectedIdentity: FrozenBrowserJournalIdentity;
      action: Readonly<{ caseId: string; actionId: string; epoch: number }>;
    }>,
  ): Promise<HistoricalWorkerSelection | null> {
    const directory = resolve(options.directory);
    if (options.expectedIdentity === undefined) fail('worker-journal-identity-required');
    const expected = exact(admissionSnapshot(options.expectedIdentity), [
      'ownerId',
      'configurationDigest',
    ]);
    const expectedIdentity = {
      ownerId: id(expected.ownerId),
      configurationDigest: sha256(expected.configurationDigest),
    };
    const selected = exact(admissionSnapshot(options.action), ['caseId', 'actionId', 'epoch']);
    const action = {
      caseId: caseId(selected.caseId),
      actionId: id(selected.actionId),
      epoch: integer(selected.epoch),
    };
    const journal = await FrozenBrowserValidator.acquireJournal({
      directory,
      expectedIdentity,
      storage: 'existing-only',
      historical: true,
    });
    try {
      const record = journal.records.find((record) => {
        const request = recordRequest(record);
        return (
          request.action.caseId === action.caseId &&
          request.action.actionId === action.actionId &&
          request.action.epoch === action.epoch
        );
      });
      let selection: HistoricalWorkerSelection | null = null;
      if (record?.kind === 'execution') {
        const { intent } = record.run;
        selection = {
          kind: 'legacy-execution',
          request: intent.request,
          requestDigest: sha256(intent.requestDigest),
          configurationDigest: sha256(intent.configurationDigest),
          runId: intent.runId,
        };
      } else if (record) {
        const acceptance = acknowledgment(recordAcceptance(record)!);
        selection =
          record.kind === 'offline-acceptance'
            ? { kind: 'accepted-unconsumed', acceptance }
            : { kind: 'consumed', acceptance, history: consumedHistory(record) };
      }
      await journal.guard();
      return structuredClone(selection);
    } finally {
      journal.close();
    }
  }
  private static acquireJournal(options: {
    directory: string;
    expectedIdentity: FrozenBrowserJournalIdentity;
    storage: 'existing-only';
    historical: true;
  }): Promise<HistoricalJournal>;
  private static acquireJournal(options: {
    workspace?: WorkspaceStore;
    directory: string;
    docker?: DockerClient;
    expectedIdentity?: FrozenBrowserJournalIdentity;
    storage: 'create-or-open' | 'existing-only';
  }): Promise<FrozenBrowserValidator>;
  private static async acquireJournal(options: {
    workspace?: WorkspaceStore;
    directory: string;
    docker?: DockerClient;
    expectedIdentity?: FrozenBrowserJournalIdentity;
    storage: 'create-or-open' | 'existing-only';
    historical?: true;
  }): Promise<FrozenBrowserValidator | HistoricalJournal> {
    const { workspace, directory, docker, expectedIdentity, storage, historical } = options;
    if (docker !== undefined && typeof docker !== 'function') fail('invalid-docker-client');
    if (historical)
      return openJournal({
        directory,
        expectedIdentity: expectedIdentity!,
        storage: 'existing-only',
        historical,
      });
    const journal = await openJournal({ directory, expectedIdentity, storage });
    try {
      const validator = new FrozenBrowserValidator(
        directory,
        workspace,
        docker ?? dockerCli(),
        journal.db,
        journal.meta,
        journal.records,
        journal.assets,
        journal.marker,
        journal.identities,
      );
      if (journal.fresh) await validator.save();
      return validator;
    } catch (error) {
      try {
        journal.db.close();
      } finally {
        owners.delete(directory);
      }
      throw error;
    }
  }
  private inventory(): Promise<RecoveryInventory> {
    if (this.closing || this.broken) return Promise.resolve().then(() => fail('validator-closed'));
    const read = this.journalQueue.then(async () => {
      await this.guard();
      const runs = this.records.map((record): RecoveryRecord => {
        const acceptance = recordAcceptance(record),
          run = recordRun(record);
        if (acceptance)
          return {
            kind: 'offline-acceptance',
            state: 'accepted',
            ...acknowledgment(acceptance),
            ...(run ? { consumption: recoveryRun(run) } : {}),
          };
        const observation = recoveryRun(run!);
        if (observation.state === 'pending') return fail('validator-result-not-recorded');
        return observation;
      });
      return structuredClone({
        ownerId: this.meta.owner,
        configurationDigest: sha256(this.meta.configurationDigest),
        attempts: this.meta.attempts,
        contribution: this.meta.contribution,
        runs,
      });
    });
    this.journalQueue = read.catch(() => {});
    this.reads.add(read);
    void read.finally(() => this.reads.delete(read)).catch(() => {});
    return read;
  }
  private async guard() {
    if (this.broken) fail('validator-journal-failed');
    await guardJournalFiles(this.directory, this.identities, this.marker, this.assets.policy);
  }
  private save(run?: Run, signal?: AbortSignal): Promise<void> {
    const operation = this.journalQueue.then(() => this.saveNow(run, signal));
    this.journalQueue = operation.catch(() => {});
    return operation;
  }
  private async saveNow(run?: Run, signal?: AbortSignal) {
    try {
      await this.guard();
      if (signal) {
        try {
          this.forwardGuards.get(signal)?.();
        } catch {
          if (run?.result.kind === 'recorded' && run.result.outcome.kind !== 'uncertain')
            run.result.outcome = { kind: 'cancelled', code: 'cancelled-or-allowance-exhausted' };
        }
      }
      if (
        run?.result.kind === 'recorded' &&
        run.result.outcome.kind !== 'uncertain' &&
        (signal?.aborted || (signal && Date.now() >= run.intent.deadline))
      )
        run.result.outcome = { kind: 'cancelled', code: 'cancelled-or-allowance-exhausted' };
      writeJournal(this.db, this.meta, this.records, run);
    } catch (error) {
      this.broken = true;
      if (this.db.isTransaction) this.db.exec('ROLLBACK');
      throw error;
    }
  }
  private accept(
    value: FrozenBrowserRequest,
    assertCurrentAuthority: () => true,
  ): Promise<FrozenBrowserAcceptance> {
    let request: FrozenBrowserRequest;
    try {
      if (this.closing || this.broken) fail('validator-closed');
      request = frozenBrowserRequest(admissionSnapshot(value));
      if (typeof assertCurrentAuthority !== 'function') fail('invalid-worker-authority-guard');
    } catch (error) {
      return Promise.reject(error);
    }
    const operation = this.journalQueue.then(async () => {
      if (this.broken) fail('validator-journal-failed');
      const existing = this.records.find((r) => key(recordRequest(r)) === key(request));
      if (existing && (!recordAcceptance(existing) || !same(recordRequest(existing), request)))
        fail('validator-identity-conflict');
      if (!existing && this.records.filter((r) => recordAcceptance(r)).length >= acceptanceCapacity)
        fail('validator-acceptance-limit');
      await this.guard();
      if (existing && recordAcceptance(existing)) {
        requireCurrentAuthority(assertCurrentAuthority);
        return acknowledgment(recordAcceptance(existing)!);
      }
      const acceptedAt = integer(Date.now());
      const deadline = integer(acceptedAt + request.allowanceMs);
      const record: Extract<JournalRecord, { kind: 'offline-acceptance' }> = {
        kind: 'offline-acceptance',
        acceptanceId: randomUUID(),
        request,
        requestDigest: sha256(digest(request)),
        configurationDigest: sha256(this.meta.configurationDigest),
        ownerId: this.meta.owner,
        acceptedAt,
        deadline,
      };
      const meta: Meta = { ...this.meta, version: this.meta.version === 3 ? 3 : 2 };
      const records = [...this.records, record];
      const values = (this.meta.version === 1 ? records : [record]).map((r) => ({
        index: records.indexOf(r) + 1,
        body: JSON.stringify(r),
        digest: digest(r),
      }));
      let checkingAuthority = false;
      try {
        this.db.exec('BEGIN IMMEDIATE');
        this.db
          .prepare('UPDATE meta SET body=?,digest=? WHERE id=1')
          .run(JSON.stringify(meta), digest(meta));
        const write = this.db.prepare(
          'INSERT INTO runs VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET body=excluded.body,digest=excluded.digest',
        );
        for (const value of values) write.run(value.index, value.body, value.digest);
        checkingAuthority = true;
        requireCurrentAuthority(assertCurrentAuthority);
        checkingAuthority = false;
        this.db.exec('COMMIT');
      } catch (error) {
        if (!checkingAuthority) this.broken = true;
        try {
          if (this.db.isTransaction) this.db.exec('ROLLBACK');
        } catch (rollbackError) {
          this.broken = true;
          throw rollbackError;
        }
        throw error;
      }
      this.meta = meta;
      this.records = records;
      return acknowledgment(record);
    });
    this.journalQueue = operation.catch(() => {});
    return operation;
  }
  private consume(
    value: FrozenBrowserAcceptance,
    sample: FrozenBrowserCurrentAllowance,
    signal: AbortSignal,
    observeAdmission?: FrozenBrowserAdmissionObserver,
  ): Promise<FrozenBrowserConsumption> {
    let accepted: FrozenBrowserAcceptance;
    try {
      if (this.closing || this.broken) fail('validator-closed');
      const snapshot = exact(admissionSnapshot(value), [
        'acceptanceId',
        'request',
        'requestDigest',
        'configurationDigest',
        'ownerId',
        'acceptedAt',
        'deadline',
      ]);
      accepted = acknowledgment(
        parseAcceptance({ kind: 'offline-acceptance', ...snapshot }, this.meta),
      );
      const retained = this.records.find((r) => key(recordRequest(r)) === key(accepted.request));
      if (
        !retained ||
        !recordAcceptance(retained) ||
        !same(acknowledgment(recordAcceptance(retained)!), accepted)
      )
        fail('validator-identity-conflict');
      if (typeof sample !== 'function') fail('invalid-worker-authority-guard');
      if (observeAdmission !== undefined && typeof observeAdmission !== 'function')
        fail('invalid-worker-admission-observer');
      signal.throwIfAborted();
      currentAllowance(sample);
      if (this.consumption) {
        if (!same(this.consumption.acceptance, accepted)) fail('validator-busy');
        return this.consumption.promise.then((result) => {
          signal.throwIfAborted();
          currentAllowance(sample);
          return structuredClone(result);
        });
      }
      if (this.active) fail('validator-busy');
    } catch (error) {
      return Promise.reject(error);
    }
    const controller = new AbortController();
    const abort = () => controller.abort(new Error('action-cancelled'));
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
    let lastWorkerTime: number | undefined;
    const workerTime = () => {
      const now = integer(Date.now());
      if (lastWorkerTime !== undefined && now < lastWorkerTime) fail('invalid-worker-clock');
      lastWorkerTime = now;
      return now;
    };
    const assertLive = () => {
      if (this.closing || this.broken) fail('validator-closed');
      controller.signal.throwIfAborted();
    };
    const authority = () => {
      assertLive();
      const remaining = currentAllowance(sample);
      assertLive();
      return remaining;
    };
    let effectiveDeadline: number | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let executing = false;
    const bound = (deadline: number) => {
      const before = workerTime();
      const remaining = authority();
      const after = workerTime();
      assertLive();
      const previousDeadline = effectiveDeadline ?? deadline;
      effectiveDeadline = Math.min(previousDeadline, deadline, integer(before + remaining));
      if (after >= effectiveDeadline) fail('worker-authority-denied');
      if (executing && (timer === undefined || effectiveDeadline < previousDeadline)) {
        clearTimeout(timer);
        timer = setTimeout(
          () => controller.abort(new Error('allowance-exhausted')),
          effectiveDeadline - after,
        );
      }
      return effectiveDeadline;
    };
    const admission = this.journalQueue.then(async (): Promise<ConsumptionAdmission> => {
      authority();
      await this.guard();
      const record =
        this.records.find((r) => recordAcceptance(r)?.acceptanceId === accepted.acceptanceId) ??
        fail('validator-identity-conflict');
      if (!same(acknowledgment(recordAcceptance(record)!), accepted))
        fail('validator-identity-conflict');
      if (record.kind === 'consumed-acceptance') {
        authority();
        return { kind: 'existing', run: record.execution.run };
      }
      if (this.runs.some((r) => r.ledger.build === 'unknown'))
        fail('validator-daemon-build-unresolved');
      if (
        this.runs.some(
          (r) => r.result.kind !== 'settled' || r.result.report.cleanup.kind === 'incomplete',
        )
      )
        fail('validator-unsettled');
      if (
        this.meta.attempts >= limits.attempts ||
        this.meta.contribution + limits.context > limits.contribution
      )
        fail('validator-lifetime-limit');
      const runId = randomUUID();
      const nonce = randomBytes(32).toString('hex');
      const admittedAt = workerTime();
      const allowance = Math.min(authority(), accepted.request.allowanceMs);
      const deadline = integer(admittedAt + allowance);
      const run: Run = {
        intent: {
          runId,
          request: accepted.request,
          requestDigest: accepted.requestDigest,
          configurationDigest: accepted.configurationDigest,
          nonce,
          owner: accepted.ownerId,
          imageTag: `eitri-frozen-browser:${runId}`,
          containerName: `eitri-frozen-browser-${runId}`,
          admittedAt,
          deadline,
          reservation: limits.context,
        },
        ledger: { build: 'not-started', image: { kind: 'none' }, container: { kind: 'none' } },
        result: { kind: 'pending' },
      };
      const consumed: ConsumedAcceptanceRecord = {
        kind: 'consumed-acceptance',
        acceptance: recordAcceptance(record)!,
        execution: {
          admission: {
            kind: 'current-action-allowance',
            translatedAt: admittedAt,
            translatedAllowanceMs: allowance,
          },
          run,
        },
      };
      const meta: Meta = {
        ...this.meta,
        version: 3,
        attempts: this.meta.attempts + 1,
        contribution: this.meta.contribution + limits.context,
      };
      const index = this.records.indexOf(record);
      let checkingAuthority = false;
      try {
        this.db.exec('BEGIN IMMEDIATE');
        this.db
          .prepare('UPDATE meta SET body=?,digest=? WHERE id=1')
          .run(JSON.stringify(meta), digest(meta));
        this.db
          .prepare('UPDATE runs SET body=?,digest=? WHERE id=?')
          .run(JSON.stringify(consumed), digest(consumed), index + 1);
        checkingAuthority = true;
        bound(deadline);
        checkingAuthority = false;
        this.db.exec('COMMIT');
      } catch (error) {
        if (!checkingAuthority) this.broken = true;
        try {
          if (this.db.isTransaction) this.db.exec('ROLLBACK');
        } catch (rollbackError) {
          this.broken = true;
          throw rollbackError;
        }
        throw error;
      }
      this.meta = meta;
      this.records[index] = consumed;
      if (observeAdmission) {
        const result: unknown = observeAdmission(
          structuredClone({
            acceptance: accepted,
            consumedRun: {
              acceptanceId: accepted.acceptanceId,
              runId,
              requestDigest: accepted.requestDigest,
            },
            admittedAt,
            deadline,
          }),
        );
        if (result !== undefined) {
          if (types.isPromise(result))
            void Promise.prototype.then.call(result, undefined, () => {});
          fail('invalid-worker-admission-observer');
        }
      }
      this.forwardGuards.set(controller.signal, () => {
        try {
          return bound(deadline);
        } catch (error) {
          controller.abort(error);
          throw error;
        }
      });
      return { kind: 'new', run };
    });
    this.journalQueue = admission.catch(() => {});
    const promise = admission.then(async ({ kind, run }) => {
      if (kind === 'existing' && run.result.kind === 'pending') fail('validator-unsettled');
      if (kind === 'new') {
        executing = true;
        await this.executeAdmitted(run, controller);
      }
      const forward = this.forwardGuards.get(controller.signal);
      if (forward) forward();
      else authority();
      const observation = recoveryRun(run);
      if (observation.state === 'pending') return fail('validator-result-not-recorded');
      return { acceptanceId: accepted.acceptanceId, run: observation };
    });
    const owned = { acceptance: accepted, controller, promise };
    this.consumption = owned;
    void promise
      .finally(() => {
        clearTimeout(timer);
        signal.removeEventListener('abort', abort);
        this.forwardGuards.delete(controller.signal);
        if (this.consumption === owned) this.consumption = null;
      })
      .catch(() => {});
    return promise.then((result) => structuredClone(result));
  }
  validate(value: FrozenBrowserRequest, signal: AbortSignal): Promise<FrozenBrowserReport> {
    try {
      if (this.closing || this.broken) fail('validator-closed');
      const request = frozenBrowserRequest(value),
        requestDigest = digest(request);
      if (this.records.some((r) => recordAcceptance(r) && key(recordRequest(r)) === key(request)))
        fail('validator-acceptance-not-executable');
      const existing = this.runs.find((r) => key(r.intent.request) === key(request));
      if (existing && existing.intent.requestDigest !== requestDigest)
        fail('validator-identity-conflict');
      if (this.active && key(this.active.request) === key(request)) {
        if (this.active.digest !== requestDigest) fail('validator-identity-conflict');
        this.attach(signal, this.active);
        return this.active.promise.then((r) => structuredClone(r));
      }
      if (existing) {
        if (existing.result.kind !== 'settled') return fail('validator-unsettled');
        return Promise.resolve(structuredClone(existing.result.report));
      }
      if (this.active || this.consumption) fail('validator-busy');
      if (this.runs.some((r) => r.ledger.build === 'unknown'))
        fail('validator-daemon-build-unresolved');
      if (
        this.meta.attempts >= limits.attempts ||
        this.meta.contribution + limits.context > limits.contribution
      )
        fail('validator-lifetime-limit');
      signal.throwIfAborted();
      const controller = new AbortController();
      const promise = Promise.resolve().then(() => this.execute(request, controller));
      const active = { request, digest: requestDigest, controller, promise };
      this.active = active;
      this.attach(signal, active);
      void promise
        .finally(() => {
          if (this.active === active) this.active = null;
        })
        .catch(() => {});
      return promise.then((r) => structuredClone(r));
    } catch (error) {
      return Promise.reject(error);
    }
  }
  private attach(signal: AbortSignal, active: NonNullable<FrozenBrowserValidator['active']>) {
    const abort = () => active.controller.abort(new Error('action-cancelled'));
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
    void active.promise.finally(() => signal.removeEventListener('abort', abort)).catch(() => {});
  }
  private client(
    args: string[],
    deadline: number,
    signal?: AbortSignal,
    input?: Buffer,
    stdoutLimit = limits.control,
  ): Promise<DockerResult> {
    if (signal) deadline = Math.min(deadline, this.forwardGuards.get(signal)?.() ?? deadline);
    return this.docker({ args, deadline, signal, input, stdoutLimit, stderrLimit: limits.stderr });
  }
  private async checked(args: string[], deadline: number, signal?: AbortSignal): Promise<Buffer> {
    if (signal) this.forwardGuards.get(signal)?.();
    const result = await this.client(args, deadline, signal);
    if (signal) this.forwardGuards.get(signal)?.();
    if (result.kind !== 'exited' || result.status !== 0) return fail('docker-operation-failed');
    return result.stdout;
  }
  private async inspect(
    kind: 'image' | 'container',
    reference: string,
    deadline: number,
    signal?: AbortSignal,
  ) {
    return single(
      parseJson(
        await this.checked(
          kind === 'image' ? ['image', 'inspect', reference] : ['container', 'inspect', reference],
          deadline,
          signal,
        ),
      ),
    );
  }
  private async base(deadline: number, signal?: AbortSignal) {
    const image = verifyImage(await this.inspect('image', baseTag, deadline, signal), true);
    return {
      id: imageId(image.Id),
      architecture: 'arm64',
      os: 'linux',
      rootFS: object(image.RootFS),
      env: envSet(object(image.Config).Env),
    };
  }
  private async execute(
    request: FrozenBrowserRequest,
    controller: AbortController,
  ): Promise<FrozenBrowserReport> {
    const admittedAt = Date.now(),
      runId = randomUUID();
    const run: Run = {
      intent: {
        runId,
        request,
        requestDigest: digest(request),
        configurationDigest: this.meta.configurationDigest,
        nonce: randomBytes(32).toString('hex'),
        owner: this.meta.owner,
        imageTag: `eitri-frozen-browser:${runId}`,
        containerName: `eitri-frozen-browser-${runId}`,
        admittedAt,
        deadline: admittedAt + request.allowanceMs,
        reservation: limits.context,
      },
      ledger: { build: 'not-started', image: { kind: 'none' }, container: { kind: 'none' } },
      result: { kind: 'pending' },
    };
    const admission = this.journalQueue.then(async () => {
      this.records.push({ kind: 'execution', run });
      this.meta.attempts++;
      this.meta.contribution += limits.context;
      await this.saveNow(run);
    });
    this.journalQueue = admission.catch(() => {});
    await admission;
    return this.executeAdmitted(run, controller);
  }
  private async executeAdmitted(
    run: Run,
    controller: AbortController,
  ): Promise<FrozenBrowserReport> {
    const { request, admittedAt, runId } = run.intent;
    const forward = () => {
      controller.signal.throwIfAborted();
      this.forwardGuards.get(controller.signal)?.();
    };
    const timer = this.forwardGuards.has(controller.signal)
      ? undefined
      : setTimeout(
          () => controller.abort(new Error('allowance-exhausted')),
          Math.max(1, run.intent.deadline - Date.now()),
        );
    const signal = controller.signal,
      deadline = run.intent.deadline;
    let reportEvidence: FrozenBrowserEvidence | null = null;
    let result: FrozenBrowserOutcome;
    try {
      forward();
      const workspace = this.workspace ?? fail('validator-workspace-required');
      const files = await workspace.readFrozen(request.frozen, signal);
      forward();
      const manifest: Manifest = files
        .map((f) => ({ path: f.virtualPath, size: f.bytes.length, sha256: checksum(f.bytes) }))
        .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
      const application = isApplication(request);
      if (application) {
        applicationVariant(request.scenarioId, manifest);
        const dependencies = verifyImage(
          await this.inspect('image', applicationDependencies.tag, deadline, signal),
        );
        if (dependencies.Id !== applicationDependencies.id)
          fail('application-dependencies-changed');
      }
      const applicationFiles = application
        ? (JSON.parse(this.assets.application.toString('utf8')) as {
            path: string;
            base64: string;
          }[])
        : [];
      const dockerfile = application
        ? Buffer.from(
            this.assets.dockerfile
              .toString('utf8')
              .replace(
                'COPY --chown=1001:1001 rootfs/ /',
                `COPY --from=${applicationDependencies.tag} --chown=0:0 /home/pwuser/node_modules /home/pwuser/node_modules\nCOPY --chown=0:0 --chmod=0555 application/ /opt/verify/\nCOPY --chown=1001:1001 rootfs/ /`,
              ),
          )
        : this.assets.dockerfile;
      const directories = new Set([
        'rootfs',
        'rootfs/snapshot',
        ...(application ? ['application', 'application/regressions'] : []),
      ]);
      for (const f of files) {
        const components = f.virtualPath.split('/');
        components.pop();
        while (components.length) {
          directories.add(`rootfs/snapshot/${components.join('/')}`);
          components.pop();
        }
      }
      const context = tar([
        ...[...directories]
          .sort()
          .map((path) => ({ path, bytes: Buffer.alloc(0), directory: true })),
        { path: 'Dockerfile', bytes: dockerfile },
        ...applicationFiles.map((file) => ({
          path: `application/${file.path}`,
          bytes: Buffer.from(file.base64, 'base64'),
        })),
        { path: 'driver.mjs', bytes: this.assets.driver },
        { path: 'watchdog.mjs', bytes: this.assets.watchdog },
        { path: 'scenario.json', bytes: this.assets.scenario },
        ...files.map((f) => ({
          path: `rootfs/snapshot/${f.virtualPath}`,
          bytes: Buffer.from(f.bytes),
        })),
      ]);
      const server = object(
        parseJson(
          await this.checked(['version', '--format', '{{json .Server}}'], deadline, signal),
        ),
      );
      const policy = reviewedPolicy(this.assets.policy);
      if (!matchesEngine(server.Version, server.Arch, server.GitCommit, policy))
        fail('unreviewed-docker-engine');
      const security = array(
        parseJson(
          await this.checked(['info', '--format', '{{json .SecurityOptions}}'], deadline, signal),
        ),
        32,
      );
      if (!security.includes('name=seccomp,profile=builtin')) fail('docker-seccomp-unavailable');
      const before = await this.base(deadline, signal);
      run.ledger.build = 'unknown';
      run.ledger.image = { kind: 'intent' };
      await this.save(run);
      forward();
      const build = await this.client(
        [
          'build',
          '--pull=false',
          '--network=none',
          '--progress=plain',
          '--platform=linux/arm64',
          '--label',
          `${labelOwner}=${run.intent.owner}`,
          '--label',
          `${labelRun}=${runId}`,
          '--tag',
          run.intent.imageTag,
          '-',
        ],
        deadline,
        signal,
        context,
      );
      if (build.kind === 'lost') return fail('daemon-build-unresolved');
      run.ledger.build = 'completed';
      await this.save(run);
      forward();
      if (
        build.status !== 0 ||
        /\[auth\]|\bpulling\b|pull access|https?:\/\/|failed to (?:authorize|fetch .*token)|dial tcp|proxyconnect|no such host/i.test(
          `${build.stdout}\n${build.stderr}`,
        )
      )
        fail('copy-build-failed-or-network-observed');
      if (
        application &&
        (await this.inspect('image', applicationDependencies.tag, deadline, signal)).Id !==
          applicationDependencies.id
      )
        fail('application-dependencies-changed');
      const after = await this.base(deadline, signal);
      if (!same(before, after)) fail('base-image-changed');
      const image = verifyImage(await this.inspect('image', run.intent.imageTag, deadline, signal));
      labels(run, image.Config);
      const derivedId = imageId(image.Id),
        config = object(image.Config);
      if (
        derivedId === baseId ||
        !same(
          array(object(image.RootFS).Layers, 256).slice(0, array(before.rootFS.Layers, 256).length),
          before.rootFS.Layers,
        ) ||
        array(object(image.RootFS).Layers, 256).length <= array(before.rootFS.Layers, 256).length ||
        !same(config.Entrypoint, entrypoint) ||
        (config.Cmd !== undefined && config.Cmd !== null && !same(config.Cmd, [])) ||
        config.User !== '1001:1001' ||
        config.WorkingDir !== '/opt/eitri' ||
        !same(envSet(config.Env), before.env)
      )
        fail('derived-image-binding');
      run.ledger.image = { kind: 'acquired', id: derivedId };
      await this.save(run);
      forward();
      const bindings = [
        `EITRI_DEADLINE=${deadline}`,
        `EITRI_NONCE=${run.intent.nonce}`,
        `EITRI_REQUEST=${run.intent.requestDigest}`,
        `EITRI_SCENARIO=${request.scenarioId}`,
      ];
      const expectedEnv = envSet([...before.env, ...bindings]);
      run.ledger.container = { kind: 'intent' };
      await this.save(run);
      forward();
      const created = containerId(
        (
          await this.checked(
            [
              'create',
              '--name',
              run.intent.containerName,
              '--label',
              `${labelOwner}=${run.intent.owner}`,
              '--label',
              `${labelRun}=${runId}`,
              '--platform',
              'linux/arm64',
              '--user',
              '1001:1001',
              '--read-only',
              '--network',
              'none',
              '--cap-drop',
              'ALL',
              '--security-opt',
              'no-new-privileges',
              '--security-opt',
              `seccomp=${join(this.directory, 'seccomp.json')}`,
              '--cpus',
              '2',
              '--memory',
              '4g',
              '--memory-swap',
              '4g',
              '--pids-limit',
              '256',
              '--ipc',
              'private',
              '--shm-size',
              '256m',
              '--tmpfs',
              '/tmp:rw,exec,nosuid,size=256m,uid=1001,gid=1001',
              '--ulimit',
              'core=0',
              '--stop-timeout',
              '2',
              ...bindings.flatMap((binding) => ['--env', binding]),
              derivedId,
            ],
            deadline,
            signal,
          )
        )
          .toString('utf8')
          .trim(),
      );
      run.ledger.container = { kind: 'acquired', id: created };
      await this.save(run);
      forward();
      const container = await this.inspect('container', created, deadline, signal);
      const applied = inspectApplied(run, container, derivedId, expectedEnv, this.assets.policy);
      forward();
      const execution = await this.client(
        ['start', '-a', created],
        deadline,
        signal,
        undefined,
        limits.stdout,
      );
      if (execution.kind === 'lost') return fail('execution-client-lost');
      const stopped = await this.inspect('container', created, deadline, signal);
      labels(run, stopped.Config);
      const state = object(stopped.State);
      if (
        stopped.Id !== created ||
        stopped.Image !== derivedId ||
        state.Status !== 'exited' ||
        state.ExitCode !== 0 ||
        state.OOMKilled !== false ||
        execution.status !== 0
      )
        fail('worker-exit-failed');
      const parsed = protocol(execution.stdout, run.intent, manifest, this.assets);
      reportEvidence = evidence({
        provenance: {
          requestDigest: run.intent.requestDigest,
          configurationDigest: run.intent.configurationDigest,
          frozen: request.frozen,
          transfer: manifest,
          contextBytes: context.length,
          contextSha256: checksum(context),
          assets: Object.fromEntries(Object.entries(this.assets).map(([k, v]) => [k, checksum(v)])),
          policy: {
            sha256: policy.sha256,
            engineCommit: policy.engineCommit,
            baselineSha256: policy.baselineSha256,
          },
          engine: {
            version: server.Version,
            arch: server.Arch,
            commit: server.GitCommit,
            security,
          },
          baseBefore: before,
          baseAfter: after,
          imageId: derivedId,
          containerId: created,
          applied,
          admittedAt,
          deadline,
          finishedAt: Date.now(),
          exitCode: execution.status,
          oomKilled: false,
          stdoutSha256: checksum(execution.stdout),
          stderrSha256: checksum(execution.stderr),
          buildStdoutSha256: checksum(build.stdout),
          buildStderrSha256: checksum(build.stderr),
        },
        observations: parsed.observed,
        png: parsed.png,
      });
      forward();
      result = classify(request, parsed.observed);
    } catch {
      result =
        run.ledger.build === 'unknown'
          ? { kind: 'uncertain', code: 'daemon-build-unresolved' }
          : signal.aborted
            ? { kind: 'cancelled', code: 'cancelled-or-allowance-exhausted' }
            : { kind: 'infrastructure-failed', code: 'frozen-browser-check-failed' };
    } finally {
      clearTimeout(timer);
    }
    try {
      forward();
    } catch {
      controller.abort(new Error('worker-authority-denied'));
    }
    if (signal.aborted && result.kind !== 'uncertain')
      result = { kind: 'cancelled', code: 'cancelled-or-allowance-exhausted' };
    await this.guard();
    try {
      forward();
    } catch {
      controller.abort(new Error('worker-authority-denied'));
    }
    if (signal.aborted && result.kind !== 'uncertain')
      result = { kind: 'cancelled', code: 'cancelled-or-allowance-exhausted' };
    run.result = { kind: 'recorded', outcome: result, evidence: reportEvidence };
    await this.save(run, signal);
    return this.finalize(run);
  }
  private async resourceIds(
    run: Run,
    kind: 'image' | 'container',
    deadline: number,
  ): Promise<string[]> {
    const resource = run.ledger[kind];
    const filter =
      kind === 'container'
        ? [
            '--filter',
            resource.kind === 'acquired'
              ? `id=${resource.id}`
              : `name=^/${run.intent.containerName}$`,
          ]
        : resource.kind === 'acquired'
          ? []
          : ['--filter', `reference=${run.intent.imageTag}`];
    const bytes = await this.checked(
      [kind, 'ls', '--all', '--no-trunc', '--quiet', ...filter],
      deadline,
    );
    const text = bytes.toString('utf8').trim();
    const ids = text
      ? text.split('\n').map((v) => (kind === 'image' ? imageId(v) : containerId(v)))
      : [];
    return resource.kind === 'acquired' ? ids.filter((v) => v === resource.id) : [...new Set(ids)];
  }
  private async remove(run: Run, kind: 'image' | 'container', deadline: number) {
    if (run.ledger[kind].kind === 'none') return;
    const ids = await this.resourceIds(run, kind, deadline);
    if (!ids.length) {
      if (kind === 'container' && run.ledger.container.kind === 'intent')
        fail('container-acquisition-unresolved');
      return;
    }
    if (ids.length !== 1) fail('ambiguous-resource-identity');
    const inspected = await this.inspect(kind, ids[0], deadline);
    labels(run, inspected.Config);
    const actual = kind === 'image' ? imageId(inspected.Id) : containerId(inspected.Id);
    const known = run.ledger[kind];
    if (known.kind === 'acquired' && known.id !== actual) fail('resource-identity-mismatch');
    if (kind === 'image' && (actual === baseId || !same(inspected.RepoTags, [run.intent.imageTag])))
      fail('image-ownership-mismatch');
    if (kind === 'container' && inspected.Name !== `/${run.intent.containerName}`)
      fail('container-name-mismatch');
    run.ledger[kind] = { kind: 'acquired', id: actual };
    await this.save(run);
    await this.checked(
      kind === 'image'
        ? ['image', 'rm', run.intent.imageTag]
        : ['container', 'rm', '--force', actual],
      deadline,
    );
    if ((await this.resourceIds(run, kind, deadline)).length) fail('resource-removal-unconfirmed');
  }
  private async finalize(run: Run): Promise<FrozenBrowserReport> {
    if (run.result.kind === 'pending') return fail('validator-result-not-recorded');
    const saved = run.result.kind === 'recorded' ? run.result : run.result.report;
    let cleaned: FrozenBrowserCleanup;
    try {
      await this.guard();
      const deadline = Date.now() + limits.cleanupMs;
      await this.remove(run, 'container', deadline);
      if (run.ledger.build === 'unknown') fail('daemon-build-unresolved');
      await this.remove(run, 'image', deadline);
      cleaned = {
        kind:
          run.ledger.image.kind === 'none' && run.ledger.container.kind === 'none'
            ? 'not-needed'
            : 'owned-removed',
        cache: 'retained',
      };
    } catch {
      cleaned = {
        kind: 'incomplete',
        cache: 'retained',
        code:
          run.ledger.build === 'unknown' ? 'daemon-build-unresolved' : 'owned-cleanup-unconfirmed',
      };
    }
    const report: FrozenBrowserReport = {
      runId: run.intent.runId,
      request: run.intent.request,
      outcome: saved.outcome,
      evidence: saved.evidence,
      cleanup: cleaned,
    };
    run.result = { kind: 'settled', report };
    await this.save(run);
    return report;
  }
  close(): Promise<void> {
    if (this.closing) return this.closing;
    const active = this.active;
    const consumption = this.consumption;
    this.closing = Promise.resolve().then(async () => {
      active?.controller.abort(new Error('validator-closing'));
      consumption?.controller.abort(new Error('validator-closing'));
      try {
        const drained = await Promise.allSettled([active?.promise, consumption?.promise]);
        if (drained.some((r) => r.status === 'rejected') && this.broken)
          fail('validator-journal-failed');
      } finally {
        await this.journalQueue;
        await Promise.allSettled(this.reads);
        this.db.close();
        owners.delete(this.directory);
      }
    });
    return this.closing;
  }
}
