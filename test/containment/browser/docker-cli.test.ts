import test from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { dockerCli } from '../../../src/containment/browser/index.ts';
import type { DockerRequest } from '../../../src/containment/browser/index.ts';

// A fake `docker` executable: the second Docker argument picks the behaviour, the third is a size.
const script = String.raw`
const [, mode, size] = process.argv.slice(4);
const chunks = [];
if (mode === 'echo') {
  for await (const chunk of process.stdin) chunks.push(chunk);
  process.stdout.write(JSON.stringify({
    argv: process.argv.slice(2),
    env: process.env,
    input: Buffer.concat(chunks).toString(),
  }));
  process.stderr.write('warning');
} else if (mode === 'status') process.exitCode = 3;
else if (mode === 'hang') setInterval(() => {}, 1000);
else if (mode === 'stdout') process.stdout.write('x'.repeat(Number(size)));
else if (mode === 'stderr') process.stderr.write('x'.repeat(Number(size)));
else if (mode === 'signal') process.kill(process.pid, 'SIGKILL');
`;

async function executable(t: TestContext) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'eitri-docker-cli-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const path = join(root, 'docker');
  await writeFile(path, `#!${process.execPath}\n${script}`);
  await chmod(path, 0o700);
  return path;
}
const request = (args: string[], extra: Partial<DockerRequest> = {}): DockerRequest => ({
  args,
  deadline: Date.now() + 10_000,
  stdoutLimit: 1024,
  stderrLimit: 1024,
  ...extra,
});

test('the CLI adapter runs the fixed OrbStack context with only PATH and HOME', async (t) => {
  const docker = dockerCli(await executable(t));
  process.env.EITRI_DOCKER_CLI_SENTINEL = 'secret';
  t.after(() => delete process.env.EITRI_DOCKER_CLI_SENTINEL);
  const result = await docker(
    request(['container', 'echo', '--name', 'x'], {
      input: Buffer.from('context'),
      stdoutLimit: 1024 ** 2,
    }),
  );
  assert.deepEqual(result.kind === 'lost' ? result : result.kind, 'exited');
  if (result.kind !== 'exited') return;
  assert.equal(result.status, 0);
  assert.equal(result.stderr.toString(), 'warning');
  const seen = JSON.parse(result.stdout.toString());
  assert.deepEqual(seen.argv, ['--context', 'orbstack', 'container', 'echo', '--name', 'x']);
  assert.equal(seen.input, 'context');
  // macOS adds its text-encoding variable to every process; nothing else may be inherited.
  delete seen.env.__CF_USER_TEXT_ENCODING;
  assert.deepEqual(seen.env, { PATH: process.env.PATH, HOME: process.env.HOME });
});

test('the CLI adapter reports a non-zero exit status as exited', async (t) => {
  const result = await dockerCli(await executable(t))(request(['x', 'status']));
  assert.deepEqual(result, {
    kind: 'exited',
    status: 3,
    stdout: Buffer.alloc(0),
    stderr: Buffer.alloc(0),
  });
});

test('the CLI adapter turns its deadline into client-timeout', async (t) => {
  const docker = dockerCli(await executable(t));
  const started = Date.now();
  assert.deepEqual(await docker(request(['x', 'hang'], { deadline: Date.now() + 300 })), {
    kind: 'lost',
    code: 'client-timeout',
  });
  assert.ok(Date.now() - started < 5_000);
  assert.deepEqual(await docker(request(['x', 'echo'], { deadline: Date.now() })), {
    kind: 'lost',
    code: 'client-timeout',
  });
});

test('the CLI adapter stops at once when the deadline passes while it spawns', async (t) => {
  const docker = dockerCli(await executable(t));
  const deadline = Date.now() + 60_000;
  let reads = 0;
  // The pre-spawn check still sees time left; the first read after spawning is at the deadline.
  t.mock.method(Date, 'now', () => (++reads === 1 ? deadline - 1 : deadline));
  const started = performance.now();
  assert.deepEqual(await docker(request(['x', 'hang'], { deadline })), {
    kind: 'lost',
    code: 'client-timeout',
  });
  assert.ok(performance.now() - started < 5_000);
});

test('the CLI adapter turns an abort into client-aborted', async (t) => {
  const docker = dockerCli(await executable(t));
  const controller = new AbortController();
  const pending = docker(request(['x', 'hang'], { signal: controller.signal }));
  setTimeout(() => controller.abort(), 200);
  assert.deepEqual(await pending, { kind: 'lost', code: 'client-aborted' });
  assert.deepEqual(await docker(request(['x', 'echo'], { signal: controller.signal })), {
    kind: 'lost',
    code: 'client-aborted',
  });
});

test('the CLI adapter turns stdout or stderr overflow into client-overflow', async (t) => {
  const docker = dockerCli(await executable(t));
  const within = await docker(request(['x', 'stdout', '1024']));
  assert.equal(within.kind === 'exited' && within.stdout.length, 1024);
  assert.deepEqual(await docker(request(['x', 'stdout', '1025'])), {
    kind: 'lost',
    code: 'client-overflow',
  });
  assert.deepEqual(await docker(request(['x', 'stderr', '1025'])), {
    kind: 'lost',
    code: 'client-overflow',
  });
});

test('the CLI adapter turns spawn errors and signal exits into client-error', async (t) => {
  const path = await executable(t);
  assert.deepEqual(await dockerCli(`${path}-missing`)(request(['version'])), {
    kind: 'lost',
    code: 'client-error',
  });
  assert.deepEqual(await dockerCli(path)(request(['x', 'signal'])), {
    kind: 'lost',
    code: 'client-error',
  });
});
