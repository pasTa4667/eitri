// The validator's public types: requests, acceptances, consumed runs, reports and their admission.
import type { CaseId, FrozenRevision, Sha256 } from '../../workspace.ts';
import type { Manifest } from './observation.ts';
import type { ObjectValue } from './values.ts';

type ActionId = string & { readonly __brand: 'FrozenBrowserActionId' };
type ControlEpoch = number & { readonly __brand: 'FrozenBrowserControlEpoch' };
export type FrozenBrowserRequest = Readonly<{
  frozen: FrozenRevision;
  action: Readonly<{ caseId: CaseId; actionId: ActionId; epoch: ControlEpoch }>;
  scenarioId: 'synthetic-click-v1' | 'profile-name-v1' | 'fixture-profile-v1' | 'fixture-cart-v1';
  role: 'baseline' | 'candidate';
  allowanceMs: number;
}>;
export type FrozenBrowserOutcome =
  | Readonly<{
      kind:
        | 'baseline-reproduced'
        | 'baseline-not-reproduced'
        | 'candidate-passed'
        | 'candidate-failed'
        | 'unrelated-failure';
    }>
  | Readonly<{ kind: 'infrastructure-failed' | 'cancelled' | 'uncertain'; code: string }>;
export type FrozenBrowserCleanup =
  | Readonly<{ kind: 'not-needed' | 'owned-removed'; cache: 'retained' }>
  | Readonly<{ kind: 'incomplete'; cache: 'retained'; code: string }>;
export type JournalResource =
  | Readonly<{ kind: 'none' }>
  | Readonly<{ kind: 'intent' }>
  | Readonly<{ kind: 'acquired'; id: string }>;
type RecoveryRunIdentity = Readonly<{
  runId: string;
  request: FrozenBrowserRequest;
  requestDigest: Sha256;
  configurationDigest: Sha256;
  admittedAt: number;
  deadline: number;
  build: 'not-started' | 'unknown' | 'completed';
  image: JournalResource;
  container: JournalResource;
}>;
export type PendingFrozenBrowserConsumption = RecoveryRunIdentity & Readonly<{ state: 'pending' }>;
export type RecoveryRun = RecoveryRunIdentity &
  (
    | Readonly<{
        state: 'recorded';
        outcome: FrozenBrowserOutcome;
        cleanup: 'unresolved';
      }>
    | Readonly<{
        state: 'settled';
        outcome: FrozenBrowserOutcome;
        cleanup: FrozenBrowserCleanup;
      }>
  );
export type FrozenBrowserAcceptance = Readonly<{
  acceptanceId: string;
  request: FrozenBrowserRequest;
  requestDigest: Sha256;
  configurationDigest: Sha256;
  ownerId: string;
  acceptedAt: number;
  deadline: number;
}>;
export type RecoveryRecord =
  | RecoveryRun
  | (FrozenBrowserAcceptance &
      Readonly<{
        kind: 'offline-acceptance';
        state: 'accepted';
        consumption?: PendingFrozenBrowserConsumption | RecoveryRun;
      }>);
export type FrozenBrowserAcceptanceJournal = FrozenBrowserJournal &
  Readonly<{
    accept(
      request: FrozenBrowserRequest,
      assertCurrentAuthority: () => true,
    ): Promise<FrozenBrowserAcceptance>;
  }>;
export type FrozenBrowserCurrentAllowance = () => number;
export type FrozenBrowserConsumption = Readonly<{
  acceptanceId: string;
  run: RecoveryRun;
}>;
export type FrozenBrowserConsumedRunKey = Readonly<{
  acceptanceId: string;
  runId: string;
  requestDigest: Sha256;
}>;
export type FrozenBrowserAdmissionObservation = Readonly<{
  acceptance: FrozenBrowserAcceptance;
  consumedRun: FrozenBrowserConsumedRunKey;
  admittedAt: number;
  deadline: number;
}>;
export type FrozenBrowserAdmissionObserver = (
  observation: FrozenBrowserAdmissionObservation,
) => undefined;
/** Detached retained history, not current authority or a live cleanup assertion. */
export type FrozenBrowserConsumedReport = Readonly<{
  consumedRun: FrozenBrowserConsumedRunKey;
  admittedAt: number;
  deadline: number;
}> &
  (
    | Readonly<{ state: 'pending' }>
    | Readonly<{ state: 'recorded' }>
    | Readonly<{ state: 'settled'; report: FrozenBrowserReport }>
  );
