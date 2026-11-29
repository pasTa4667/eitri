// The contained browser validator (ADR-0009). This is the only file importable from outside
// src/containment/browser/.
export { dockerCli } from './docker-cli.ts';
export type { DockerClient, DockerRequest, DockerResult } from './docker-cli.ts';
export { DirectValidator, WorkerJournal, createWorkerJournal } from './worker-journal.ts';
export type { WorkerConsumer, WorkerJournalLocation } from './worker-journal.ts';
export { frozenBrowserRequest } from './journal.ts';
export { admitFrozenBrowserConsumedReport, admitFrozenBrowserReport } from './report.ts';
export type {
  FrozenBrowserAcceptance,
  FrozenBrowserAdmission,
  FrozenBrowserAdmissionObservation,
  FrozenBrowserConsumedExpectation,
  FrozenBrowserConsumedReport,
  FrozenBrowserConsumption,
  FrozenBrowserJournalIdentity,
  FrozenBrowserReport,
  FrozenBrowserRequest,
  HistoricalWorkerSelection,
  RecoveryInventory,
} from './types.ts';

// Transitional (C5a → C5b): the old entry points and types, for tests only, through the one-line
// src/frozen-browser.ts shim. src/ and prototypes/ use the interface above. C5b deletes this block.
export { FrozenBrowserValidator } from './validator.ts';
export type * from './types.ts';
