import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, realpath, writeFile, lstat, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { captureFixtureApplicationInput } from '../../src/fixture-profile-name.ts';
import {
  runNativeLiveRepairProbe,
  nativeLiveRepairResult,
  nativeRepairProgress,
  runNativeLiveTestingProbe,
  nativeLiveTestingResult,
  runNativeLiveTestingGateProbe,
  nativeLiveTestingGateResult,
  nativeTestingGateProgress,
} from '../../prototypes/pi-native-repair.mjs';
import {
  nativeTestingEvidence,
  validateNativeTestingAssessment,
} from '../../prototypes/pi-native-testing.mjs';
import { streamNativeLiveProbe } from '../../prototypes/pi-native-stream.mjs';
import { syntheticProfile } from '../helpers/pi-profile.mjs';

if (process.env.EITRI_FROZEN_DOCKER_ACCEPTANCE !== '1')
  throw new Error('Requires explicit EITRI_FROZEN_DOCKER_ACCEPTANCE=1. No skips or substitutes.');

for (const mode of [
  'success',
  'bad-edit-call',
  'bad-ack',
  'testing',
  'testing-stale',
  'testing-tool',
  'testing-gate',
])
  test(`native reviewed repair / real Docker: ${mode}`, { timeout: 245000 }, async (t) => {
    const directory = await realpath(await mkdtemp(join(tmpdir(), 'eitri-native-repair-test-')));
    t.diagnostic(`Private test store: ${directory}`);
    const fixtureDirectory = fileURLToPath(new URL('../../../eitri-test-web-app', import.meta.url));
    const before = await captureFixtureApplicationInput(fixtureDirectory);
    const p = await syntheticProfile(t);
    const payload = Buffer.from(
      JSON.stringify({
        'https://api.openai.com/auth': { chatgpt_account_id: 'synthetic-account' },
      }),
    ).toString('base64url');
    await writeFile(
      p.authPath,
      JSON.stringify({
        'openai-codex': {
          type: 'oauth',
          access: `synthetic.${payload}.signature`,
          refresh: 'private-refresh',
          expires: Date.now() + 3600000,
          accountId: 'synthetic-account',
        },
      }),
    );
    const gate = mode === 'testing-gate';
    const testing = !gate && mode.startsWith('testing');
    const success = mode === 'success' || mode === 'testing' || gate;
    const requests = [],
      progress = [],
      helpers = [],
      diagnostics = [];
    const pending = (
      gate
        ? runNativeLiveTestingGateProbe
        : testing
          ? runNativeLiveTestingProbe
          : runNativeLiveRepairProbe
    )({
      directory,
      fixtureDirectory,
      onProgress: (v) => progress.push(v),
      onSpawn: (v) => helpers.push(v),
      onDiagnostic: (v) => diagnostics.push(v),
      stream: (request, options) => {
        requests.push(request);
        return streamNativeLiveProbe(request, {
          ...options,
          profileHome: p.home,
          preload: new URL(
            `../fixtures/pi-repair-preload.mjs?scenario=${mode === 'bad-edit-call' && requests.length === 5 ? 'bad-arguments' : mode === 'bad-ack' && requests.length === 7 ? 'bad-ack' : mode === 'testing-stale' && requests.length === 7 ? 'assessment-stale' : mode === 'testing-tool' && requests.length === 7 ? 'assessment-tool' : 'success'}`,
            import.meta.url,
          ),
        });
      },
    });
    void pending.catch(() =>
      t.diagnostic(
        JSON.stringify({
          requests: requests.length,
          progress,
          diagnostics,
          helpers: helpers.length,
        }),
      ),
    );
    if (success) {
      assert.deepEqual(
        await pending,
        gate
          ? nativeLiveTestingGateResult
          : testing
            ? nativeLiveTestingResult
            : nativeLiveRepairResult,
      );
      assert.deepEqual(progress, gate ? nativeTestingGateProgress : nativeRepairProgress);
      assert.deepEqual(diagnostics, []);
      assert.equal(requests.length, gate ? 8 : 7);
    } else {
      await assert.rejects(pending);
      assert.deepEqual(diagnostics, ['result-validation']);
      assert.equal(requests.length, mode === 'bad-edit-call' ? 5 : 7);
    }
    for (const h of helpers) {
      assert.throws(() => process.kill(h.pid, 0), { code: 'ESRCH' });
      await assert.rejects(lstat(h.home), { code: 'ENOENT' });
    }
    const db = new DatabaseSync(join(directory, 'native/catalogue.sqlite'), { readOnly: true });
    let c;
    try {
      c = JSON.parse(db.prepare('SELECT value FROM cases').get().value);
    } finally {
      db.close();
    }
    assert.equal(c.phase, gate ? 'publication' : 'implementation');
    assert.equal(c.status, 'needs-attention');
    if (gate) assert.equal(c.reason, 'publication-not-enabled');
    assert.equal(c.attempt, 1);
    assert.equal(c.repairs, 0);
    assert.equal(c.candidate === null, mode === 'bad-edit-call');
    assert.equal(c.usedMs + c.remainingMs, 240000);
    const last = requests.at(-1).context.messages.filter((m) => m.role === 'toolResult');
    assert.equal(last.length, gate ? 7 : mode === 'bad-edit-call' ? 4 : 6);
    const check = JSON.parse(last[2].content[0].text);
    assert.equal(check.provenance.outcome, 'baseline-reproduced');
    if (mode !== 'bad-edit-call') {
      const checkpoint = JSON.parse(last[4].content[0].text);
      const candidate = JSON.parse(last[5].content[0].text);
      assert.equal(checkpoint.simulated, false);
      assert.equal(checkpoint.provenance.kind, 'workspace-checkpoint-v1');
      assert.equal(checkpoint.provenance.parentRevision, check.candidate);
      assert.equal(
        checkpoint.provenance.sourceSha256,
        '53b49f629b4d6eededda418a888a5f3004815adbf7bd003ed8e5729f0f76c791',
      );
      assert.equal(candidate.simulated, false);
      assert.equal(candidate.provenance.outcome, 'candidate-passed');
      assert.equal(candidate.candidate, c.candidate);
      assert.notEqual(check.candidate, candidate.candidate);
    }
    if (gate) {
      const id = requests[0].caseId;
      const native = new DatabaseSync(join(directory, 'native/cases', id, 'session.sqlite'), {
        readOnly: true,
      });
      try {
        const entries = native
          .prepare('SELECT record FROM entries ORDER BY commit_seq, id')
          .all()
          .map((row) => JSON.parse(row.record));
        const assessments = entries
          .filter((e) => e.kind === 'eitri.assessment')
          .map((e) => e.data.payload);
        assert.deepEqual(
          assessments.map((a) => a.phase),
          ['triage', 'investigation', 'implementation', 'testing'],
        );
        for (const assessment of assessments.slice(-2)) {
          assert.equal(assessment.candidate, c.candidate);
          assert.deepEqual(
            assessment.evidenceIds,
            [last[2], last[4], last[5]].map((r) => JSON.parse(r.content[0].text).id),
          );
        }
      } finally {
        native.close();
      }
    }
    if (testing) {
      const id = requests[0].caseId;
      const native = new DatabaseSync(join(directory, 'native/cases', id, 'session.sqlite'), {
        readOnly: true,
      });
      let assistants;
      try {
        assistants = native
          .prepare('SELECT record FROM entries ORDER BY commit_seq, id')
          .all()
          .flatMap((row) => JSON.parse(row.record).model ?? [])
          .filter((m) => m.role === 'assistant' && m.stopReason === 'stop');
      } finally {
        native.close();
      }
      assert.equal(assistants.length, success ? 1 : 0);
      if (success) {
        const text = assistants[0].content
          .filter((b) => b.type === 'text')
          .map((b) => b.text)
          .join('');
        const value = validateNativeTestingAssessment(
          text,
          nativeTestingEvidence(requests.at(-1).context, id),
        );
        assert.match(value.summary, /candidate passed Ω/);
        assert.equal(value.candidateRevision, c.candidate);
        assert.equal(value.publicationReady, false);
        assert.equal(value.checkpointSimulated, false);
        assert.equal((await lstat(join(directory, 'native'))).mode & 0o777, 0o700);
      }
    }
    assert.equal(
      (await captureFixtureApplicationInput(fixtureDirectory)).captureDigest,
      before.captureDigest,
    );
    await rm(directory, { recursive: true });
  });
