import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { digest } from '../src/domain.ts';
import { GeneratedStageJournal } from '../src/generated-stage-journal.ts';
import { reconcileGeneratedStageDocker } from '../src/generated-stage-docker.ts';

const imageId = `sha256:${'d'.repeat(64)}`;
const containerId = 'e'.repeat(64);
const otherId = 'f'.repeat(64);

function fixture(t: test.TestContext, acquired = false) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const binding = {
    ownerId: randomUUID(),
    runId: randomUUID(),
    caseId: randomUUID(),
    actionId: randomUUID(),
    epoch: 1,
    revision: 'a'.repeat(40),
    manifestDigest: 'b'.repeat(64),
    configurationDigest: 'c'.repeat(64),
    admittedAt: 1000,
    deadline: 56000,
  };
  let guarded = true;
  const journal = GeneratedStageJournal.create(db, binding, {
    now: () => 1000,
    guard: () => {
      if (!guarded) throw Error('guard-refused');
    },
  });
  journal.begin('build', () => 55000);
  const image = journal.intent('build', 'image', () => 55000);
  journal.acquired('build', 'image', imageId);
  const container = journal.intent('build', 'container', () => 55000);
  if (acquired) journal.acquired('build', 'container', containerId);
  const recovered = () =>
    GeneratedStageJournal.reopen(db, binding, {
      guard: () => {
        if (!guarded) throw Error('guard-refused');
      },
    });
  const labels = image.labels;
  assert.equal(labels['eitri.generated.binding'], digest(binding));
  const objects: Record<string, Record<string, any>> = {
    [imageId]: { Id: imageId, Config: { Labels: { ...labels } }, RepoTags: [image.name] },
    [containerId]: {
      Id: containerId,
      Config: { Labels: { ...labels } },
      Name: `/${container.name}`,
      Image: imageId,
      State: {
        Status: 'exited',
        Running: false,
        Paused: false,
        Restarting: false,
        Dead: false,
        ExitCode: 0,
        OOMKilled: false,
        Error: '',
      },
    },
  };
  const calls: string[][] = [];
  let hook: ((args: string[]) => void | Promise<void>) | undefined;
  const client = async (args: string[], deadline: number) => {
    calls.push([...args]);
    assert.equal(deadline, 11000, 'all cleanup commands preserve one 10-second budget');
    await hook?.(args);
    const [kind, command] = args;
    if (command === 'ls') {
      const filters = args.filter((_, i) => args[i - 1] === '--filter');
      const found = Object.values(objects).filter((value) => {
        if ((kind === 'image') !== value.Id.startsWith('sha256:')) return false;
        return filters.every((filter) => {
          if (filter.startsWith('label=')) {
            const [key, expected] = filter.slice(6).split('=');
            return value.Config.Labels[key] === expected;
          }
          if (filter.startsWith('reference=')) return value.RepoTags.includes(filter.slice(10));
          if (filter.startsWith('name=')) return value.Name === filter.slice(6, -1);
          if (filter.startsWith('id=')) return value.Id === filter.slice(3);
          throw Error('unexpected-filter');
        });
      });
      return Buffer.from(found.map((v) => v.Id).join('\n'));
    }
    if (command === 'inspect') return Buffer.from(JSON.stringify([objects[args[2]]]));
    if (command === 'rm') {
      assert.equal(args.at(-1), kind === 'image' ? imageId : containerId);
      if (kind === 'image') assert.ok(!objects[containerId], 'container removed first');
      delete objects[args.at(-1)!];
      return Buffer.from(args.at(-1)!);
    }
    throw Error('unexpected-command');
  };
  return {
    journal,
    recovered,
    objects,
    calls,
    client,
    options: { client, now: () => 1000 },
    revoke: () => {
      guarded = false;
    },
    hook: (value: typeof hook) => {
      hook = value;
    },
  };
}

