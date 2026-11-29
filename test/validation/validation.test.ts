// Interface tests for the Validation module (ADR-0007), driven only through src/validation/index.ts.
import test from 'node:test';
import assert from 'node:assert/strict';
import { checksum } from '../../src/artifacts.ts';
import { sha256, virtualPath } from '../../src/workspace.ts';
import type { CheckResult } from '../../src/domain.ts';
import { gate } from '../controller-worker-association-fixture.ts';
import { harness, isControlError } from './support/harness.ts';

const receipt = (kind: CheckResult['kind'] = 'browser'): CheckResult => ({
  kind,
  candidate: 'a'.repeat(40),
  configuration: 'b'.repeat(64),
  passed: true,
  simulated: true,
  outputs: [{ label: 'Scripted', mime: 'text/plain', bytes: Buffer.from('observed\n') }],
});
const signal = () => new AbortController().signal;

test('an unconfigured check stops with validation-not-configured', async (t) => {
  const h = await harness(t);
  const c = await h.open();
  const run = await h.validation.runCheck(
    c.id,
    { action: h.action(c), signal: signal() },
    'browser',
  );
  assert.deepEqual(run, { type: 'stopped', execution: { type: 'uncertain' } });
  assert.deepEqual(h.stops, ['validation-not-configured']);
  assert.equal(h.case(c.id).reason, 'validation-not-configured');
});

test('a simulated check becomes admitted evidence guarded by the action authority', async (t) => {
  const h = await harness(t, {
    check: async ({ kind }) => ({ type: 'completed', check: receipt(kind) }),
  });
  const c = await h.open();
  const action = h.action(c);
  const run = await h.validation.runCheck(c.id, { action, signal: signal() }, 'browser');
  assert.equal(run.type, 'evidence');
  if (run.type !== 'evidence') return;
  assert.deepEqual(run.check, {
    id: run.check.id,
    caseId: c.id,
    actionId: action.id,
    kind: 'browser',
    candidate: 'a'.repeat(40),
    configuration: 'b'.repeat(64),
    passed: true,
    simulated: true,
    artifacts: [],
  });
  assert.deepEqual(run.outputs, receipt().outputs);
  run.guard();
  assert.deepEqual(h.stops, []);
  h.revoke();
  assert.throws(() => run.guard(), isControlError('check-dispatch-denied'));
  assert.deepEqual(h.stops, ['check-dispatch-denied']);
});

test('a checkpoint edit becomes checkpoint evidence bound to its parent revision', async (t) => {
  const path = virtualPath('src/value.ts');
  let parent = '';
  const h = await harness(t, {
    workspace: true,
    check: async (_request, source) => {
      parent = source!.selection.revision;
      const files = await source!.readSelected();
      const before = files.find((file) => file.virtualPath === path)!;
      await source!.edit(source!.selection.revision, {
        virtualPath: path,
        expectedHash: sha256(checksum(before.bytes)),
        bytes: Buffer.from('literal B\n'),
      });
      return { type: 'workspace-checkpoint', configuration: 'b'.repeat(64) };
    },
  });
  const c = await h.open('implementation');
  const action = h.action(c);
  const run = await h.validation.runCheck(c.id, { action, signal: signal() }, 'checkpoint');
  assert.equal(run.type, 'evidence');
  if (run.type !== 'evidence' || run.check.kind !== 'checkpoint' || run.check.simulated) return;
  assert.equal(run.check.passed, true);
  assert.deepEqual(run.outputs, []);
  assert.equal(run.check.provenance.kind, 'workspace-checkpoint-v1');
  assert.equal(run.check.provenance.parentRevision, parent);
  assert.equal(run.check.provenance.path, path);
  assert.equal(run.check.provenance.sourceSha256, checksum(Buffer.from('literal B\n')));
  assert.notEqual(run.check.candidate, parent);
  assert.deepEqual(h.stops, []);
});

