import type { Action, Check, CheckExecution, RealCheckpointCheck } from '../domain.ts';
import type {
  FrozenBrowserAcceptance,
  FrozenBrowserAdmission,
  FrozenBrowserConsumedReport,
  FrozenBrowserConsumption,
  FrozenBrowserRequest,
  HistoricalWorkerSelection,
  RecoveryInventory,
} from '../containment/browser/index.ts';

type RecoveryRecord = RecoveryInventory['runs'][number];
type FrozenBrowserConsumedRunKey = FrozenBrowserConsumedReport['consumedRun'];
import type {
  BaselineFile,
  BrokerEdit,
  FrozenRevision,
  GitRevision,
  RepositoryId,
  SavedReceipt,
  VirtualPath,
  WorkspaceCheckpoint,
} from '../workspace.ts';

export type OfflineWorkspaceOptions = Readonly<{
  repositoryId: RepositoryId;
  regressionDirectory: VirtualPath;
  baseline: readonly BaselineFile[];
  workerScenarioId?: FrozenBrowserRequest['scenarioId'];
}>;
export type OfflineActionWorkspace = Readonly<{
  workerAcceptance?: Readonly<{ accept(): Promise<FrozenBrowserAcceptance> }>;
  workerConsumption?: Readonly<{ consume(): Promise<FrozenBrowserConsumption> }>;
  selection: FrozenRevision;
  readSelected(): Promise<readonly BaselineFile[]>;
  edit(expectedRevision: GitRevision, input: Omit<BrokerEdit, 'requestId'>): Promise<SavedReceipt>;
}>;
export type OfflineWorkerJournalOptions = Readonly<{
  directory: string;
  ownerId: string;
  configurationDigest: string;
}>;
export type WorkerJournalBinding = OfflineWorkerJournalOptions & Readonly<{ version: 1 }>;
export type WorkerIntent = Readonly<{ request: FrozenBrowserRequest; requestDigest: string }>;
export type WorkerAssociationObservation =
  | Readonly<{ state: 'unrecorded' }>
  | Readonly<{ state: 'absent'; intent: WorkerIntent }>
  | Readonly<{ state: 'conflict'; intent: WorkerIntent; runs: readonly RecoveryRecord[] }>
  | Readonly<{ state: 'matched'; intent: WorkerIntent; run: RecoveryRecord }>;
export type Historical<T> = Readonly<{ provenance: 'worker-journal'; value: T }>;
export type WorkerExecutionFacts = Readonly<{
  consumedRun: FrozenBrowserConsumedRunKey;
  admittedAt: number;
  deadline: number;
}>;
export type WorkerExecutionFactsObservation =
  | Readonly<{
      state: 'unavailable';
      reason: 'no-worker-intent' | 'not-retained-by-controller';
    }>
  | Readonly<{
      state: 'retained';
      provenance: 'controller-live-consumption';
      intent: WorkerIntent;
      binding: WorkerJournalBinding;
      facts: WorkerExecutionFacts;
    }>;
export type IndependentExecutionPins = WorkerExecutionFactsObservation;
export type WorkerConsumedHistoryObservation =
  | Readonly<{ state: 'unrecorded' }>
  | Readonly<{ state: 'absent'; intent: WorkerIntent }>
  | Readonly<{
      state: 'conflict';
      intent: WorkerIntent;
      reason: 'request-mismatch' | 'legacy-execution';
      observed: Historical<HistoricalWorkerSelection>;
    }>
  | Readonly<{
      state: 'accepted-unconsumed';
      intent: WorkerIntent;
      acceptance: Historical<FrozenBrowserAcceptance>;
      independentExecutionPins: IndependentExecutionPins;
    }>
  | Readonly<{
      state: 'consumed';
      intent: WorkerIntent;
      acceptance: Historical<FrozenBrowserAcceptance>;
      history: Historical<FrozenBrowserConsumedReport>;
      independentExecutionPins: IndependentExecutionPins;
    }>;
export type ConsumedObservation = Extract<WorkerConsumedHistoryObservation, { state: 'consumed' }>;
export type SettledHistory = Extract<FrozenBrowserConsumedReport, { state: 'settled' }>;
export type UnsettledHistory = Exclude<FrozenBrowserConsumedReport, { state: 'settled' }>;
export type RetainedPins = Extract<IndependentExecutionPins, { state: 'retained' }>;
export type UnavailablePins = Extract<IndependentExecutionPins, { state: 'unavailable' }>;
export type ConsumedWith<
  H extends FrozenBrowserConsumedReport,
  P extends IndependentExecutionPins,
> = Omit<ConsumedObservation, 'history' | 'independentExecutionPins'> &
  Readonly<{ history: Historical<H>; independentExecutionPins: P }>;
export type WorkerConsumedAdmissionObservation =
  | Exclude<WorkerConsumedHistoryObservation, { state: 'consumed' }>
  | (ConsumedWith<UnsettledHistory, IndependentExecutionPins> &
      Readonly<{ conversion: Readonly<{ state: 'not-settled' }> }>)
  | (ConsumedWith<SettledHistory, UnavailablePins> &
      Readonly<{ conversion: Readonly<{ state: 'independent-pins-unavailable' }> }>)
  | (ConsumedWith<SettledHistory, RetainedPins> &
      Readonly<{
        conversion: Readonly<{ state: 'converted'; admission: FrozenBrowserAdmission }>;
      }>);
export type WorkspaceBinding = Readonly<{
  caseId: string;
  repositoryId: RepositoryId;
  sourceDigest: string;
}> &
  (
    | Readonly<{ state: 'planned' }>
    | Readonly<{ state: 'provisioning' }>
    | Readonly<{ state: 'ready'; baseRevision: GitRevision }>
    | Readonly<{ state: 'uncertain'; reason: string }>
  );
export type ActionSourceAuthority = Readonly<{
  action: Readonly<Action>;
  kind: Check['kind'];
  workerIntent?: WorkerIntent;
}> &
  (
    | Readonly<{ state: 'selecting'; expected: WorkspaceCheckpoint }>
    | Readonly<{ state: 'selected'; frozen: FrozenRevision }>
    | Readonly<{ state: 'settled'; frozen: FrozenRevision }>
    | Readonly<{ state: 'interrupted'; reason: string; frozen: FrozenRevision | null }>
  );
export type ActionSource = ActionSourceAuthority &
  Readonly<{
    workerExecutionFacts?: WorkerExecutionFacts;
  }>;
export type WorkerExecutionCapture = Readonly<{
  source: Extract<ActionSourceAuthority, { state: 'selected' }> &
    Readonly<{ workerIntent: WorkerIntent }>;
  binding: WorkerJournalBinding;
}>;
export type DispatchedCheckExecution =
  | CheckExecution
  | Readonly<
      { type: 'workspace-checkpoint' } & Pick<
        RealCheckpointCheck,
        'candidate' | 'configuration' | 'provenance'
      >
    >
  | Readonly<{ type: 'consumed-browser'; history: FrozenBrowserConsumedReport }>;