export type HistoricalWorkerSelection =
  | Readonly<{
      kind: 'legacy-execution';
      request: FrozenBrowserRequest;
      requestDigest: Sha256;
      configurationDigest: Sha256;
      runId: string;
    }>
  | Readonly<{ kind: 'accepted-unconsumed'; acceptance: FrozenBrowserAcceptance }>
  | Readonly<{
      kind: 'consumed';
      acceptance: FrozenBrowserAcceptance;
      history: FrozenBrowserConsumedReport;
    }>;
export type FrozenBrowserCleanupReconciliation = Readonly<{
  acceptanceId: string;
  run: Extract<RecoveryRun, { state: 'settled' }>;
}>;
export type FrozenBrowserConsumptionJournal = FrozenBrowserAcceptanceJournal &
  Readonly<{
    consume(
      acceptance: FrozenBrowserAcceptance,
      sampleCurrentAllowance: FrozenBrowserCurrentAllowance,
      signal: AbortSignal,
      observeAdmission?: FrozenBrowserAdmissionObserver,
    ): Promise<FrozenBrowserConsumption>;
  }>;
export type FrozenBrowserJournalIdentity = Readonly<{
  ownerId: string;
  configurationDigest: Sha256;
}>;
export type RecoveryInventory = Readonly<{
  ownerId: string;
  configurationDigest: Sha256;
  attempts: number;
  contribution: number;
  runs: readonly RecoveryRecord[];
}>;
/** Inspects an existing owned journal. Cleanup is historical, not a live daemon assertion. */
export type FrozenBrowserJournal = Readonly<{
  inventory(): Promise<RecoveryInventory>;
  close(): Promise<void>;
}>;
export type FrozenBrowserProvenance = Readonly<{
  requestDigest: string;
  configurationDigest: string;
  frozen: FrozenRevision;
  transfer: Manifest;
  contextBytes: number;
  contextSha256: string;
  assets: ObjectValue;
  policy: ObjectValue;
  engine: ObjectValue;
  baseBefore: ObjectValue;
  baseAfter: ObjectValue;
  imageId: string;
  containerId: string;
  applied: ObjectValue;
  admittedAt: number;
  deadline: number;
  finishedAt: number;
  exitCode: number;
  oomKilled: false;
  stdoutSha256: string;
  stderrSha256: string;
  buildStdoutSha256: string;
  buildStderrSha256: string;
}>;
export type FrozenBrowserEvidence = Readonly<{
  provenance: FrozenBrowserProvenance;
  observations: ObjectValue;
  png: Readonly<{ mime: 'image/png'; size: number; sha256: string; base64: string }>;
}>;
export type FrozenBrowserReport = Readonly<{
  runId: string;
  request: FrozenBrowserRequest;
  outcome: FrozenBrowserOutcome;
  cleanup: FrozenBrowserCleanup;
  evidence: FrozenBrowserEvidence | null;
}>;
export type FrozenBrowserExpectation =
  | Readonly<{
      configurationDigest: Sha256;
      kind: 'baseline';
      request: FrozenBrowserRequest & Readonly<{ role: 'baseline' }>;
    }>
  | Readonly<{
      configurationDigest: Sha256;
      kind: 'browser';
      request: FrozenBrowserRequest & Readonly<{ role: 'candidate' }>;
    }>;
export type FrozenBrowserConsumedExpectation = FrozenBrowserExpectation &
  Readonly<{
    consumedRun: FrozenBrowserConsumedRunKey;
    admittedAt: number;
    deadline: number;
  }>;
type BehavioralOutcome = Readonly<{
  kind: 'baseline-reproduced' | 'baseline-not-reproduced' | 'candidate-passed' | 'candidate-failed';
}>;
export type FrozenBrowserAdmission =
  | Readonly<{
      type: 'behavioral';
      report: FrozenBrowserReport &
        Readonly<{
          outcome: BehavioralOutcome;
          evidence: FrozenBrowserEvidence;
          cleanup: Readonly<{ kind: 'owned-removed'; cache: 'retained' }>;
        }>;
      passed: boolean;
      outputs: readonly [
        Readonly<{ label: 'Frozen browser screenshot'; mime: 'image/png'; bytes: Uint8Array }>,
      ];
    }>
  | Readonly<{
      type: 'blocked';
      report: FrozenBrowserReport;
      reason:
        | 'cleanup-incomplete'
        | 'infrastructure'
        | 'unrelated-failure'
        | 'cancelled'
        | 'uncertain';
    }>;
