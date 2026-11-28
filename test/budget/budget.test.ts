import test from 'node:test';
import assert from 'node:assert/strict';
import { harness } from './support/harness.ts';

test('admission is denied unless the case is running, ready and has allowance left', async (t) => {
  const h = await harness(t);
  for (const fields of [
    { status: 'paused' as const, accountedAt: null },
    { status: 'pause-requested' as const },
    { native: 'missing' as const },
    { remainingMs: 0 },
  ]) {
    const c = h.running(fields);
    assert.throws(() => h.budget.admit(c.id, 'tool', 60_000), { code: 'dispatch-denied' });
  }
  const c = h.running();
  h.state.ready = false;
  assert.throws(() => h.budget.admit(c.id, 'tool', 60_000), { code: 'dispatch-denied' });
  h.state.ready = true;
  h.state.workflow = false;
  assert.throws(() => h.budget.admit(c.id, 'tool', 60_000), { code: 'workflow-stopped' });
  h.state.workflow = true;
  for (const flag of ['closing', 'starting'] as const) {
    h.state[flag] = true;
    assert.throws(() => h.budget.admit(c.id, 'tool', 60_000), { code: 'dispatch-disabled' });
    h.state[flag] = false;
  }
  assert.deepEqual(h.actions(), []);
});

test('a case runs at most one action, and the action maximum is bounded by kind', async (t) => {
  const h = await harness(t);
  const c = h.running();
  for (const [kind, maxMs] of [
    ['model', 120_001],
    ['tool', 60_001],
    ['tool', 0],
    ['tool', 1.5],
  ] as const)
    assert.throws(() => h.budget.admit(c.id, kind, maxMs), { code: 'invalid-action-state' });
  h.budget.admit(c.id, 'model', 120_000);
  assert.throws(() => h.budget.admit(c.id, 'tool', 60_000), { code: 'action-already-running' });
  assert.equal(h.actions().length, 1);
});

test('the action limit is the smaller of its maximum and the remaining allowance', async (t) => {
  const h = await harness(t);
  const roomy = h.running();
  h.state.now = 1250;
  const model = h.budget.admit(roomy.id, 'model', 120_000);
  assert.deepEqual(
    { startedAt: model.startedAt, limitMs: model.limitMs, usedAtStart: model.usedAtStart },
    { startedAt: 1250, limitMs: 120_000, usedAtStart: 250 },
  );
  assert.deepEqual(h.actions(), [model]);
  // Admission charges the case at the same clock sample the action starts from.
  assert.equal(h.get(roomy.id).usedMs, 250);
  assert.equal(h.get(roomy.id).accountedAt, 1250);
  const tight = h.running({ remainingMs: 700 });
  h.state.now = 1450;
  const tool = h.budget.admit(tight.id, 'tool', 60_000);
  assert.equal(tool.limitMs, 500);
  assert.equal(h.budget.allowance(tight.id, tool).remainingMs, 500);
  h.state.now = 1700;
  assert.deepEqual(h.budget.allowance(tight.id, tool), {
    c: h.get(tight.id),
    deadlineAt: 1950,
    remainingMs: 250,
  });
});

test('finishing charges elapsed time, settles the source and deletes the action', async (t) => {
  const h = await harness(t);
  const c = h.running();
  const action = h.budget.admit(c.id, 'tool', 60_000);
  h.state.now = 5000;
  h.budget.finish(action, false);
  const after = h.get(c.id);
  assert.equal(after.status, 'running');
  assert.equal(after.usedMs, 4000);
  assert.equal(after.remainingMs, 596_000);
  assert.deepEqual(h.retired, [{ actionId: action.id, uncertain: false, failed: false }]);
  assert.deepEqual(h.actions(), []);
  assert.equal(h.budget.busy(), false);
  h.budget.receipt(action);
  assert.deepEqual(h.faults, ['after-tool-action-receipt']);
});

for (const delta of [-1, 0, 1])
  test(`finishing at deadline D${delta < 0 ? delta : `+${delta}`} ${delta < 0 ? 'succeeds' : 'times out to attention'}`, async (t) => {
    const h = await harness(t);
    const c = h.running();
    const action = h.budget.admit(c.id, 'model', 120_000);
    h.state.now = action.startedAt + action.limitMs + delta;
    if (delta < 0) h.budget.finish(action, false);
    else assert.throws(() => h.budget.finish(action, false), { code: 'action-timed-out' });
    const after = h.get(c.id);
    assert.equal(after.status, delta < 0 ? 'running' : 'needs-attention');
    assert.equal(after.reason, delta < 0 ? '' : 'model-action-timed-out');
    assert.equal(after.usedMs, 120_000 + delta);
    assert.deepEqual(h.actions(), []);
  });

test('an uncertain or failed finish parks the running case without throwing', async (t) => {
  const h = await harness(t);
  for (const [uncertain, failed, reason] of [
    [true, false, 'tool-action-timed-out'],
    [false, true, 'tool-action-failed'],
    [false, 'sign-in-required', 'sign-in-required'],
  ] as const) {
    const c = h.running();
    const action = h.budget.admit(c.id, 'tool', 60_000);
    h.budget.finish(action, uncertain, failed);
    assert.equal(h.get(c.id).reason, reason);
    assert.equal(h.get(c.id).epoch, c.epoch + 1);
  }
});

