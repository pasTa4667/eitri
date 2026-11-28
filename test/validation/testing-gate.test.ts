import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import type { Check, RealBrowserCheck, RealCheckpointCheck } from '../../src/domain.ts';
import { protectedTestingSuite } from '../../src/validation/testing-gate.ts';

// Inputs represent already authenticated native receipts; report/PNG admission is tested
// separately and in the real-Docker composition, not bypassed by this predicate.
function fixture() {
  const caseId = randomUUID();
  const browser = (kind: 'baseline' | 'browser', candidate: string): RealBrowserCheck => ({
    id: randomUUID(),
    caseId,
    actionId: randomUUID(),
    kind,
    candidate,
    configuration: 'c'.repeat(64),
    passed: true,
    simulated: false,
    artifacts: [randomUUID()],
    provenance: {
      kind: 'frozen-browser-consumed-v1',
      epoch: 1,
      ownerId: randomUUID(),
      acceptanceId: randomUUID(),
      runId: randomUUID(),
      requestDigest: 'd'.repeat(64),
      admittedAt: 1,
      deadline: 3,
      finishedAt: 2,
      outcome: kind === 'baseline' ? 'baseline-reproduced' : 'candidate-passed',
    },
  });
  const base = browser('baseline', 'a'.repeat(40));
  const candidate = browser('browser', 'b'.repeat(40));
  const checkpoint: RealCheckpointCheck = {
    id: randomUUID(),
    caseId,
    actionId: randomUUID(),
    kind: 'checkpoint',
    candidate: candidate.candidate,
    configuration: base.configuration,
    passed: true,
    simulated: false,
    artifacts: [],
    provenance: {
      kind: 'workspace-checkpoint-v1',
      parentRevision: base.candidate,
      tree: 'e'.repeat(40),
      manifestDigest: 'f'.repeat(64),
      sequence: 1,
      requestId: randomUUID(),
      path: 'src/lib/errors.js',
      sourceSha256: '1'.repeat(64),
    },
  };
  const evidence: Check[] = [base, checkpoint, candidate];
  const executions = new Map(
    [base, candidate].map((c) => [
      c.id,
      {
        scenarioId: 'fixture-profile-v1',
        manifestDigest: c === candidate ? checkpoint.provenance.manifestDigest : '2'.repeat(64),
      },
    ]),
  );
  return { evidence, executions, base, checkpoint, candidate };
}

test('protected combined recipe covers testing without fabricated per-kind receipts', () => {
  const f = fixture();
  assert.equal(protectedTestingSuite(f.evidence, f.executions), true);
  assert.equal(f.evidence.length, 3);
});
for (const fault of [
  'missing',
  'duplicate',
  'simulated',
  'mixed-case',
  'configuration',
  'parent',
  'candidate',
  'manifest',
  'unrelated',
  'missing-execution',
  'failed',
  'wrong-outcome',
  'no-png',
])
  test(`protected testing suite rejects ${fault}`, () => {
    const f = fixture();
    switch (fault) {
      case 'missing':
        f.evidence.pop();
        break;
      case 'duplicate':
        f.evidence.push(f.candidate);
        break;
      case 'simulated':
        f.evidence[1] = { ...f.checkpoint, simulated: true };
        break;
      case 'mixed-case':
        f.base.caseId = randomUUID();
        break;
      case 'configuration':
        f.base.configuration = '9'.repeat(64);
        break;
      case 'parent':
        f.checkpoint.provenance = { ...f.checkpoint.provenance, parentRevision: '9'.repeat(40) };
        break;
      case 'candidate':
        f.candidate.candidate = '9'.repeat(40);
        break;
      case 'manifest':
        f.executions.get(f.candidate.id)!.manifestDigest = '9'.repeat(64);
        break;
      case 'unrelated':
        f.executions.get(f.candidate.id)!.scenarioId = 'synthetic-click-v1';
        break;
      case 'missing-execution':
        f.executions.delete(f.base.id);
        break;
      case 'failed':
        f.candidate.passed = false;
        break;
      case 'wrong-outcome':
        f.base.provenance = { ...f.base.provenance, outcome: 'baseline-not-reproduced' };
        break;
      case 'no-png':
        f.candidate.artifacts = [];
        break;
    }
    assert.equal(protectedTestingSuite(f.evidence, f.executions), false);
  });