test('recovery reconciles uncertain acquisition, observed exit and label-owned removal by immutable IDs', async (t) => {
  const f = fixture(t);
  const journal = f.recovered();
  const result = await reconcileGeneratedStageDocker(journal, f.options);
  assert.deepEqual(result, {
    kind: 'generated-stage-cleanup-only',
    resources: 'removed',
    cache: 'retained',
  });
  const stage = journal.snapshot().stages[0];
  assert.deepEqual(stage.exit, { exitCode: 0, oomKilled: false });
  assert.deepEqual(stage.container, { state: 'removed', id: containerId });
  assert.deepEqual(stage.image, { state: 'removed', id: imageId });
  assert.equal(stage.drained, true);
  assert.ok(
    f.calls.every(
      (args) => !args.some((arg) => ['start', 'build', 'create', 'prune'].includes(arg)),
    ),
  );
  assert.throws(() => journal.begin('observer', () => 55000), /stage-recovery-only/);
  const again = await reconcileGeneratedStageDocker(journal, f.options);
  assert.deepEqual(again, result);
});

test('a previously drained journal must recheck absence and refuse a reappeared resource', async (t) => {
  const f = fixture(t);
  const container = structuredClone(f.objects[containerId]);
  const journal = f.recovered();
  await reconcileGeneratedStageDocker(journal, f.options);
  const before = journal.snapshot();
  const calls = f.calls.length;
  f.objects[containerId] = container;
  await assert.rejects(
    reconcileGeneratedStageDocker(journal, f.options),
    /stage-docker-unexpected-resource/,
  );
  assert.deepEqual(journal.snapshot(), before);
  assert.ok(!f.calls.slice(calls).some((args) => args[1] === 'rm'));
});

test('known IDs remain visible when both labels and names change', async (t) => {
  const f = fixture(t, true);
  f.objects[containerId].Config.Labels = {};
  f.objects[containerId].Name = '/not-ours';
  await assert.rejects(
    reconcileGeneratedStageDocker(f.recovered(), f.options),
    /stage-docker-ownership/,
  );
  assert.ok(!f.calls.some((args) => args[1] === 'rm'));
});

test('live journals and concurrent reconciliation cannot dispatch cleanup', async (t) => {
  const f = fixture(t);
  await assert.rejects(
    reconcileGeneratedStageDocker(f.journal, f.options),
    /stage-recovery-required/,
  );
  assert.equal(f.calls.length, 0);
  const journal = f.recovered();
  let release!: () => void;
  f.hook(
    () =>
      new Promise<void>((resolve) => {
        release = resolve;
      }),
  );
  const pending = reconcileGeneratedStageDocker(journal, f.options);
  await assert.rejects(reconcileGeneratedStageDocker(journal, f.options), /stage-docker-busy/);
  f.hook(undefined);
  release();
  await pending;
});

test('wrong labels, names, image ancestry and shared image tags refuse without deleting', async (t) => {
  for (const corrupt of [
    (f: ReturnType<typeof fixture>) => {
      f.objects[containerId].Config.Labels['eitri.generated.owner'] = randomUUID();
    },
    (f: ReturnType<typeof fixture>) => {
      f.objects[containerId].Name += '-other';
    },
    (f: ReturnType<typeof fixture>) => {
      f.objects[containerId].Image = `sha256:${otherId}`;
    },
    (f: ReturnType<typeof fixture>) => {
      f.objects[imageId].RepoTags.push('shared:v1');
    },
  ]) {
    const f = fixture(t);
    corrupt(f);
    await assert.rejects(
      reconcileGeneratedStageDocker(f.recovered(), f.options),
      /stage-docker-ownership/,
    );
    assert.ok(f.objects[imageId]);
    if (f.objects[containerId]) assert.ok(!f.calls.some((args) => args[1] === 'rm'));
  }
});

test('wrong recorded IDs and duplicate label matches cannot be adopted', async (t) => {
  for (const duplicate of [false, true]) {
    const f = fixture(t, true);
    f.objects[otherId] = structuredClone(f.objects[containerId]);
    f.objects[otherId].Id = otherId;
    if (!duplicate) delete f.objects[containerId];
    await assert.rejects(
      reconcileGeneratedStageDocker(f.recovered(), f.options),
      /stage-docker-identity/,
    );
    assert.ok(!f.calls.some((args) => args[1] === 'rm'));
  }
});

test('missing pending acquisition is unresolved, never absence or permission to remove its image', async (t) => {
  const f = fixture(t);
  delete f.objects[containerId];
  const journal = f.recovered();
  const before = journal.snapshot();
  assert.deepEqual(await reconcileGeneratedStageDocker(journal, f.options), {
    kind: 'generated-stage-cleanup-only',
    resources: 'unresolved',
    cache: 'retained',
  });
  assert.deepEqual(journal.snapshot(), before);
  assert.ok(!f.calls.some((args) => args[1] === 'rm'));
});

