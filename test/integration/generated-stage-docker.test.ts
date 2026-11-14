import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { openGeneratedStageJournal } from '../../src/generated-stage-files.ts';
import { reconcileGeneratedStageDocker } from '../../src/generated-stage-docker.ts';

if (process.env.EITRI_GENERATED_STAGE_DOCKER !== '1')
  throw Error('Requires EITRI_GENERATED_STAGE_DOCKER=1; actual Docker, no skips.');

const dependencies = 'sha256:cde9827f782cbcd81a74ccefa4c5fef521546724c83ca7da2da8dcdc5c408a5f';
const docker = (args: string[]) =>
  execFileSync('docker', ['--context', 'orbstack', ...args], {
    encoding: 'utf8',
    timeout: 10000,
    maxBuffer: 192 * 1024,
    env: { PATH: process.env.PATH, HOME: process.env.HOME },
  }).trim();
const inspect = (kind: string, reference: string) =>
  JSON.parse(docker([kind, 'inspect', reference]))[0];

test(
  'private recovered journals reconcile actual owned Docker resources, without launch/evidence admission',
  { timeout: 60000 },
  async (t) => {
    const base = inspect('image', 'eitri-application-dependencies:v1');
    assert.equal(base.Id, dependencies);
    assert.equal(base.Architecture, 'arm64');
    assert.equal(base.Os, 'linux');
    assert.ok(!base.Config.OnBuild?.length);
    const root = await realpath(await mkdtemp(join(tmpdir(), 'eitri-stage-docker-')));
    t.after(() => rm(root, { recursive: true, force: true }));
    for (const mode of [
      'image-intent',
      'container-intent',
      'container-acquired',
      'running',
      'missing-intent',
    ]) {
      await t.test(mode, async (t) => {
        const directory = join(root, mode);
        await mkdir(directory, { mode: 0o700 });
        const journalDirectory = join(directory, 'journal');
        await mkdir(journalDirectory, { mode: 0o700 });
        const admittedAt = Date.now();
        const binding = {
          ownerId: randomUUID(),
          runId: randomUUID(),
          caseId: randomUUID(),
          actionId: randomUUID(),
          epoch: 0,
          revision: 'a'.repeat(40),
          manifestDigest: 'b'.repeat(64),
          configurationDigest: 'c'.repeat(64),
          admittedAt,
          deadline: admittedAt + 55000,
        };
        const handle = openGeneratedStageJournal(journalDirectory, binding, 'create');
        t.after(() => handle.close());
        const journal = handle.journal;
        journal.begin('build', () => 55000);
        const image = journal.intent('build', 'image', () => 55000);
        const filter = `label=eitri.generated.run=${binding.runId}`;
        t.after(() => {
          for (const kind of ['container', 'image'] as const) {
            const ids = docker([kind, 'ls', '--all', '--no-trunc', '--quiet', '--filter', filter]);
            for (const id of new Set(ids.split('\n').filter(Boolean))) {
              const actual = inspect(kind, id);
              for (const [key, value] of Object.entries(image.labels))
                assert.equal(actual.Config.Labels[key], value);
              assert.notEqual(actual.Id, dependencies);
              docker(kind === 'image' ? ['image', 'rm', id] : ['container', 'rm', '--force', id]);
            }
            assert.equal(docker([kind, 'ls', '--all', '--quiet', '--filter', filter]), '');
          }
        });
        const context = join(directory, 'context');
        await mkdir(context, { mode: 0o700 });
        await writeFile(
          join(context, 'Dockerfile'),
          `FROM eitri-application-dependencies:v1\nENTRYPOINT ["/usr/local/bin/node"]\n`,
          { mode: 0o600 },
        );
        docker([
          'build',
          '--pull=false',
          '--network=none',
          '--platform=linux/arm64',
          ...Object.entries(image.labels).flatMap(([key, value]) => ['--label', `${key}=${value}`]),
          '--tag',
          image.name,
          context,
        ]);
        const imageId = inspect('image', image.name).Id;
        assert.notEqual(imageId, dependencies);
        if (mode !== 'image-intent') {
          journal.acquired('build', 'image', imageId);
          const container = journal.intent('build', 'container', () => 55000);
          if (mode !== 'missing-intent') {
            const id = docker([
              'create',
              '--name',
              container.name,
              ...Object.entries(container.labels).flatMap(([key, value]) => [
                '--label',
                `${key}=${value}`,
              ]),
              '--user',
              '1001:1001',
              '--read-only',
              '--network=none',
              '--cap-drop=ALL',
              '--security-opt=no-new-privileges',
              '--pids-limit=32',
              '--memory=128m',
              '--memory-swap=128m',
              '--cpus=1',
              '--ipc=private',
              '--stop-timeout=1',
              imageId,
              '-e',
              mode === 'running' ? 'setInterval(()=>{},1000)' : 'process.exit(7)',
            ]);
            docker(['start', id]);
            if (mode !== 'running') assert.equal(docker(['wait', id]), '7');
            if (mode === 'container-acquired') journal.acquired('build', 'container', id);
            if (mode === 'running') assert.equal(inspect('container', id).State.Running, true);
          }
        }
        const before = journal.snapshot();
        handle.close();
        const recovered = openGeneratedStageJournal(journalDirectory, binding, 'recover');
        t.after(() => recovered.close());
        assert.deepEqual(recovered.journal.snapshot(), { ...before, recovering: true });
        const cleanup = await reconcileGeneratedStageDocker(recovered.journal);
        assert.equal(cleanup.kind, 'generated-stage-cleanup-only');
        assert.equal(cleanup.cache, 'retained');
        const stage = recovered.journal.snapshot().stages[0];
        if (mode === 'missing-intent') {
          assert.equal(cleanup.resources, 'unresolved');
          assert.deepEqual(recovered.journal.snapshot(), { ...before, recovering: true });
          assert.equal(inspect('image', imageId).Id, imageId);
        } else {
          assert.equal(cleanup.resources, 'removed');
          assert.equal(stage.image.state, 'removed');
          assert.equal(docker(['container', 'ls', '--all', '--quiet', '--filter', filter]), '');
          assert.equal(docker(['image', 'ls', '--all', '--quiet', '--filter', filter]), '');
          assert.deepEqual(
            stage.exit,
            ['image-intent', 'running'].includes(mode) ? null : { exitCode: 7, oomKilled: false },
          );
          assert.equal(stage.drained, ['container-intent', 'container-acquired'].includes(mode));
        }
        assert.throws(
          () => recovered.journal.begin('observer', () => 55000),
          /stage-recovery-only/,
        );
      });
    }
    assert.equal(inspect('image', 'eitri-application-dependencies:v1').Id, base.Id);
    t.diagnostic(
      'Actual label/ID-checked acquisition reconciliation and removal only. No candidate, hosted operation, dependency refresh, lifecycle fault acceptance or generated admission.',
    );
  },
);