test('expired or exhausted allowance denies a check; a model action never authorizes one', async (t) => {
  const h = await harness(t);
  const c = h.running();
  const model = h.budget.admit(c.id, 'model', 120_000);
  assert.throws(() => h.budget.authorize(c.id, model), { code: 'check-dispatch-denied' });
  h.budget.finish(model, false);
  const tool = h.budget.admit(c.id, 'tool', 60_000);
  const aborted = new AbortController();
  aborted.abort();
  assert.throws(() => h.budget.authorize(c.id, tool, aborted.signal), { code: 'check-cancelled' });
  h.state.now = tool.startedAt + tool.limitMs;
  assert.throws(() => h.budget.authorize(c.id, tool), { code: 'check-allowance-exhausted' });
  assert.throws(() => h.budget.permit(c.id, tool), { code: 'dispatch-denied' });
  assert.throws(() => h.budget.permit(c.id, undefined), { code: 'dispatch-disabled' });
  h.save({ ...h.get(c.id), epoch: c.epoch + 1 });
  assert.throws(() => h.budget.authorize(c.id, tool), { code: 'check-dispatch-denied' });
  assert.throws(() => h.budget.allowance(c.id, { ...tool, limitMs: 1 }), {
    code: 'check-dispatch-denied',
  });
});

test('a transition under the action confirms completion until the case changes again', async (t) => {
  const h = await harness(t);
  const c = h.running();
  const action = h.budget.admit(c.id, 'tool', 60_000);
  assert.equal(h.budget.confirmed(action), false);
  // A transition that keeps the epoch does not confirm completion.
  h.budget.transition(c.id, action, (latest) => {
    latest.version++;
  });
  assert.equal(h.budget.confirmed(action), false);
  const committed = h.budget.transition(c.id, action, (latest) => {
    latest.status = 'queued';
    latest.accountedAt = null;
    latest.epoch++;
    latest.version++;
  });
  assert.equal(committed.status, 'queued');
  assert.equal(h.budget.confirmed(action), true);
  h.state.closing = true;
  assert.equal(h.budget.confirmed(action), false);
  h.state.closing = false;
  // Retry or any other operator change revokes the confirmation.
  h.save({ ...h.get(c.id), version: committed.version + 1 });
  assert.equal(h.budget.confirmed(action), false);
  h.save(committed);
  assert.equal(h.budget.confirmed(action), true);
  h.budget.finish(action, false);
  assert.equal(h.budget.confirmed(action), false);
  // A transition is denied once the action's authority is gone.
  const next = h.running();
  const late = h.budget.admit(next.id, 'tool', 60_000);
  h.state.now = late.startedAt + late.limitMs;
  assert.throws(() => h.budget.transition(next.id, late, () => assert.fail('ran')), {
    code: 'check-allowance-exhausted',
  });
});

test('stopping a check parks the case once and confirms the stop', async (t) => {
  const h = await harness(t);
  const c = h.running();
  const action = h.budget.admit(c.id, 'tool', 60_000);
  h.state.now = 1500;
  assert.deepEqual(h.budget.stop(c.id, action, 'check-infrastructure'), { type: 'uncertain' });
  const stopped = h.get(c.id);
  assert.equal(stopped.status, 'needs-attention');
  assert.equal(stopped.reason, 'check-infrastructure');
  assert.equal(stopped.usedMs, 500);
  assert.equal(h.budget.confirmed(action), true);
  assert.deepEqual(h.faults, ['after-check-stop']);
  assert.deepEqual(h.budget.stop(c.id, action, 'again'), { type: 'uncertain' });
  assert.deepEqual(h.get(c.id), stopped);
  // A pause request keeps its status and records the reason.
  const pausing = h.running();
  const other = h.budget.admit(pausing.id, 'tool', 60_000);
  h.save({ ...h.get(pausing.id), status: 'pause-requested' });
  h.budget.stop(pausing.id, other, 'check-callback-failed');
  assert.equal(h.get(pausing.id).status, 'pause-requested');
  assert.equal(h.get(pausing.id).reason, 'check-callback-failed');
});

test('recovery charges an orphan model action its full limit', async (t) => {
  const h = await harness(t);
  const c = h.running({ status: 'pause-requested', usedMs: 250, remainingMs: 599_750 });
  h.orphan(c, { kind: 'model', usedAtStart: 200 });
  const recovered = h.recover(c.id);
  assert.equal(recovered.usedMs, 120_200);
  assert.equal(recovered.remainingMs, 479_800);
  assert.equal(recovered.accountedAt, null);
  assert.equal(recovered.status, 'pause-requested');
  assert.deepEqual(h.actions(), []);
});

test('recovery of an orphan tool action parks a running case as effect-uncertain', async (t) => {
  const h = await harness(t);
  const c = h.running({ remainingMs: 30_000 });
  h.orphan(c, { kind: 'tool' });
  const recovered = h.recover(c.id);
  assert.equal(recovered.status, 'needs-attention');
  assert.equal(recovered.reason, 'interrupted-tool-effect-uncertain');
  assert.equal(recovered.remainingMs, 0);
  assert.equal(recovered.usedMs, 30_000);
});

test('recovery without an action charges open accounting; invalid actions fail closed', async (t) => {
  const h = await harness(t);
  const c = h.running();
  h.state.now = 4000;
  assert.equal(h.recover(c.id).usedMs, 3000);
  const bad = h.running();
  const row = h.orphan(bad, { kind: 'tool', startedAt: Number.MAX_SAFE_INTEGER });
  assert.throws(() => h.recover(bad.id), { code: 'invalid-action-state' });
  assert.deepEqual(h.actions(), [row]);
  assert.equal(h.budget.record(bad.id, row.id), JSON.stringify(row));
  assert.equal(h.budget.busy(), true);
});
