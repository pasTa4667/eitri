import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { digest } from '../src/domain.ts';
import { GeneratedStageJournal } from '../src/generated-stage-journal.ts';
import type { GeneratedStageBinding, GeneratedStageName } from '../src/generated-stage-journal.ts';

const binding = (): GeneratedStageBinding => ({
  ownerId: randomUUID(),
  runId: randomUUID(),
  caseId: randomUUID(),
  actionId: randomUUID(),
  epoch: 2,
  revision: 'a'.repeat(40),
  manifestDigest: 'b'.repeat(64),
  configurationDigest: 'c'.repeat(64),
  admittedAt: 1000,
  deadline: 56000,
});
const image = (stage: GeneratedStageName) => `sha256:${(stage === 'build' ? 'd' : 'e').repeat(64)}`;
const container = (stage: GeneratedStageName) => (stage === 'build' ? 'f' : '0').repeat(64);

function fixture(t: test.TestContext) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  let now = 1000;
  let running = true;
  let allowance = 60000;
  const authority = () => {
    if (!running) throw Error('workflow-stopped');
    return allowance;
  };
  const options = { now: () => now };
  return {
    db,
    options,
    authority,
    setNow: (v: number) => {
      now = v;
    },
    stop: () => {
      running = false;
    },
    start: () => {
      running = true;
    },
    exhaust: () => {
      allowance = 0;
    },
  };
}

function acquire(
  journal: GeneratedStageJournal,
  stage: GeneratedStageName,
  authority: () => number,
) {
  journal.begin(stage, authority);
  const subject = journal.intent(stage, 'image', authority);
  journal.acquired(stage, 'image', image(stage));
  const runner = journal.intent(stage, 'container', authority);
  journal.acquired(stage, 'container', container(stage));
  return { subject, runner };
}
function drain(
  journal: GeneratedStageJournal,
  stage: GeneratedStageName,
  exitCode = 0,
  oomKilled = false,
) {
  journal.exited(stage, { exitCode, oomKilled });
  journal.removed(stage, 'container', container(stage));
  journal.removed(stage, 'image', image(stage));
  journal.drained(stage);
}

// All effects below are journal bookkeeping with synthetic inspected IDs, never Docker calls.
test('sequential stage intents retain exact frozen/action ownership and never confer evidence authority', (t) => {
  const f = fixture(t);
  const expected = binding();
  const journal = GeneratedStageJournal.create(f.db, expected, f.options);
  const { subject, runner } = acquire(journal, 'build', f.authority);
  assert.equal(subject.name, `eitri-generated-${expected.runId}-build:v1`);
  assert.equal(runner.name, `eitri-generated-${expected.runId}-build`);
  assert.deepEqual(runner.labels, {
    'eitri.generated.owner': expected.ownerId,
    'eitri.generated.run': expected.runId,
    'eitri.generated.stage': 'build',
    'eitri.generated.binding': digest(expected),
    'eitri.generated.configuration': expected.configurationDigest,
  });
  assert.throws(() => journal.begin('observer', f.authority), /stage-order/);
  assert.throws(() => journal.removed('build', 'image', image('build')), /container-not-removed/);
  assert.throws(() => journal.drained('build'), /stage-not-drained/);
  drain(journal, 'build');
  f.setNow(20000);
  acquire(journal, 'observer', f.authority);
  drain(journal, 'observer');
  const snapshot = journal.snapshot();
  assert.equal(snapshot.kind, 'generated-stage-bookkeeping-only');
  assert.deepEqual(snapshot.binding, expected);
  assert.equal(snapshot.recovering, false);
  assert.deepEqual(
    snapshot.stages.map((s) => [s.name, s.drained]),
    [
      ['build', true],
      ['observer', true],
    ],
  );
  assert.throws(() => journal.begin('observer', f.authority), /stage-order/);
  snapshot.binding.deadline = 999999;
  snapshot.stages.length = 0;
  assert.deepEqual(journal.snapshot().binding, expected);
  assert.equal(journal.snapshot().stages.length, 2);
});

