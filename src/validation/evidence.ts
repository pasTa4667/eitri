import { artifactLimits } from '../artifacts.ts';
import { fail, uuid } from '../domain.ts';
import type {
  Action,
  ArtifactOutput,
  Check,
  CheckExecution,
  CheckResult,
  NativeRealCheckResult,
} from '../domain.ts';
import { admitFrozenBrowserConsumedReport } from '../containment/browser/index.ts';
import {
  consumedExpectation,
  executionLimits,
  executionSize,
  projectRealCheck,
  realCheckFields,
} from './browser-check.ts';
import type {
  ConsumedCheckAuthority,
  NativeRealExecutionV1,
  StoredCheck,
  StoredRealCheck,
} from './browser-check.ts';
import { validateCheckpointCheck } from './checkpoint.ts';
import type { DispatchedCheckExecution } from './types.ts';

// Admitted evidence, ready for the caller to persist into its Evidence document. The caller
// runs `guard` (after its own checks) before each persistence step; it throws once the
// authority the evidence was admitted under is no longer current.
export type CheckEvidence = Readonly<{
  type: 'evidence';
  check: StoredCheck;
  outputs: readonly ArtifactOutput[];
  guard(): void;
}>;
export type CheckRun =
  | CheckEvidence
  // The check did not complete; the execution is reported to the model as is.
  | Readonly<{ type: 'stopped'; execution: CheckExecution }>
  // A consumed browser report that is not behavioral evidence.
  | Readonly<{ type: 'unavailable'; reason: string }>;

type Unavailable = Extract<NativeRealCheckResult, { type: 'unavailable' }>;

// A scripted (simulated) receipt. The guard runs before the receipt is read, as it did when
// this conversion lived in NativeCase.
export function simulatedEvidence(
  action: Action,
  checkId: string,
  result: CheckResult,
  guard: () => void,
): CheckEvidence {
  guard();
  if (
    !result ||
    Object.keys(result).some(
      (key) =>
        !['kind', 'candidate', 'configuration', 'passed', 'simulated', 'outputs'].includes(key),
    ) ||
    !uuid(checkId) ||
    !['baseline', 'checkpoint', 'unit', 'regression', 'build', 'browser'].includes(result.kind) ||
    typeof result.candidate !== 'string' ||
    !/^[0-9a-f]{40,64}$/.test(result.candidate) ||
    typeof result.configuration !== 'string' ||
    !/^[0-9a-f]{64}$/.test(result.configuration) ||
    typeof result.passed !== 'boolean' ||
    result.simulated !== true ||
    !Array.isArray(result.outputs) ||
    result.outputs.length > artifactLimits.checkCount
  )
    fail('invalid-check-receipt');
  if (
    result.outputs.reduce((sum, output) => sum + (output?.bytes?.byteLength ?? Infinity), 0) >
    artifactLimits.checkBytes
  )
    fail('artifact-check-limit');
  const check: Check = {
    id: checkId,
    caseId: action.caseId,
    actionId: action.id,
    kind: result.kind,
    candidate: result.candidate,
    configuration: result.configuration,
    passed: result.passed,
    simulated: true,
    artifacts: [],
  };
  return { type: 'evidence', check, outputs: result.outputs, guard };
}

// A workspace checkpoint verified by dispatch against its parent revision.
export function workspaceCheckpointEvidence(
  action: Action,
  checkId: string,
  result: Extract<DispatchedCheckExecution, { type: 'workspace-checkpoint' }>,
  guard: () => void,
): CheckEvidence {
  const check = validateCheckpointCheck({
    id: checkId,
    caseId: action.caseId,
    actionId: action.id,
    kind: 'checkpoint',
    candidate: result.candidate,
    configuration: result.configuration,
    provenance: structuredClone(result.provenance),
    passed: true,
    simulated: false,
    artifacts: [],
  });
  return { type: 'evidence', check, outputs: [], guard };
}

// A consumed frozen-browser report, admitted against an independent expectation built from
// the action's current authority. Non-behavioral reports are unavailable, never evidence.
export function consumedBrowserEvidence(
  checkId: string,
  value: unknown,
  signal: AbortSignal,
  capture: () => ConsumedCheckAuthority,
): CheckEvidence | Unavailable {
  if (!uuid(checkId)) fail('invalid-check-receipt');
  const authority = capture();
  const anchor = structuredClone(authority.anchor);
  const expected = consumedExpectation(anchor);
  const admission = admitFrozenBrowserConsumedReport(expected, value);
  if (admission.type === 'blocked') return { type: 'unavailable', reason: admission.reason };
  const execution: NativeRealExecutionV1 = {
    version: 1,
    anchor,
    history: {
      state: 'settled',
      ...anchor.facts,
      consumedRun: expected.consumedRun,
      report: admission.report,
    },
  };
  if (executionSize(execution) > executionLimits.executionBytes) fail('check-execution-limit');
  const check: StoredRealCheck = {
    id: checkId,
    ...realCheckFields(anchor, admission),
    artifacts: [],
    execution,
  };
  return {
    type: 'evidence',
    check,
    outputs: admission.outputs,
    guard: () => {
      signal.throwIfAborted();
      authority.assertCurrent();
    },
  };
}

// Re-admits one stored check read back from the Evidence document under `key`. A real
// browser check also returns its projected output; the caller matches it against the
// stored artifact bytes.
export function readmitStoredCheck(
  key: string,
  check: StoredCheck,
  caseId: string,
): Readonly<{ check: Check; output?: ArtifactOutput }> {
  if (check.simulated === false && check.kind === 'checkpoint') {
    validateCheckpointCheck(check);
    if (key !== check.id || check.caseId !== caseId) fail('invalid-checkpoint-receipt');
    return { check };
  }
  if (check.simulated === false) {
    const projected = projectRealCheck(check);
    if (key !== check.id || check.caseId !== caseId) fail('invalid-check-receipt');
    return projected;
  }
  if (
    Object.keys(check).some(
      (field) =>
        ![
          'id',
          'caseId',
          'actionId',
          'kind',
          'candidate',
          'configuration',
          'passed',
          'simulated',
          'artifacts',
        ].includes(field),
    ) ||
    key !== check.id ||
    !uuid(key) ||
    check.caseId !== caseId ||
    !uuid(check.actionId) ||
    !['baseline', 'checkpoint', 'unit', 'regression', 'build', 'browser'].includes(check.kind) ||
    typeof check.candidate !== 'string' ||
    !/^[0-9a-f]{40,64}$/.test(check.candidate) ||
    typeof check.configuration !== 'string' ||
    !/^[0-9a-f]{64}$/.test(check.configuration) ||
    typeof check.passed !== 'boolean' ||
    check.simulated !== true ||
    !Array.isArray(check.artifacts) ||
    check.artifacts.length > artifactLimits.checkCount ||
    !check.artifacts.every(uuid) ||
    new Set(check.artifacts).size !== check.artifacts.length
  )
    fail('invalid-check-receipt');
  return { check };
}
