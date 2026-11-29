import { isDeepStrictEqual } from 'node:util';
import { digest, fail, uuid } from '../domain.ts';
import {
  admitFrozenBrowserConsumedReport,
  frozenBrowserRequest,
} from '../containment/browser/index.ts';
import type {
  FrozenBrowserAdmissionObservation,
  FrozenBrowserConsumedExpectation,
} from '../containment/browser/index.ts';
import { sha256 } from '../workspace.ts';
import { hasFields } from './action-source.ts';
import type {
  ActionSource,
  ActionSourceAuthority,
  RetainedPins,
  WorkerConsumedAdmissionObservation,
  WorkerConsumedHistoryObservation,
  WorkerExecutionCapture,
  WorkerExecutionFacts,
  WorkerIntent,
  WorkerJournalBinding,
} from './types.ts';

export function consumedAdmissionObservation(
  observed: WorkerConsumedHistoryObservation,
): WorkerConsumedAdmissionObservation {
  if (observed.state !== 'consumed') return observed;
  const { history, independentExecutionPins } = observed;
  if (history.value.state !== 'settled')
    return {
      ...observed,
      history: { ...history, value: history.value },
      conversion: { state: 'not-settled' },
    };
  const settledHistory = { ...history, value: history.value };
  if (independentExecutionPins.state === 'unavailable')
    return {
      ...observed,
      history: settledHistory,
      independentExecutionPins,
      conversion: { state: 'independent-pins-unavailable' },
    };
  return {
    ...observed,
    history: settledHistory,
    independentExecutionPins,
    conversion: {
      state: 'converted',
      admission: admitFrozenBrowserConsumedReport(
        consumedExpectation(independentExecutionPins),
        history.value,
      ),
    },
  };
}
function consumedExpectation(pins: RetainedPins): FrozenBrowserConsumedExpectation {
  const request = pins.intent.request;
  const expected = {
    configurationDigest: sha256(pins.binding.configurationDigest),
    consumedRun: pins.facts.consumedRun,
    admittedAt: pins.facts.admittedAt,
    deadline: pins.facts.deadline,
  };
  return request.role === 'baseline'
    ? { ...expected, kind: 'baseline', request: { ...request, role: request.role } }
    : { ...expected, kind: 'browser', request: { ...request, role: request.role } };
}

export function sourceAuthorityValue(source: ActionSource): ActionSourceAuthority {
  const { workerExecutionFacts: _facts, ...authority } = source;
  return authority;
}
export function captureWorkerExecutionAnchor(
  source: ActionSource,
  binding: WorkerJournalBinding,
): WorkerExecutionCapture {
  const authority = sourceAuthorityValue(source);
  if (
    authority.state !== 'selected' ||
    !authority.workerIntent ||
    (authority.kind !== 'baseline' && authority.kind !== 'browser')
  )
    return fail('invalid-worker-execution-facts');
  return structuredClone({
    source: { ...authority, workerIntent: authority.workerIntent },
    binding,
  });
}
export function validateLiveWorkerExecutionFacts(
  capture: WorkerExecutionCapture,
  observation: FrozenBrowserAdmissionObservation,
): WorkerExecutionFacts {
  try {
    if (
      !observation ||
      !hasFields(observation, ['acceptance', 'consumedRun', 'admittedAt', 'deadline'])
    )
      return fail('invalid-worker-execution-facts');
    const accepted = observation.acceptance;
    const { request, requestDigest } = capture.source.workerIntent;
    const { binding } = capture;
    if (
      !accepted ||
      !hasFields(accepted, [
        'acceptanceId',
        'request',
        'requestDigest',
        'configurationDigest',
        'ownerId',
        'acceptedAt',
        'deadline',
      ]) ||
      !workerIdentifier(accepted.acceptanceId) ||
      !workerIdentifier(accepted.ownerId) ||
      !isDeepStrictEqual(frozenBrowserRequest(accepted.request), request) ||
      digest(accepted.request) !== requestDigest ||
      digest(request) !== requestDigest ||
      accepted.requestDigest !== requestDigest ||
      accepted.configurationDigest !== binding.configurationDigest ||
      accepted.ownerId !== binding.ownerId ||
      ![accepted.acceptedAt, accepted.deadline].every((n) => Number.isSafeInteger(n) && n >= 0) ||
      accepted.deadline - accepted.acceptedAt !== request.allowanceMs ||
      observation.consumedRun?.acceptanceId !== accepted.acceptanceId
    )
      return fail('invalid-worker-execution-facts');
    return validateRetainedWorkerExecutionFacts(
      {
        consumedRun: observation.consumedRun,
        admittedAt: observation.admittedAt,
        deadline: observation.deadline,
      },
      capture.source.workerIntent,
    );
  } catch {
    return fail('invalid-worker-execution-facts');
  }
}
export function validateRetainedWorkerExecutionFacts(
  value: unknown,
  intent: WorkerIntent,
): WorkerExecutionFacts {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    !hasFields(value, ['consumedRun', 'admittedAt', 'deadline'])
  )
    return fail('invalid-worker-execution-facts');
  const facts = value as WorkerExecutionFacts;
  const key = facts.consumedRun;
  if (
    !key ||
    typeof key !== 'object' ||
    Array.isArray(key) ||
    !hasFields(key, ['acceptanceId', 'runId', 'requestDigest']) ||
    !workerIdentifier(key.acceptanceId) ||
    !workerIdentifier(key.runId) ||
    key.requestDigest !== intent.requestDigest ||
    !/^[0-9a-f]{64}$/.test(key.requestDigest) ||
    ![facts.admittedAt, facts.deadline].every((n) => Number.isSafeInteger(n) && n >= 0) ||
    facts.deadline <= facts.admittedAt ||
    facts.deadline - facts.admittedAt > intent.request.allowanceMs
  )
    return fail('invalid-worker-execution-facts');
  return structuredClone(facts);
}
function workerIdentifier(value: unknown): value is string {
  return typeof value === 'string' && uuid(value) && value === value.toLowerCase();
}
