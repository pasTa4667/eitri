// The Validation module (ADR-0007). This is the only file importable from outside src/validation/.
// During the Phase A extraction it also re-exports internals that Controller and NativeCase still use.
export type * from './types.ts';
export type * from './browser-check.ts';
export {
  consumedExpectation,
  executionLimits,
  executionSize,
  projectRealCheck,
  realCheckFields,
} from './browser-check.ts';
export { checkpointEvidence, validateCheckpointCheck } from './checkpoint.ts';
export { protectedTestingSuite } from './testing-gate.ts';
export { WorkerExecutionScope } from './worker-execution-scope.ts';
export {
  captureWorkerExecutionAnchor,
  consumedAdmissionObservation,
  sourceAuthorityValue,
  validateLiveWorkerExecutionFacts,
} from './worker-facts.ts';
export { hasFields, sameAction, validateSourceAction } from './action-source.ts';
export { parseCheckExecution } from './check-execution.ts';
export { Validation, normalizeValidationOptions } from './validation.ts';
export type { ValidationOptions, ValidationPorts } from './validation.ts';
