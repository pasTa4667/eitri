import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  fauxProvider,
  fauxAssistantMessage,
  fauxToolCall,
} from '@earendil-works/pi-ai/providers/faux';
import type { FauxResponseStep } from '@earendil-works/pi-ai/providers/faux';
import { Controller } from '../src/controller.ts';
import type { Intent, Issue } from '../src/domain.ts';

const policy = { project: 'demo', environment: 'demo', repository: 'eitri-test-web-app' };
const issue = (id: string): Issue => ({
  ...policy,
  id,
  title: id,
  priority: 'high',
  status: 'unresolved',
  regressed: false,
  escalating: false,
});
const command = (intent: Intent, expectedControlVersion?: number) => ({
  requestId: randomUUID(),
  expectedControlVersion,
  intent,
});
const gate = () => {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
};
async function until(check: () => Promise<boolean>) {
  const deadline = Date.now() + 5000;
  while (!(await check())) {
    assert.ok(Date.now() < deadline, 'workflow did not settle');
    await new Promise((r) => setTimeout(r, 5));
  }
}
async function fixture(
  t: test.TestContext,
  steps: FauxResponseStep[] = [fauxAssistantMessage('attention')],
  extra: Partial<Parameters<typeof Controller.open>[0]> = {},
) {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'eitri-workflow-')));
  const faux = fauxProvider({ tokensPerSecond: 100000 });
  faux.setResponses(steps);
  const options = {
    directory,
    policy,
    providerForCase: () => ({ provider: faux.provider, modelId: faux.getModel().id }),
    ...extra,
  };
  let controller = await Controller.open(options);
  let closeError: string | undefined;
  t.after(async () => {
    try {
      if (closeError) await assert.rejects(controller.close(), { code: closeError });
      else await controller.close();
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
  return {
    get controller() {
      return controller;
    },
    faux,
    expectCloseFailure(code: string) {
      closeError = code;
    },
    async restart() {
      await controller.close();
      controller = await Controller.open(options);
    },
    async global(type: 'start-workflow' | 'stop-workflow') {
      return controller.command(command({ type }, (await controller.snapshot()).workflow.version));
    },
    async add(id = 'one') {
      return (await controller.command(command({ type: 'investigate', issue: issue(id) }))).caseId!;
    },
    async current(id: string) {
      return (await controller.snapshot()).cases.find((c) => c.id === id)!;
    },
    async state() {
      return (await controller.snapshot()).workflow.state;
    },
  };
}

test('workflow starts off, uses durable versioned commands, and never replays Start on restart', async (t) => {
  const f = await fixture(t);
  const initial = (await f.controller.snapshot()).workflow;
  assert.equal(initial.state, 'stopped');
  assert.equal(initial.remoteStatusStale, true);
  const id = await f.add();
  await new Promise((r) => setImmediate(r));
  assert.equal((await f.current(id)).status, 'queued');
  assert.equal(f.faux.state.callCount, 0);
  await assert.rejects(f.controller.command(command({ type: 'check-now' })), {
    code: 'workflow-stopped',
  });
  const start = command({ type: 'start-workflow' }, initial.version);
  const receipts = await Promise.all([f.controller.command(start), f.controller.command(start)]);
  assert.deepEqual(receipts[0], receipts[1]);
  await assert.rejects(f.controller.command(command({ type: 'stop-workflow' }, initial.version)), {
    code: 'stale-control-version',
  });
  await until(async () => (await f.current(id)).status === 'needs-attention');
  await f.restart();
  assert.equal(await f.state(), 'stopped');
  assert.deepEqual(await f.controller.command(start), receipts[0]);
  assert.equal(await f.state(), 'stopped');
  assert.equal(f.faux.state.callCount, 1);
  await assert.rejects(
    f.controller.command(command({ type: 'start-workflow' }, receipts[0].version!)),
    { code: 'stale-control-version' },
  );
});

test('Stop during a model response blocks the next tool and waits for model-helper drainage', async (t) => {
  const entered = gate(),
    release = gate(),
    draining = gate(),
    reaped = gate();
  t.after(() => {
    release.resolve();
    reaped.resolve();
  });
  let tools = 0;
  const faux = fauxProvider({ tokensPerSecond: 100000 });
  faux.setResponses([
    async () => {
      entered.resolve();
      await release.promise;
      return fauxAssistantMessage(fauxToolCall('probe', {}), { stopReason: 'toolUse' });
    },
    fauxAssistantMessage('done'),
  ]);
  const f = await fixture(t, [], {
    providerForCase: () => ({
      provider: faux.provider,
      modelId: faux.getModel().id,
      drainModel: async () => {
        draining.resolve();
        await reaped.promise;
      },
    }),
    probe: async () => {
      tools++;
      return 'forbidden';
    },
  });
  const id = await f.add();
  await f.global('start-workflow');
  await entered.promise;
  await f.global('stop-workflow');
  assert.equal(await f.state(), 'stopping');
  await assert.rejects(f.global('start-workflow'), { code: 'workflow-stopping' });
  release.resolve();
  await draining.promise;
  assert.equal(await f.state(), 'stopping');
  assert.equal(tools, 0);
  reaped.resolve();
  await until(async () => (await f.state()) === 'stopped');
  const stopped = await f.current(id);
  assert.equal(stopped.status, 'queued');
  assert.equal(stopped.accountedAt, null);
  assert.equal(stopped.attempt, 1);
  assert.equal(stopped.repairs, 0);
  assert.equal(faux.state.callCount, 1);
  assert.equal(tools, 0);
  await f.restart();
  assert.equal(await f.state(), 'stopped');
  assert.equal(faux.state.callCount, 1);
  await f.global('start-workflow');
  await until(async () => (await f.current(id)).status === 'needs-attention');
  assert.equal(faux.state.callCount, 2);
});

test('admitted tool saves its result; Stop preserves individual pause, queue and budgets', async (t) => {
  const entered = gate(),
    release = gate();
  t.after(() => release.resolve());
  let now = 1000;
  const f = await fixture(
    t,
    [
      fauxAssistantMessage(fauxToolCall('probe', {}), { stopReason: 'toolUse' }),
      fauxAssistantMessage('done'),
    ],
    {
      clock: () => now,
      probe: async () => {
        entered.resolve();
        await release.promise;
        return 'retained in-flight result';
      },
    },
  );
  const a = await f.add('a');
  const b = await f.add('b');
  await f.controller.command(command({ type: 'pause', caseId: b }));
  await f.global('start-workflow');
  await entered.promise;
  now += 25;
  await f.global('stop-workflow');
  assert.equal(await f.state(), 'stopping');
  await assert.rejects(
    f.controller.command(command({ type: 'continue', caseId: b }, (await f.current(b)).version)),
    { code: 'workflow-stopped' },
  );
  release.resolve();
  await until(async () => (await f.state()) === 'stopped');
  const aCase = await f.current(a);
  assert.equal(aCase.status, 'queued');
  assert.equal((await f.current(b)).status, 'paused');
  assert.equal(aCase.remainingMs, 600000 - 25);
  assert.equal(aCase.usedMs, 25);
  const view = (await f.controller.snapshot({ selected: a })).selected!;
  assert.ok(
    view.messages.some((m) => JSON.stringify(m.data).includes('retained in-flight result')),
  );
  now += 10000;
  await f.controller.command(
    command({ type: 'post-message', caseId: a, text: 'passive while stopped' }),
  );
  assert.equal((await f.current(a)).remainingMs, aCase.remainingMs);
  await f.global('start-workflow');
  await until(async () => (await f.current(a)).status === 'needs-attention');
  assert.equal((await f.current(b)).status, 'paused');
  await f.global('stop-workflow');
  await until(async () => (await f.state()) === 'stopped');
  await assert.rejects(
    f.controller.command(
      command({ type: 'retry', caseId: a, note: 'retry' }, (await f.current(a)).version),
    ),
    { code: 'workflow-stopped' },
  );
});

test('Stop gates remote polls and their follow-up intake while local history stays readable', async (t) => {
  const entered = gate(),
    release = gate();
  t.after(() => release.resolve());
  let polls = 0;
  const f = await fixture(t, [], {
    issues: async () => {
      polls++;
      entered.resolve();
      await release.promise;
      return [issue('remote')];
    },
  });
  await f.controller.poll();
  assert.equal(polls, 0);
  await f.global('start-workflow');
  const polling = f.controller.poll();
  await entered.promise;
  await f.global('stop-workflow');
  assert.equal(await f.state(), 'stopping');
  await f.controller.poll();
  assert.equal(polls, 1);
  assert.equal((await f.controller.snapshot()).workflow.remoteStatusStale, true);
  release.resolve();
  await polling;
  await until(async () => (await f.state()) === 'stopped');
  assert.equal((await f.controller.snapshot()).cases.length, 0);
  await f.global('start-workflow');
  await f.controller.poll();
  assert.equal(polls, 2);
  assert.equal((await f.controller.snapshot()).workflow.remoteStatusStale, false);
});

test('Stop interleaves a populated poll batch and rejects its queued follow-up admissions', async (t) => {
  let stop: Promise<unknown> | undefined;
  let f: Awaited<ReturnType<typeof fixture>>;
  let version = 0;
  f = await fixture(t, [], {
    issues: async () => [issue('first'), issue('must-not-be-admitted')],
    fault: (point) => {
      if (point === 'after-command-commit' && !stop)
        stop = f.controller.command(command({ type: 'stop-workflow' }, version));
    },
  });
  await f.global('start-workflow');
  version = (await f.controller.snapshot()).workflow.version;
  await f.controller.poll();
  await stop;
  await until(async () => (await f.state()) === 'stopped');
  assert.equal((await f.controller.snapshot()).cases.length, 1);
  assert.equal(f.faux.state.callCount, 0);
});

test('Stop cannot report Stopped or restart when model-helper cleanup rejects', async (t) => {
  const entered = gate(),
    release = gate();
  t.after(() => release.resolve());
  const faux = fauxProvider({ tokensPerSecond: 100000 });
  faux.setResponses([
    async () => {
      entered.resolve();
      await release.promise;
      return fauxAssistantMessage('done');
    },
  ]);
  const f = await fixture(t, [], {
    providerForCase: () => ({
      provider: faux.provider,
      modelId: faux.getModel().id,
      drainModel: async () => {
        throw new Error('cleanup failed');
      },
    }),
  });
  const id = await f.add();
  await f.global('start-workflow');
  await entered.promise;
  await f.global('stop-workflow');
  release.resolve();
  await until(async () => (await f.current(id)).status === 'needs-attention');
  f.expectCloseFailure('native-close-failed');
  // Let the runner's final cleanup attempt complete, not just its action receipt.
  await new Promise((r) => setTimeout(r, 25));
  assert.equal(await f.state(), 'stopping');
  await assert.rejects(f.global('start-workflow'), { code: 'workflow-stopping' });
});

for (const kind of ['model', 'poll'] as const)
  test(`Stop drains ${kind} within its original deadline, not a fresh allowance`, async (t) => {
    const entered = gate(),
      release = gate();
    t.after(() => release.resolve());
    let now = 1000;
    const wakes = new Set<() => void>();
    const f = await fixture(
      t,
      [
        async () => {
          entered.resolve();
          await release.promise;
          return fauxAssistantMessage('late');
        },
      ],
      {
        clock: () => now,
        allowanceMs: 100,
        actionWakeup: (_delay, callback) => {
          wakes.add(callback);
          return () => {
            wakes.delete(callback);
          };
        },
        issues: async (signal) => {
          entered.resolve();
          await new Promise<void>((resolve) =>
            signal.addEventListener('abort', () => resolve(), { once: true }),
          );
          signal.throwIfAborted();
          return [];
        },
      },
    );
    let id: string | undefined;
    if (kind === 'model') id = await f.add();
    await f.global('start-workflow');
    const polling = kind === 'poll' ? f.controller.poll().catch(() => {}) : undefined;
    await entered.promise;
    await f.global('stop-workflow');
    assert.equal(await f.state(), 'stopping');
    now += kind === 'poll' ? 60000 : 100;
    for (const wake of Array.from(wakes)) wake();
    await polling;
    await until(async () => (await f.state()) === 'stopped');
    if (id) {
      const c = await f.current(id);
      assert.equal(c.status, 'needs-attention');
      assert.equal(c.remainingMs, 0);
      assert.equal(c.usedMs, 100);
      assert.equal(f.faux.state.callCount, 1);
    }
  });

test('Stop wins queued dispatch races and duplicate/stale Stop cannot resume work', async (t) => {
  const f = await fixture(t);
  const id = await f.add();
  await f.global('start-workflow');
  const stop = command({ type: 'stop-workflow' }, (await f.controller.snapshot()).workflow.version);
  const receipt = await f.controller.command(stop);
  await new Promise((r) => setImmediate(r));
  assert.equal(await f.state(), 'stopped');
  assert.equal(f.faux.state.callCount, 0);
  assert.equal((await f.current(id)).status, 'queued');
  assert.deepEqual(await f.controller.command(stop), receipt);
  await assert.rejects(
    f.controller.command(command({ type: 'start-workflow' }, stop.expectedControlVersion)),
    { code: 'stale-control-version' },
  );
  assert.equal(f.faux.state.callCount, 0);
});
