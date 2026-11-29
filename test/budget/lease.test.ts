import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { harness } from './support/harness.ts';
import type { Action, Case } from '../../src/domain.ts';

const codeOf = (signal: AbortSignal) => (signal.reason as { code?: string }).code;

test('check arms one wakeup at the remaining allowance and re-arms against controller time', async (t) => {
  const h = await harness(t);
  const c = h.running();
  const lease = h.budget.lease(c.id, 'tool', 60_000);
  lease.check();
  assert.equal(h.wakes.length, 1);
  assert.equal(h.wakes[0].delay, 60_000);
  // An early wakeup re-samples instead of trusting the timer.
  h.state.now = 1500;
  h.wakes[0].callback();
  assert.equal(h.wakes[0].cancelled, true);
  assert.equal(h.wakes.at(-1)!.delay, 59_500);
  assert.equal(lease.signal.aborted, false);
  h.state.now = 61_000;
  h.wakes.at(-1)!.callback();
  assert.equal(lease.signal.aborted, true);
  assert.equal(codeOf(lease.signal), 'action-timed-out');
  assert.throws(() => lease.check(), { code: 'action-timed-out' });
  const count = h.wakes.length;
  for (const wake of h.wakes) wake.callback();
  assert.equal(h.wakes.length, count);
  // Expiry aborts the lease; retiring it is still the holder's decision.
  assert.equal(h.get(c.id).status, 'running');
});

test('a confirmed action cancels its wakeup instead of expiring', async (t) => {
  const h = await harness(t);
  const c = h.running();
  const lease = h.budget.lease(c.id, 'tool', 60_000);
  lease.check();
  h.budget.transition(c.id, lease.action, (latest) => {
    latest.status = 'queued';
    latest.accountedAt = null;
    latest.epoch++;
    latest.version++;
  });
  h.state.now = 61_000;
  const wake = h.wakes.at(-1)!;
  wake.callback();
  assert.equal(wake.cancelled, true);
  assert.equal(h.wakes.length, 1);
  assert.equal(lease.signal.aborted, false);
  wake.callback();
  assert.equal(h.wakes.length, 1);
});

test('revoked authority at a wakeup aborts only that lease', async (t) => {
  const h = await harness(t);
  const first = h.running();
  const second = h.running();
  const revoked = h.budget.lease(first.id, 'tool', 60_000);
  const kept = h.budget.lease(second.id, 'model', 120_000);
  revoked.check();
  kept.check();
  h.save({ ...h.get(first.id), epoch: first.epoch + 1 });
  assert.doesNotThrow(() => h.wakes[0].callback());
  assert.equal(revoked.signal.aborted, true);
  assert.equal(codeOf(revoked.signal), 'check-dispatch-denied');
  assert.equal(kept.signal.aborted, false);
  assert.equal(h.wakes.length, 2);
  // Sampling denied the action before charging anything.
  assert.equal(h.get(first.id).usedMs, 0);
});

test('release disposes the lifetime before emitting the receipt', async (t) => {
  const h = await harness(t);
  const c = h.running();
  const lease = h.budget.lease(c.id, 'model', 120_000);
  lease.check();
  lease.finish(false);
  lease.release();
  assert.equal(h.wakes[0].cancelled, true);
  assert.deepEqual(h.faults, ['after-model-action-receipt']);
  h.state.now = 200_000;
  h.wakes[0].callback();
  assert.equal(lease.signal.aborted, false);
  assert.equal(h.wakes.length, 1);
});

test('abortable settles with its promise until the lease aborts', async (t) => {
  const h = await harness(t);
  const c = h.running();
  const lease = h.budget.lease(c.id, 'tool', 60_000);
  assert.equal(await lease.abortable(Promise.resolve('done')), 'done');
  await assert.rejects(lease.abortable(Promise.reject(new Error('operation'))), /operation/);
  lease.check();
  const pending = lease.abortable(new Promise(() => {}));
  h.state.now = 61_000;
  h.wakes.at(-1)!.callback();
  await assert.rejects(pending, /Action timed out/);
  await assert.rejects(lease.abortable(Promise.resolve('late')), /Action timed out/);
});

