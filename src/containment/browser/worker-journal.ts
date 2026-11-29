// Role-shaped capabilities on one worker journal location (ADR-0009). The method called, or the
// handle held, is the role: inventory and history reads perform no Docker effects, acceptance cannot
// execute, and only a consumer (or the direct validator) takes a workspace or a Docker client.
//
// The exported role openers and readers below the public classes are internal to
// src/containment/browser/ (index.ts does not export them); the module's own tests use them.
import { resolve } from 'node:path';
import { fail } from '../../domain.ts';
import { caseId, sha256 } from '../../workspace.ts';
import type { WorkspaceStore } from '../../workspace.ts';
import type { DockerClient } from './docker-cli.ts';
import { acknowledgment, consumedHistory, recordAcceptance, recordRequest } from './journal.ts';
import { admissionSnapshot } from './report.ts';
import type {
  FrozenBrowserAcceptance,
  FrozenBrowserAcceptanceJournal,
  FrozenBrowserAdmissionObserver,
  FrozenBrowserCleanupReconciliation,
  FrozenBrowserConsumedReport,
  FrozenBrowserConsumedRunKey,
  FrozenBrowserConsumption,
  FrozenBrowserConsumptionJournal,
  FrozenBrowserCurrentAllowance,
  FrozenBrowserJournal,
  FrozenBrowserJournalIdentity,
  FrozenBrowserReport,
  FrozenBrowserRequest,
  HistoricalWorkerSelection,
  RecoveryInventory,
} from './types.ts';
import { FrozenBrowserValidator } from './validator.ts';
import { exact, id, integer } from './values.ts';

/** A held consumption handle: the only journal role that can execute, and only accepted requests. */
export type WorkerConsumer = FrozenBrowserConsumptionJournal;

export type WorkerJournalLocation = Readonly<{
  directory: string;
  identity: FrozenBrowserJournalIdentity;
}>;

// Omits an absent client so test defaults for validators opened without one still apply.
const client = (docker: DockerClient | undefined) => (docker === undefined ? {} : { docker });
const requireAuthority = (assertCurrentAuthority: () => true) => {
  if (assertCurrentAuthority() !== true) fail('worker-authority-denied');
};

/** Creates the journal if absent and returns the identity that pins it; never recovers or runs Docker. */
export function createWorkerJournal(directory: string): Promise<FrozenBrowserJournalIdentity> {
  return FrozenBrowserValidator.create(directory);
}

/**
 * One existing journal pinned to an independently supplied identity. Each method holds the
 * directory exclusively for its own duration; a consumer holds it until closed.
 */
export class WorkerJournal {
  private directory: string;
  private identity: FrozenBrowserJournalIdentity;
  constructor(location: WorkerJournalLocation) {
    this.directory = location.directory;
    this.identity = location.identity;
  }
  /** Normalises interrupted pending runs, then reads the inventory. No Docker effects. */
  async inventory(): Promise<RecoveryInventory> {
    // Every role is pinned; only the module's own tests open an identity-less inventory.
    pinned({ directory: this.directory, expectedIdentity: this.identity });
    const journal = await openInventory({
      directory: this.directory,
      expectedIdentity: this.identity,
    });
    try {
      return await journal.inventory();
    } finally {
      await journal.close();
    }
  }
  /** Records one acceptance, checking authority once the journal is held and before release. */
  async accept(
    request: FrozenBrowserRequest,
    assertCurrentAuthority: () => true,
  ): Promise<FrozenBrowserAcceptance> {
    if (typeof assertCurrentAuthority !== 'function') fail('invalid-worker-authority-guard');
    const journal = await openAcceptance({
      directory: this.directory,
      expectedIdentity: this.identity,
    });
    try {
      requireAuthority(assertCurrentAuthority);
      const accepted = await journal.accept(request, assertCurrentAuthority);
      requireAuthority(assertCurrentAuthority);
      return accepted;
    } finally {
      await journal.close();
    }
  }
  /** Holds the journal for consumption until the returned handle closes. */
  consumer(
    options: Readonly<{ workspace: WorkspaceStore; docker?: DockerClient }>,
  ): Promise<WorkerConsumer> {
    return openConsumption({
      directory: this.directory,
      workspace: options.workspace,
      ...client(options.docker),
      expectedIdentity: this.identity,
    });
  }
  /** Reads exactly one consumed run without recovery, worker effects or report admission. */
  consumedReport(consumedRun: FrozenBrowserConsumedRunKey): Promise<FrozenBrowserConsumedReport> {
    return readConsumedReport({
      directory: this.directory,
      expectedIdentity: this.identity,
      consumedRun,
    });
  }
  /** Selects one action's detached history without recovery or report admission. */
  selection(
    action: Readonly<{ caseId: string; actionId: string; epoch: number }>,
  ): Promise<HistoricalWorkerSelection | null> {
    return readHistoricalSelection({
      directory: this.directory,
      expectedIdentity: this.identity,
      action,
    });
  }
  /** Retries one consumed run's incomplete cleanup; never executes or exports evidence. */
  reconcile(
    consumedRun: FrozenBrowserConsumedRunKey,
    options: Readonly<{ workspace: WorkspaceStore; docker?: DockerClient }>,
  ): Promise<FrozenBrowserCleanupReconciliation> {
    return reconcileConsumed({
      directory: this.directory,
      workspace: options.workspace,
      ...client(options.docker),
      expectedIdentity: this.identity,
      consumedRun,
    });
  }
}