test('confirmed missing acquired resources are removed without inventing an exit', async (t) => {
  const f = fixture(t, true);
  delete f.objects[containerId];
  const journal = f.recovered();
  assert.equal((await reconcileGeneratedStageDocker(journal, f.options)).resources, 'removed');
  assert.equal(journal.snapshot().stages[0].exit, null);
  assert.equal(journal.snapshot().stages[0].drained, false);
});

test('running-container force removal is cleanup, not successful execution; synthetic OOM flags stay explicit', async (t) => {
  for (const running of [true, false]) {
    const f = fixture(t);
    Object.assign(
      f.objects[containerId].State,
      running ? { Status: 'running', Running: true } : { ExitCode: 137, OOMKilled: true },
    );
    const journal = f.recovered();
    await reconcileGeneratedStageDocker(journal, f.options);
    assert.deepEqual(
      journal.snapshot().stages[0].exit,
      running ? null : { exitCode: 137, oomKilled: true },
    );
    assert.equal(journal.snapshot().stages[0].drained, !running);
  }
});

test('invalid inspection, inconsistent exits and command failures never become removal facts', async (t) => {
  for (const mode of [
    'bad-json',
    'bad-id',
    'exit-mismatch',
    'daemon-error',
    'overflow',
    'still-present',
  ]) {
    const f = fixture(t, true);
    const journal = f.recovered();
    if (mode === 'exit-mismatch') journal.exited('build', { exitCode: 7, oomKilled: false });
    if (mode === 'bad-id') f.objects[containerId].Id = '--host=evil';
    const client = async (args: string[], deadline: number) => {
      if (mode === 'daemon-error') throw Error('daemon-unavailable');
      if (mode === 'bad-json' && args[1] === 'inspect') return Buffer.from('{}');
      if (mode === 'overflow') return Buffer.alloc(192 * 1024 + 1);
      if (mode === 'still-present' && args[1] === 'rm') return Buffer.from('claimed removal');
      return f.client(args, deadline);
    };
    await assert.rejects(reconcileGeneratedStageDocker(journal, { ...f.options, client }));
    assert.notEqual(journal.snapshot().stages[0].container.state, 'removed', mode);
    assert.ok(f.objects[imageId], mode);
  }
});

test('lost removal response remains uncertain until a new independent absence check', async (t) => {
  const f = fixture(t, true);
  const journal = f.recovered();
  const client = async (args: string[], deadline: number) => {
    const result = await f.client(args, deadline);
    if (args[1] === 'rm') throw Error('response-lost');
    return result;
  };
  await assert.rejects(
    reconcileGeneratedStageDocker(journal, { ...f.options, client }),
    /response-lost/,
  );
  assert.equal(journal.snapshot().stages[0].container.state, 'acquired');
  assert.ok(!f.objects[containerId]);
  await reconcileGeneratedStageDocker(journal, f.options);
  assert.equal(journal.snapshot().stages[0].drained, true);
});

test('aggregate cleanup timeout and guard failure prevent subsequent commands and facts', async (t) => {
  const f = fixture(t);
  const journal = f.recovered();
  let now = 1000;
  const client = async (args: string[], deadline: number) => {
    const result = await f.client(args, deadline);
    now = deadline;
    return result;
  };
  await assert.rejects(
    reconcileGeneratedStageDocker(journal, { client, now: () => now }),
    /stage-docker-deadline/,
  );
  assert.equal(f.calls.length, 1);
  assert.equal(journal.snapshot().stages[0].container.state, 'intent');
  const second = fixture(t);
  const recovered = second.recovered();
  const guardedClient = async (args: string[], deadline: number) => {
    const result = await second.client(args, deadline);
    second.revoke();
    return result;
  };
  await assert.rejects(
    reconcileGeneratedStageDocker(recovered, { ...second.options, client: guardedClient }),
    /guard-refused/,
  );
  assert.equal(second.calls.length, 1);
  assert.ok(second.objects[containerId]);
  assert.ok(second.objects[imageId]);
});