for (const kind of ['model', 'tool'] as const)
  for (const delta of [-1, 0, 1])
    test(`${kind} provider permission at D${delta < 0 ? delta : `+${delta}`}`, async (t) => {
      const h = await harness(t);
      const c = h.running();
      const lease = h.budget.lease(c.id, kind, kind === 'model' ? 120_000 : 60_000);
      h.state.now = lease.action.startedAt + lease.action.limitMs + delta;
      if (delta < 0) lease.permit();
      else assert.throws(() => lease.permit(), { code: 'dispatch-denied' });
      // Permission charges the case to the sample it was checked at.
      assert.equal(h.get(c.id).usedMs, lease.action.limitMs + delta);
    });

test('permission requires a running case: a pause request still samples but denies', async (t) => {
  const h = await harness(t);
  const c = h.running();
  const lease = h.budget.lease(c.id, 'model', 120_000);
  h.save({ ...h.get(c.id), status: 'pause-requested' });
  assert.throws(() => lease.permit(), { code: 'dispatch-denied' });
  assert.doesNotThrow(() => lease.check());
});

// Moved from action-deadline: admission samples the clock once for charge and start.
for (const advancing of [false, true])
  for (const allowanceMs of [200, 600_000])
    test(`admission uses one charge/start sample with ${allowanceMs} case allowance and ${advancing ? 'advancing' : 'fixed'} clock`, async (t) => {
      const h = await harness(t);
      const c = h.running({ remainingMs: allowanceMs });
      h.state.advancing = advancing;
      const admitted: { action: Action; c: Case }[] = [];
      for (const kind of ['model', 'tool', 'model'] as const) {
        const lease = h.budget.lease(c.id, kind, kind === 'model' ? 120_000 : 60_000);
        admitted.push({ action: lease.action, c: h.get(c.id) });
        lease.finish(false);
      }
      for (const { action, c } of admitted) {
        assert.equal(action.startedAt, c.accountedAt);
        assert.equal(action.usedAtStart, c.usedMs);
        assert.equal(
          action.limitMs,
          Math.min(action.kind === 'model' ? 120_000 : 60_000, c.remainingMs),
        );
        assert.equal(c.usedMs + c.remainingMs, allowanceMs);
      }
      if (!advancing)
        assert.deepEqual(
          admitted.map(({ action }) => action.limitMs),
          allowanceMs === 200 ? [200, 200, 200] : [120_000, 60_000, 120_000],
        );
    });

// Moved from action-deadline: the persisted action, not the held one, is the authority.
for (const field of [
  'id',
  'caseId',
  'epoch',
  'kind',
  'startedAt',
  'limitMs',
  'usedAtStart',
  'case-epoch',
] as const)
  test(`${field} mismatch denies permission, sampling, stop and finish before charging`, async (t) => {
    const h = await harness(t);
    const c = h.running();
    const lease = h.budget.lease(c.id, 'tool', 60_000);
    const { action } = lease;
    const changed = { ...action };
    if (field === 'case-epoch') h.save({ ...c, epoch: c.epoch + 1 });
    else {
      Reflect.set(
        changed,
        field,
        typeof action[field] === 'number'
          ? Number(action[field]) + 1
          : field === 'kind'
            ? 'model'
            : randomUUID(),
      );
      h.write(action, changed);
    }
    const before = h.get(c.id);
    h.state.now = 1075;
    assert.throws(() => lease.permit(), { code: 'check-dispatch-denied' });
    assert.throws(() => h.budget.authorize(c.id, action), { code: 'check-dispatch-denied' });
    assert.deepEqual(h.budget.stop(c.id, action, 'check-infrastructure'), { type: 'uncertain' });
    lease.finish(true, true);
    assert.deepEqual(h.get(c.id), before);
    assert.equal(h.get(c.id).usedMs, 0);
    assert.equal(h.get(c.id).remainingMs, 600_000);
    assert.equal(
      h.budget.record(c.id, action.id),
      field === 'case-epoch' ? undefined : JSON.stringify(changed),
    );
    assert.throws(() => lease.check(), { code: 'check-dispatch-denied' });
    assert.equal(lease.signal.aborted, true);
    // Restored authority charges from the original start.
    h.write(action);
    h.save(c);
    h.budget.stop(c.id, action, 'check-infrastructure');
    assert.equal(h.get(c.id).reason, 'check-infrastructure');
    assert.equal(h.get(c.id).usedMs, 75);
  });