/**
 * Direct synthetic validation (legacy `execution` records), used by tests only. Opening creates or
 * opens the journal and finalises recorded or incomplete runs; no WorkerJournal role reaches it.
 */
export class DirectValidator {
  private validator: FrozenBrowserValidator;
  private constructor(validator: FrozenBrowserValidator) {
    this.validator = validator;
  }
  /** `identity`, when given, pins an existing journal as WorkerJournal does. */
  static async open(
    options: Readonly<{
      directory: string;
      workspace: WorkspaceStore;
      docker?: DockerClient;
      identity?: FrozenBrowserJournalIdentity;
    }>,
  ): Promise<DirectValidator> {
    return new DirectValidator(
      await openDirect({
        directory: options.directory,
        workspace: options.workspace,
        ...client(options.docker),
        ...(options.identity === undefined ? {} : { expectedIdentity: options.identity }),
      }),
    );
  }
  validate(request: FrozenBrowserRequest, signal: AbortSignal): Promise<FrozenBrowserReport> {
    return this.validator.validate(request, signal);
  }
  close(): Promise<void> {
    return this.validator.close();
  }
}

// Internal role openers. Each acquires the directory exclusively and normalises interrupted
// pending runs; the returned frozen handle carries only its role's methods.
type RoleOptions = Readonly<{
  directory: string;
  workspace?: WorkspaceStore;
  docker?: DockerClient;
  expectedIdentity?: FrozenBrowserJournalIdentity;
}>;
type PinnedOptions = RoleOptions & Readonly<{ expectedIdentity: FrozenBrowserJournalIdentity }>;
const pinned = (options: RoleOptions) => {
  if (options.expectedIdentity === undefined) fail('worker-journal-identity-required');
};

/** Requires an existing owned journal. Recovery may write SQLite but performs no worker effects. */
export async function openInventory(options: RoleOptions): Promise<FrozenBrowserJournal> {
  const validator = await FrozenBrowserValidator.acquire(options);
  return Object.freeze({
    inventory: () => validator.inventory(),
    close: () => validator.close(),
  });
}
export async function openAcceptance(
  options: PinnedOptions,
): Promise<FrozenBrowserAcceptanceJournal> {
  pinned(options);
  const validator = await FrozenBrowserValidator.acquire(options);
  return Object.freeze({
    accept: (request: FrozenBrowserRequest, assertCurrentAuthority: () => true) =>
      validator.accept(request, assertCurrentAuthority),
    inventory: () => validator.inventory(),
    close: () => validator.close(),
  });
}
export async function openConsumption(
  options: PinnedOptions & Readonly<{ workspace: WorkspaceStore }>,
): Promise<FrozenBrowserConsumptionJournal> {
  pinned(options);
  const validator = await FrozenBrowserValidator.acquire(options);
  return Object.freeze({
    accept: (request: FrozenBrowserRequest, assertCurrentAuthority: () => true) =>
      validator.accept(request, assertCurrentAuthority),
    consume: (
      acceptance: FrozenBrowserAcceptance,
      sample: FrozenBrowserCurrentAllowance,
      signal: AbortSignal,
      observeAdmission?: FrozenBrowserAdmissionObserver,
    ): Promise<FrozenBrowserConsumption> =>
      validator.consume(acceptance, sample, signal, observeAdmission),
    inventory: () => validator.inventory(),
    close: () => validator.close(),
  });
}
/** Creates or opens the journal and finalises recorded or incomplete runs (cleanup may reach Docker). */
export function openDirect(
  options: RoleOptions & Readonly<{ workspace: WorkspaceStore }>,
): Promise<FrozenBrowserValidator> {
  return FrozenBrowserValidator.acquire({ ...options, direct: true });
}

/** Repairs one consumed run's historical cleanup without execution or evidence export. */
export async function reconcileConsumed(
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
    return await validator.reconcile(consumedRun);
  } finally {
    await validator.close();
  }
}

/** Reads exactly one consumed run without recovery, worker effects, or report admission. */
export async function readConsumedReport(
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
export async function readHistoricalSelection(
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
