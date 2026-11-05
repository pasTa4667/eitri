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
} from '../../prototypes/pi-native-repair.mjs';
import { streamNativeLiveProbe } from '../../prototypes/pi-native-stream.mjs';
import { syntheticProfile } from '../helpers/pi-profile.mjs';

if (process.env.EITRI_FROZEN_DOCKER_ACCEPTANCE !== '1')
  throw new Error('Requires explicit EITRI_FROZEN_DOCKER_ACCEPTANCE=1. No skips or substitutes.');

for (const mode of ['success', 'bad-edit-call', 'bad-ack'])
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
    const requests = [],
      progress = [],
      helpers = [],
      diagnostics = [];
    const pending = runNativeLiveRepairProbe({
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
            `../fixtures/pi-repair-preload.mjs?scenario=${mode === 'bad-edit-call' && requests.length === 5 ? 'bad-arguments' : mode === 'bad-ack' && requests.length === 7 ? 'bad-ack' : 'success'}`,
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
    if (mode === 'success') {
      assert.deepEqual(await pending, nativeLiveRepairResult);
      assert.deepEqual(progress, nativeRepairProgress);
      assert.deepEqual(diagnostics, []);
      assert.equal(requests.length, 7);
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
    assert.equal(c.phase, 'implementation');
    assert.equal(c.status, 'needs-attention');
    assert.equal(c.attempt, 1);
    assert.equal(c.repairs, 0);
    assert.equal(c.candidate === null, mode === 'bad-edit-call');
    assert.equal(c.usedMs + c.remainingMs, 240000);
    const last = requests.at(-1).context.messages.filter((m) => m.role === 'toolResult');
    assert.equal(last.length, mode === 'bad-edit-call' ? 4 : 6);
    const check = JSON.parse(last[2].content[0].text);
    assert.equal(check.provenance.outcome, 'baseline-reproduced');
    if (mode !== 'bad-edit-call') {
      const checkpoint = JSON.parse(last[4].content[0].text);
      const candidate = JSON.parse(last[5].content[0].text);
      assert.equal(checkpoint.simulated, true);
      assert.equal(candidate.simulated, false);
      assert.equal(candidate.provenance.outcome, 'candidate-passed');
      assert.equal(candidate.candidate, c.candidate);
      assert.notEqual(check.candidate, candidate.candidate);
    }
    assert.equal(
      (await captureFixtureApplicationInput(fixtureDirectory)).captureDigest,
      before.captureDigest,
    );
    await rm(directory, { recursive: true });
  });