test('Stop gates each new intent while admitted exit/removal facts can drain', (t) => {
  const f = fixture(t);
  const journal = GeneratedStageJournal.create(f.db, binding(), f.options);
  f.stop();
  assert.throws(() => journal.begin('build', f.authority), /workflow-stopped/);
  assert.deepEqual(journal.snapshot().stages, []);
  f.start();
  journal.begin('build', f.authority);
  f.stop();
  assert.throws(() => journal.intent('build', 'image', f.authority), /workflow-stopped/);
  f.start();
  journal.intent('build', 'image', f.authority);
  f.stop();
  journal.acquired('build', 'image', image('build'));
  assert.throws(() => journal.intent('build', 'container', f.authority), /workflow-stopped/);
  f.start();
  journal.intent('build', 'container', f.authority);
  f.stop();
  journal.acquired('build', 'container', container('build'));
  drain(journal, 'build');
  assert.throws(() => journal.begin('observer', f.authority), /workflow-stopped/);
  f.start();
  journal.begin('observer', f.authority);
});

test('the original aggregate deadline and current allowance cannot renew between stages', (t) => {
  const f = fixture(t);
  const expected = binding();
  const journal = GeneratedStageJournal.create(f.db, expected, f.options);
  acquire(journal, 'build', f.authority);
  f.setNow(expected.deadline);
  drain(journal, 'build');
  assert.throws(() => journal.begin('observer', f.authority), /stage-deadline/);
  assert.equal(journal.snapshot().binding.deadline, expected.deadline);
  const other = new DatabaseSync(':memory:');
  t.after(() => other.close());
  f.setNow(expected.admittedAt);
  const second = GeneratedStageJournal.create(other, binding(), f.options);
  second.begin('build', f.authority);
  f.exhaust();
  assert.throws(() => second.intent('build', 'image', f.authority), /stage-allowance/);
  f.setNow(999);
  assert.throws(() => second.intent('build', 'image', () => 60000), /stage-clock/);
});

test('missing or asynchronous authority cannot bypass admission or leak a rejected promise', async (t) => {
  const f = fixture(t);
  const journal = GeneratedStageJournal.create(f.db, binding(), f.options);
  const absent = undefined as unknown as () => number;
  assert.throws(() => journal.begin('build', absent), /stage-authority-required/);
  const asynchronous = (async () => {
    throw Error('async-stopped');
  }) as unknown as () => number;
  assert.throws(() => journal.begin('build', asynchronous), /stage-allowance/);
  assert.deepEqual(journal.snapshot().stages, []);
  journal.begin('build', f.authority);
  assert.throws(() => journal.intent('build', 'image', absent), /stage-authority-required/);
  assert.throws(() => journal.intent('build', 'image', () => Number.NaN), /stage-allowance/);
  assert.equal(journal.snapshot().stages[0].image.state, 'none');
  await new Promise<void>((resolve) => setImmediate(resolve));
});

test('failed or OOM stages drain honestly but cannot authorize the observer', (t) => {
  for (const [exitCode, oomKilled] of [
    [7, false],
    [0, true],
  ] as const) {
    const f = fixture(t);
    const journal = GeneratedStageJournal.create(f.db, binding(), f.options);
    acquire(journal, 'build', f.authority);
    drain(journal, 'build', exitCode, oomKilled);
    assert.deepEqual(journal.snapshot().stages[0].exit, { exitCode, oomKilled });
    assert.throws(() => journal.begin('observer', f.authority), /stage-order/);
  }
});

test('stale, duplicate, malformed and unowned resource facts cannot change the ledger', (t) => {
  const f = fixture(t);
  const journal = GeneratedStageJournal.create(f.db, binding(), f.options);
  journal.begin('build', f.authority);
  assert.throws(() => journal.acquired('build', 'image', image('build')), /resource-transition/);
  assert.throws(() => journal.intent('build', 'container', f.authority), /image-required/);
  journal.intent('build', 'image', f.authority);
  const before = journal.snapshot();
  for (const invalid of ['latest', 'sha256:deadbeef', 'sha256:' + 'D'.repeat(64)])
    assert.throws(() => journal.acquired('build', 'image', invalid), /resource-id/);
  assert.deepEqual(journal.snapshot(), before);
  journal.acquired('build', 'image', image('build'));
  assert.throws(() => journal.acquired('build', 'image', image('build')), /resource-transition/);
  assert.throws(() => journal.removed('build', 'image', image('observer')), /resource-transition/);
  assert.throws(
    () => journal.exited('build', { exitCode: 0, oomKilled: false }),
    /container-required/,
  );
  assert.throws(() => journal.intent('observer', 'image', f.authority), /stage-current/);
});

