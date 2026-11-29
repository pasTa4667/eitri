// Role-shaped capabilities on one worker journal location (ADR-0009). The method called, or the
// handle held, is the role: inventory and history reads perform no Docker effects, acceptance cannot
// execute, and only a consumer (or the direct validator) takes a workspace or a Docker client.
//
// Transitional (C5a): each entry point calls the validator's old static openers and readers at call
// time, so tests that patch those statics keep observing these calls. C5b moves the logic here.
import { fail } from '../../domain.ts';
import type { WorkspaceStore } from '../../workspace.ts';
import type { DockerClient } from './docker-cli.ts';
import type {
  FrozenBrowserAcceptance,
  FrozenBrowserAdmissionObserver,
  FrozenBrowserCleanupReconciliation,
  FrozenBrowserConsumedReport,
  FrozenBrowserConsumedRunKey,
  FrozenBrowserConsumption,
  FrozenBrowserCurrentAllowance,
  FrozenBrowserJournalIdentity,
  FrozenBrowserReport,
  FrozenBrowserRequest,
  HistoricalWorkerSelection,
  RecoveryInventory,
} from './types.ts';
import { FrozenBrowserValidator } from './validator.ts';

/** A held consumption handle: the only journal role that can execute, and only accepted requests. */
export type WorkerConsumer = Readonly<{
  accept(
    request: FrozenBrowserRequest,
    assertCurrentAuthority: () => true,
  ): Promise<FrozenBrowserAcceptance>;
  consume(
    acceptance: FrozenBrowserAcceptance,
    sampleCurrentAllowance: FrozenBrowserCurrentAllowance,
    signal: AbortSignal,
    observeAdmission?: FrozenBrowserAdmissionObserver,
  ): Promise<FrozenBrowserConsumption>;
  inventory(): Promise<RecoveryInventory>;
  close(): Promise<void>;
}>;

export type WorkerJournalLocation = Readonly<{
  directory: string;
  identity: FrozenBrowserJournalIdentity;
}>;

// Omits an absent client so test defaults for validators opened without one still apply.
const client = (docker: DockerClient | undefined) => (docker === undefined ? {} : { docker });
const require = (assertCurrentAuthority: () => true) => {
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
    const journal = await FrozenBrowserValidator.open({
      directory: this.directory,
      mode: 'journal-only',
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
    const journal = await FrozenBrowserValidator.open({
      directory: this.directory,
      mode: 'acceptance-only',
      expectedIdentity: this.identity,
    });
    try {
      require(assertCurrentAuthority);
      const accepted = await journal.accept(request, assertCurrentAuthority);
      require(assertCurrentAuthority);
      return accepted;
    } finally {
      await journal.close();
    }
  }
  /** Holds the journal for consumption until the returned handle closes. */
  consumer(
    options: Readonly<{ workspace: WorkspaceStore; docker?: DockerClient }>,
  ): Promise<WorkerConsumer> {
    return FrozenBrowserValidator.open({
      directory: this.directory,
      workspace: options.workspace,
      ...client(options.docker),
      mode: 'consumption-only',
      expectedIdentity: this.identity,
    });
  }
  /** Reads exactly one consumed run without recovery, worker effects or report admission. */
  consumedReport(consumedRun: FrozenBrowserConsumedRunKey): Promise<FrozenBrowserConsumedReport> {
    return FrozenBrowserValidator.readConsumedReport({
      directory: this.directory,
      expectedIdentity: this.identity,
      consumedRun,
    });
  }
  /** Selects one action's detached history without recovery or report admission. */
  selection(
    action: Readonly<{ caseId: string; actionId: string; epoch: number }>,
  ): Promise<HistoricalWorkerSelection | null> {
    return FrozenBrowserValidator.readHistoricalSelection({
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
    return FrozenBrowserValidator.reconcileConsumed({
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
  static async open(
    options: Readonly<{ directory: string; workspace: WorkspaceStore; docker?: DockerClient }>,
  ): Promise<DirectValidator> {
    return new DirectValidator(
      await FrozenBrowserValidator.open({
        directory: options.directory,
        workspace: options.workspace,
        ...client(options.docker),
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
