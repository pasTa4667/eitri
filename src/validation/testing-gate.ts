import type { Check } from '../domain.ts';

// Only native-revalidated receipts/executions may enter here. This does not turn a
// public/model-supplied receipt or a screenshot into verified suite coverage.
export function protectedTestingSuite(
  evidence: Check[],
  executions: ReadonlyMap<string, { scenarioId: string; manifestDigest: string }>,
): boolean {
  if (evidence.length !== 3 || evidence.some((e) => e.simulated || !e.passed)) return false;
  const baseline = evidence.find((e) => e.kind === 'baseline');
  const checkpoint = evidence.find((e) => e.kind === 'checkpoint');
  const candidate = evidence.find((e) => e.kind === 'browser');
  if (
    !baseline ||
    baseline.simulated ||
    baseline.kind !== 'baseline' ||
    !checkpoint ||
    checkpoint.simulated ||
    checkpoint.kind !== 'checkpoint' ||
    !candidate ||
    candidate.simulated ||
    candidate.kind !== 'browser'
  )
    return false;
  return (
    new Set(evidence.map((e) => e.id)).size === 3 &&
    new Set(evidence.map((e) => e.actionId)).size === 3 &&
    new Set(evidence.map((e) => e.caseId)).size === 1 &&
    new Set(evidence.map((e) => e.configuration)).size === 1 &&
    baseline.provenance.outcome === 'baseline-reproduced' &&
    candidate.provenance.outcome === 'candidate-passed' &&
    baseline.artifacts.length === 1 &&
    candidate.artifacts.length === 1 &&
    checkpoint.provenance.parentRevision === baseline.candidate &&
    checkpoint.candidate !== baseline.candidate &&
    checkpoint.candidate === candidate.candidate &&
    executions.get(baseline.id)?.scenarioId === 'fixture-profile-v1' &&
    executions.get(candidate.id)?.scenarioId === 'fixture-profile-v1' &&
    executions.get(candidate.id)?.manifestDigest === checkpoint.provenance.manifestDigest
  );
}