test('reopen is recovery-only, preserves pending intents and fences already open handles', (t) => {
  const f = fixture(t);
  const expected = binding();
  const original = GeneratedStageJournal.create(f.db, expected, f.options);
  original.begin('build', f.authority);
  original.intent('build', 'image', f.authority);
  const recovered = GeneratedStageJournal.reopen(f.db, expected, f.options);
  assert.equal(recovered.snapshot().recovering, true);
  assert.equal(recovered.snapshot().stages[0].image.state, 'intent');
  assert.throws(() => original.intent('build', 'container', f.authority), /stage-recovery-only/);
  recovered.acquired('build', 'image', image('build'));
  recovered.removed('build', 'image', image('build'));
  assert.throws(() => recovered.drained('build'), /stage-not-drained/);
  assert.throws(() => recovered.begin('observer', f.authority), /stage-recovery-only/);
  const snapshot = recovered.snapshot();
  assert.deepEqual(GeneratedStageJournal.reopen(f.db, expected, f.options).snapshot(), snapshot);
});

test('missing, wrong-identity, corrupt and checksum-forged histories fail without replacement', (t) => {
  const f = fixture(t);
  const expected = binding();
  assert.throws(() => GeneratedStageJournal.reopen(f.db, expected, f.options));
  const journal = GeneratedStageJournal.create(f.db, expected, f.options);
  journal.begin('build', f.authority);
  const before = journal.snapshot();
  for (const changed of [
    { runId: randomUUID() },
    { ownerId: randomUUID() },
    { caseId: randomUUID() },
    { actionId: randomUUID() },
    { epoch: 3 },
    { revision: '0'.repeat(40) },
    { manifestDigest: '0'.repeat(64) },
    { configurationDigest: '0'.repeat(64) },
    { deadline: 55000 },
  ])
    assert.throws(
      () => GeneratedStageJournal.reopen(f.db, { ...expected, ...changed }, f.options),
      /stage-binding/,
    );
  assert.deepEqual(journal.snapshot(), before);
  assert.throws(() => GeneratedStageJournal.create(f.db, expected, f.options));
  const row = f.db.prepare('SELECT body FROM generated_stage_journal WHERE id=1').get()!;
  const body = JSON.parse(row.body as string);
  body.events.push({ type: 'begin', stage: 'observer' });
  const serialized = JSON.stringify(body);
  f.db
    .prepare('UPDATE generated_stage_journal SET body=?, digest=? WHERE id=1')
    .run(serialized, digest(body));
  assert.throws(() => journal.snapshot(), /stage-order/);
  f.db.prepare('UPDATE generated_stage_journal SET body=? WHERE id=1').run('{}');
  assert.throws(() => journal.snapshot(), /stage-corrupt/);
});

test(
  'SIGKILL preserves both stages at uncertain and acquired resource boundaries',
  { timeout: 10000 },
  async (t) => {
    for (const stage of ['build', 'observer'] as const) {
      for (const point of ['image-intent', 'container-intent', 'container-acquired']) {
        await t.test(`${stage}/${point}`, async (t) => {
          const root = await mkdtemp(join(tmpdir(), 'eitri-generated-stage-'));
          t.after(() => rm(root, { recursive: true, force: true }));
          const path = join(root, 'stages.sqlite');
          const child = spawn(
            process.execPath,
            [
              new URL('./generated-stage-crash-worker.ts', import.meta.url).pathname,
              path,
              stage,
              point,
            ],
            { stdio: ['ignore', 'pipe', 'pipe'] },
          );
          let stderr = '';
          child.stderr.on('data', (bytes) => {
            stderr += bytes;
          });
          t.after(() => {
            if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
          });
          const closed = once(child, 'close');
          let output = '';
          for await (const bytes of child.stdout) {
            output += bytes;
            if (output.includes('\n')) {
              child.kill('SIGKILL');
              break;
            }
          }
          const [code, signal] = await closed;
          assert.equal(code, null, stderr);
          assert.equal(signal, 'SIGKILL', stderr);
          const expected = JSON.parse(output.trim());
          assert.ok((await readFile(path)).length > 0);
          const db = new DatabaseSync(path);
          t.after(() => db.close());
          const recovered = GeneratedStageJournal.reopen(db, expected.binding);
          assert.deepEqual(recovered.snapshot(), { ...expected.snapshot, recovering: true });
          assert.throws(() => recovered.begin('observer', () => 60000), /stage-recovery-only/);
          assert.throws(() => recovered.drained(stage), /stage-not-drained/);
          if (point === 'container-acquired') drain(recovered, stage);
          else {
            assert.throws(
              () =>
                recovered.removed(
                  stage,
                  point === 'image-intent' ? 'image' : 'container',
                  point === 'image-intent' ? image(stage) : container(stage),
                ),
              /resource-transition/,
            );
          }
        });
      }
    }
  },
);