test('a consumed browser report becomes an admitted real check', async (t) => {
  const h = await harness(t, {
    worker: true,
    check: async (_request, source) => {
      await source!.workerAcceptance!.accept();
      await source!.workerConsumption!.consume();
      return { type: 'consumed-browser' };
    },
  });
  const c = await h.open();
  const action = h.action(c);
  const run = await h.validation.runCheck(c.id, { action, signal: signal() }, 'baseline');
  assert.deepEqual(h.stops, []);
  assert.equal(run.type, 'evidence');
  if (run.type !== 'evidence' || run.check.simulated || run.check.kind === 'checkpoint') return;
  assert.equal(run.check.kind, 'baseline');
  assert.equal(run.check.passed, true);
  assert.equal(run.check.actionId, action.id);
  assert.equal(run.check.execution.anchor.action.id, action.id);
  assert.equal(run.check.execution.history.state, 'settled');
  assert.equal(run.outputs.length, 1);
  assert.equal(run.outputs[0].mime, 'image/png');
  run.guard();
  h.revoke();
  assert.throws(() => run.guard(), isControlError('check-dispatch-denied'));
  assert.deepEqual(h.validation.drainState(), { busy: false, drainFailed: false });
});

test('authority revoked mid-check stops the check and drains the worker scope', async (t) => {
  const accepted = gate();
  const release = gate();
  t.after(() => release.resolve());
  const h = await harness(t, {
    worker: true,
    check: async (_request, source) => {
      await source!.workerAcceptance!.accept();
      accepted.resolve();
      await release.promise;
      return { type: 'consumed-browser' };
    },
  });
  const c = await h.open();
  const pending = h.validation.runCheck(
    c.id,
    { action: h.action(c), signal: signal() },
    'baseline',
  );
  await accepted.promise;
  h.save({ ...h.case(c.id), status: 'paused' });
  assert.deepEqual(await pending, { type: 'stopped', execution: { type: 'uncertain' } });
  assert.deepEqual(h.stops, ['check-callback-failed']);
  const deadline = Date.now() + 5000;
  while (h.validation.drainState().busy && Date.now() < deadline)
    await new Promise((resolve) => setTimeout(resolve, 5));
  assert.deepEqual(h.validation.drainState(), { busy: false, drainFailed: false });
  assert.ok(h.drains > 0);
});

test('recovery turns selecting and selected sources into interrupted ones', async (t) => {
  let failSelection = false;
  const h = await harness(t, {
    workspace: true,
    fault: (point) => {
      if (failSelection && point === 'after-source-selection-intent') throw Error('crash');
    },
    check: async ({ kind }) => ({ type: 'completed', check: receipt(kind) }),
  });
  const selected = await h.open();
  assert.equal(
    (
      await h.validation.runCheck(
        selected.id,
        { action: h.action(selected), signal: signal() },
        'browser',
      )
    ).type,
    'evidence',
  );
  const selecting = await h.open();
  failSelection = true;
  await h.validation.runCheck(
    selecting.id,
    { action: h.action(selecting), signal: signal() },
    'browser',
  );
  assert.deepEqual(
    h.sources().map((s) => s.state),
    ['selected', 'selecting'],
  );
  await h.validation.recover(selected.id);
  await h.validation.recover(selecting.id);
  const [first, second] = h.sources();
  assert.equal(first.state, 'interrupted');
  assert.equal(first.reason, 'interrupted-source-selection');
  assert.notEqual(first.frozen, null);
  assert.equal(second.state, 'interrupted');
  assert.equal(second.frozen, null);
  assert.deepEqual(h.parks, []);
  assert.equal(h.validation.ready(selected.id), true);
});

test('a stale source is never selected twice and a foreign one parks the workspace', async (t) => {
  const h = await harness(t, {
    workspace: true,
    check: async ({ kind }) => ({ type: 'completed', check: receipt(kind) }),
  });
  const stale = await h.open();
  const action = h.action(stale);
  assert.equal(
    (await h.validation.runCheck(stale.id, { action, signal: signal() }, 'browser')).type,
    'evidence',
  );
  assert.deepEqual(await h.validation.runCheck(stale.id, { action, signal: signal() }, 'browser'), {
    type: 'stopped',
    execution: { type: 'uncertain' },
  });
  assert.deepEqual(h.stops, ['action-source-already-selected']);

  const foreign = await h.open();
  const owned = h.action(foreign);
  assert.equal(
    (await h.validation.runCheck(foreign.id, { action: owned, signal: signal() }, 'browser')).type,
    'evidence',
  );
  h.db
    .prepare('UPDATE actions SET value=? WHERE id=?')
    .run(JSON.stringify({ ...owned, startedAt: owned.startedAt + 1 }), owned.id);
  await h.validation.recover(foreign.id);
  assert.deepEqual(h.parks, ['invalid-action-source']);
  assert.equal(h.validation.ready(foreign.id), false);
});
