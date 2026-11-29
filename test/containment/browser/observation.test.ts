import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { checksum } from '../../../src/artifacts.ts';
import { digest } from '../../../src/domain.ts';
import { frozenBrowserRequest } from '../../../src/containment/browser/index.ts';
import { classify, protocol } from '../../../src/containment/browser/observation.ts';
import type { WorkerAssets } from '../../../src/containment/browser/observation.ts';
import { workerWire } from '../support/docker-transcript.ts';
import type { TranscriptState } from '../support/docker-transcript.ts';

// The observation protocol is pure: the transcript's worker frames go in, verdicts come out.
const assets: WorkerAssets = {
  driver: Buffer.from('driver'),
  watchdog: Buffer.from('watchdog'),
  scenario: Buffer.from('scenario'),
};
const page = Buffer.from('<button id="run">Run</button>');
const manifest = [{ path: 'src/index.html', size: page.length, sha256: checksum(page) }];
const caseId = randomUUID();

function run(role: 'baseline' | 'candidate', state: Partial<TranscriptState> = {}) {
  const request = frozenBrowserRequest({
    frozen: { caseId, revision: 'a'.repeat(40), manifestDigest: 'b'.repeat(64) },
    action: { caseId, actionId: randomUUID(), epoch: 1 },
    scenarioId: 'synthetic-click-v1',
    role,
    allowanceMs: 60000,
  });
  const binding = { nonce: 'f'.repeat(64), requestDigest: digest(request), request };
  const wire = workerWire(
    {
      calls: [],
      literal: 'A',
      assets: {
        'driver.mjs': checksum(assets.driver),
        'watchdog.mjs': checksum(assets.watchdog),
        'scenario.json': checksum(assets.scenario),
      },
      manifest,
      ...state,
    },
    {
      EITRI_NONCE: binding.nonce,
      EITRI_REQUEST: binding.requestDigest,
      EITRI_SCENARIO: request.scenarioId,
    },
  );
  return { request, binding, bytes: Buffer.from(wire) };
}
const outcome = (role: 'baseline' | 'candidate', state: Partial<TranscriptState> = {}) => {
  const r = run(role, state);
  return classify(r.request, protocol(r.bytes, r.binding, manifest, assets).observed).kind;
};

test('admitted observations classify the synthetic scenario outcomes', () => {
  for (const [role, state, expected] of [
    ['baseline', {}, 'baseline-reproduced'],
    ['baseline', { literal: 'B' }, 'baseline-not-reproduced'],
    ['candidate', { literal: 'B' }, 'candidate-passed'],
    ['candidate', {}, 'candidate-failed'],
    ['baseline', { literal: 'C' }, 'unrelated-failure'],
    ['baseline', { mode: 'startup-error' }, 'unrelated-failure'],
    ['candidate', { literal: 'B', mode: 'console-error' }, 'unrelated-failure'],
    ['candidate', { literal: 'B', mode: 'page-error' }, 'unrelated-failure'],
    // A console line that looks like an end frame is page text, not protocol.
    ['baseline', { mode: 'console-forgery' }, 'baseline-reproduced'],
  ] as const)
    assert.equal(outcome(role, state), expected, `${role} ${JSON.stringify(state)}`);
});

test('admitted wire returns the exact PNG identity and the observations', () => {
  const r = run('baseline');
  const parsed = protocol(r.bytes, r.binding, manifest, assets);
  assert.equal(parsed.observed.literal, 'A');
  assert.deepEqual(parsed.observed.manifest, manifest);
  assert.equal(parsed.png.mime, 'image/png');
  assert.equal(parsed.png.sha256, checksum(Buffer.from(parsed.png.base64, 'base64')));
});

test('malformed wire and containment observations fail closed with their codes', () => {
  for (const [state, code] of [
    [{ mode: 'nonce' }, 'invalid-wire-binding'],
    [{ mode: 'trailing' }, 'invalid-wire-framing'],
    [{ mode: 'duplicate' }, 'invalid-wire-framing'],
    [{ mode: 'overflow' }, 'wire-overflow'],
    [{ mode: 'bad-png' }, 'invalid-artifact-png'],
    [{ mode: 'bad-mime' }, 'invalid-png-mime'],
    [{ censusOverflow: true }, 'invalid-frozen-browser-array'],
    [{ duplicateProcess: true }, 'duplicate-process-witness'],
    [{ mode: 'unknown-namespace' }, 'process-security'],
    [{ omitPids: ['33'] }, 'process-parent'],
    [{ processOverrides: { '158': { capEff: '0000000000200000' } } }, 'renderer-security'],
    [{ labelsOverride: [] }, 'missing-browser-witnesses'],
    [{ manifest: [] }, 'worker-provenance'],
  ] as [Partial<TranscriptState>, string][]) {
    const r = run('baseline', state);
    assert.throws(
      () => protocol(r.bytes, r.binding, manifest, assets),
      { code },
      JSON.stringify(state),
    );
  }
});

test('the wire binds the request digest and the reported asset digests', () => {
  const r = run('baseline');
  assert.throws(
    () => protocol(r.bytes, { ...r.binding, requestDigest: '0'.repeat(64) }, manifest, assets),
    { code: 'invalid-wire-binding' },
  );
  assert.throws(
    () => protocol(r.bytes, r.binding, manifest, { ...assets, driver: Buffer.from('changed') }),
    { code: 'worker-provenance' },
  );
});
