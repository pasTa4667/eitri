import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { mkdtemp, realpath, writeFile, lstat, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { WorkerJournal } from '../src/containment/browser/index.ts';
import { Validation } from '../src/validation/index.ts';
import { runNativeLiveTestingProbe } from '../prototypes/pi-native-repair.mjs';
import { streamNativeLiveProbe } from '../prototypes/pi-native-stream.mjs';
import { validateNativeDiagnostic } from '../prototypes/pi-native-diagnostics.mjs';
import { syntheticProfile } from './helpers/pi-profile.mjs';

const stages = [
  'repair-prepare',
  'repair-open',
  'repair-model-admission',
  'repair-model-stream',
  'repair-native-settlement',
  'repair-read',
  'repair-baseline-check',
  'repair-checkpoint',
  'repair-candidate-check',
  'repair-pause-verification',
  'repair-evidence-verification',
  'repair-reopen-verification',
  'repair-continue',
  'repair-final-verification',
  'repair-close',
];

test('repair diagnostics accept only finite stages, never private details or arbitrary kinds', () => {
  for (const failureStage of stages)
    assert.equal(validateNativeDiagnostic({ failureStage }), failureStage);
  for (const failureStage of ['repair-private-command', 'repair-baseline-check: secret'])
    assert.throws(() => validateNativeDiagnostic({ failureStage }));
  assert.throws(() =>
    validateNativeDiagnostic({ failureStage: 'repair-baseline-check', detail: 'private-text' }),
  );
});

test('testing preparation failure reports one finite stage without profile or model access', async (t) => {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'eitri-repair-diagnostic-')));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await writeFile(join(directory, 'unexpected'), 'private-data');
  const diagnostics = [];
  await assert.rejects(
    runNativeLiveTestingProbe({
      directory,
      onDiagnostic: (v) => diagnostics.push(v),
      stream: () => assert.fail('No model access'),
    }),
  );
  assert.deepEqual(diagnostics, ['repair-prepare']);
});

for (const fault of [
  'worker-acceptance',
  'worker-consumption',
  'native-settlement',
  'helper-result',
  'unclassified-stream',
])
  test(
    `testing live path diagnoses ${fault} after the read and drains before reporting`,
    { timeout: 30000 },
    async (t) => {
      const directory = await realpath(await mkdtemp(join(tmpdir(), 'eitri-repair-diagnostic-')));
      t.after(() => rm(directory, { recursive: true, force: true }));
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
      let accepts = 0,
        consumes = 0;
      // Faults at the worker journal interface: a consumer's accept and consume (and the
      // acceptance-only role, should the probe accept without consumption).
      const faultAccept = (accept) =>
        async function (...args) {
          accepts++;
          if (fault === 'worker-acceptance') throw new Error('private-worker-error');
          return accept.apply(this, args);
        };
      t.mock.method(WorkerJournal.prototype, 'accept', faultAccept(WorkerJournal.prototype.accept));
      const consumer = WorkerJournal.prototype.consumer;
      t.mock.method(WorkerJournal.prototype, 'consumer', async function (...args) {
        const held = await consumer.apply(this, args);
        return Object.freeze({
          ...held,
          accept: faultAccept(held.accept),
          consume: async () => {
            consumes++;
            throw new Error('private-consumption-error');
          },
        });
      });
      if (fault === 'native-settlement')
        t.mock.method(Validation.prototype, 'runCheck', async () => {
          throw new Error('private-dispatch-error');
        });
      const helpers = [],
        diagnostics = [],
        progress = [];
      let requests = 0;
      await assert.rejects(
        runNativeLiveTestingProbe({
          directory,
          onProgress: (v) => progress.push(v),
          onSpawn: (v) => helpers.push(v),
          onDiagnostic: (v) => {
            for (const h of helpers) assert.throws(() => process.kill(h.pid, 0), { code: 'ESRCH' });
            diagnostics.push(v);
          },
          stream: async (request, options) => {
            requests++;
            if (requests === 3 && fault === 'unclassified-stream')
              throw new Error('private-stream-error');
            return streamNativeLiveProbe(request, {
              ...options,
              profileHome: p.home,
              preload: new URL(
                `./fixtures/pi-repair-preload.mjs?scenario=${requests === 3 && fault === 'helper-result' ? 'bad-arguments' : 'success'}`,
                import.meta.url,
              ),
            });
          },
        }),
      );
      assert.equal(requests, 3);
      assert.deepEqual(progress, ['model', 'model', 'tool', 'model']);
      assert.equal(accepts, fault.startsWith('worker-') ? 1 : 0);
      assert.equal(consumes, fault === 'worker-consumption' ? 1 : 0);
      assert.deepEqual(diagnostics, [
        fault.startsWith('worker-')
          ? 'repair-baseline-check'
          : fault === 'helper-result'
            ? 'result-validation'
            : fault === 'native-settlement'
              ? 'repair-native-settlement'
              : 'repair-model-stream',
      ]);
      for (const h of helpers) await assert.rejects(lstat(h.home), { code: 'ENOENT' });
      const db = new DatabaseSync(join(directory, 'native/catalogue.sqlite'), { readOnly: true });
      try {
        const c = JSON.parse(db.prepare('SELECT value FROM cases').get().value);
        assert.equal(c.phase, 'investigation');
        assert.equal(c.status, 'needs-attention');
        assert.equal(c.candidate, null);
        assert.equal(c.attempt, 1);
        assert.equal(c.repairs, 0);
        assert.equal(c.usedMs + c.remainingMs, 240000);
        assert.equal(db.prepare('SELECT COUNT(*) AS n FROM actions').get().n, 0);
      } finally {
        db.close();
      }
    },
  );

for (const mode of ['repair', 'testing'])
  test(`${mode} launcher prints a finite controller diagnostic without claiming success`, () => {
    const result = spawnSync(
      process.execPath,
      [
        '--import',
        new URL(
          './fixtures/pi-tool-preload.mjs?scenario=launcher-diagnostic-repair',
          import.meta.url,
        ).href,
        'scripts/test-pi-tool.mjs',
        `--native-${mode}`,
        '--run',
      ],
      {
        encoding: 'utf8',
        timeout: 15000,
        stdio: ['ignore', 'pipe', 'pipe', 'pipe'],
        env: { PATH: process.env.PATH },
      },
    );
    assert.equal(result.error, undefined);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Pi native failure stage: repair-baseline-check\./);
    assert.doesNotMatch(result.stderr + result.stdout, /private-|saved|pass/);
    assert.deepEqual(JSON.parse(result.stdout), {
      scope: `dedicated-pi-native-${mode}`,
      verdict: 'sign-in-required',
    });
  });
