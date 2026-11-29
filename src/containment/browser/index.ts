// The contained browser validator (ADR-0009). This is the only file importable from outside
// src/containment/browser/.
export { dockerCli } from './docker-cli.ts';
export type { DockerClient, DockerRequest, DockerResult } from './docker-cli.ts';
export { DirectValidator, WorkerJournal, createWorkerJournal } from './worker-journal.ts';
export type { WorkerConsumer } from './worker-journal.ts';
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
