import assert from 'node:assert/strict';
import test from 'node:test';
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { GeneratedArtifactReceiver } from '../../src/generated-artifact-transfer.ts';
import { readFixturePolicy } from '../../scripts/profile-reconciliation/engine.mjs';

if (process.env.EITRI_GENERATED_TRANSFER_DOCKER !== '1')
  throw new Error(
    'Requires EITRI_GENERATED_TRANSFER_DOCKER=1; actual Docker, no skips or substitutes.',
  );

const image = 'sha256:57911b2d47725e1d19e25203b82d7c90a3160da1815f78a9c66b42a89dd1ddff';
const label = 'eitri.generated-transfer.probe';
// Reviewed synthetic producer only. No supplied candidate, argv, host mount or archive extraction.
const producer = String.raw`
  const fs = require('node:fs');
  const mode = process.argv[1];
  const emit = (path, bytes) => {
    process.stdout.write(JSON.stringify({path, size: bytes.length}) + '\n');
    process.stdout.write(bytes);
    process.stdout.write('\n');
  };
  fs.writeFileSync('/tmp/index.html', '<script src="assets/index.js"></script>');
  fs.writeFileSync('/tmp/index.js', 'console.log("artifact, not host code");');
  if (mode === 'traversal') emit('../escape', Buffer.from('x'));
  else if (mode === 'duplicate') { emit('a', Buffer.from('x')); emit('A', Buffer.from('y')); }
  else if (mode === 'metadata') process.stdout.write('{"path":"a","size":1,"type":"symlink"}\nx\n');
  else if (mode === 'oversize') process.stdout.write('{"path":"a","size":8388609}\n');
  else {
    emit('index.html', fs.readFileSync('/tmp/index.html'));
    emit('assets/index.js', fs.readFileSync('/tmp/index.js'));
  }
  if (mode !== 'truncated') process.stdout.write('{"end":true}\n');
  if (mode === 'failed') process.exitCode = 9;
  if (mode === 'lingering') setInterval(() => fs.writeFileSync('/tmp/index.js', 'late'), 10);
`;

test(
  'live tmpfs handoff yields inert bytes only after exit and owned cleanup; attacks fail closed',
  { timeout: 70000 },
  async (t) => {
    const owner = randomUUID();
    const root = await mkdtemp(join(tmpdir(), 'eitri-generated-transfer-'));
    const names = new Set<string>();
    const deadline = Date.now() + 55000;
    const docker = (args: string[], cleanup = false) =>
      execFileSync('docker', ['--context', 'orbstack', ...args], {
        encoding: 'utf8',
        timeout: cleanup ? 10000 : Math.max(1, deadline - Date.now()),
        maxBuffer: 192 * 1024,
      }).trim();
    const inspect = (name: string) => JSON.parse(docker(['inspect', name], true))[0];
    const remove = (name: string) => {
      const current = inspect(name);
      assert.equal(current.Config.Labels[label], owner, 'never remove a foreign resource');
      docker(['rm', '-f', name], true);
      names.delete(name);
    };
    t.after(() => rm(root, { recursive: true, force: true }));
    t.after(() => {
      for (const name of names) remove(name);
    });
    const version = JSON.parse(docker(['version', '--format', '{{json .Server}}']));
    const policy = await readFixturePolicy(version);
    const seccomp = join(root, 'seccomp.json');
    await writeFile(seccomp, policy.policy, { mode: 0o600 });
    const base = JSON.parse(docker(['image', 'inspect', image]))[0];
    assert.equal(base.Id, image);
    assert.equal(base.Architecture, 'arm64');
    assert.equal(base.Os, 'linux');
    assert.ok(!base.Config.OnBuild?.length);

    const run = async (mode: string) => {
      const name = `eitri-transfer-${randomUUID()}`;
      const receiver = new GeneratedArtifactReceiver();
      names.add(name); // Own the name before acquisition; after-hook covers assertion failures.
      docker([
        'create',
        '--name',
        name,
        '--label',
        `${label}=${owner}`,
        '--platform',
        'linux/arm64',
        '--user',
        '1001:1001',
        '--read-only',
        '--network',
        'none',
        '--cap-drop',
        'ALL',
        '--security-opt',
        'no-new-privileges',
        '--security-opt',
        `seccomp=${seccomp}`,
        '--cpus',
        '2',
        '--memory',
        '4g',
        '--memory-swap',
        '4g',
        '--pids-limit',
        '256',
        '--ipc',
        'private',
        '--shm-size',
        '256m',
        '--tmpfs',
        '/tmp:rw,exec,nosuid,size=256m,uid=1001,gid=1001',
        '--ulimit',
        'core=0',
        '--stop-timeout',
        '2',
        '--entrypoint',
        '/usr/local/bin/node',
        image,
        '-e',
        producer,
        mode,
      ]);
      try {
        const initial = inspect(name);
        assert.equal(initial.Image, image);
        assert.equal(initial.Config.Labels[label], owner);
        assert.equal(initial.Config.User, '1001:1001');
        assert.deepEqual(initial.Mounts, []);
        assert.equal(initial.HostConfig.ReadonlyRootfs, true);
        assert.equal(initial.HostConfig.NetworkMode, 'none');
        assert.deepEqual(initial.HostConfig.CapDrop, ['ALL']);
        assert.equal(initial.HostConfig.Privileged, false);
        assert.equal(initial.HostConfig.PidMode, '');
        assert.equal(initial.HostConfig.IpcMode, 'private');
        assert.equal(initial.HostConfig.Memory, 4 * 1024 ** 3);
        assert.equal(initial.HostConfig.MemorySwap, 4 * 1024 ** 3);
        assert.equal(initial.HostConfig.NanoCpus, 2e9);
        assert.equal(initial.HostConfig.PidsLimit, 256);
        assert.equal(initial.HostConfig.ShmSize, 256 * 1024 ** 2);
        let failure: Error | undefined;
        let diagnostics = 0;
        const child = spawn('docker', ['--context', 'orbstack', 'start', '-a', name], {
          stdio: ['ignore', 'pipe', 'pipe'],
        });
        const stop = (error: Error) => {
          failure ??= error;
          child.kill('SIGKILL');
        };
        child.stdout.on('data', (chunk: Buffer) => {
          if (!failure)
            try {
              receiver.push(chunk);
            } catch {
              stop(new Error('frame-refused'));
            }
        });
        child.stderr.on('data', (chunk: Buffer) => {
          diagnostics += chunk.length;
          if (diagnostics > 192 * 1024) stop(new Error('diagnostic-overflow'));
        });
        const timer = setTimeout(
          () => stop(new Error('producer-deadline')),
          Math.min(mode === 'lingering' ? 1000 : 55000, Math.max(1, deadline - Date.now())),
        );
        try {
          const exit = await new Promise<number | null>((resolve, reject) => {
            child.once('error', reject);
            child.once('close', resolve);
          });
          if (failure) throw failure;
          assert.equal(exit, 0, 'transport/process exit must succeed');
          const final = inspect(name);
          assert.equal(final.Config.Labels[label], owner);
          assert.equal(final.State.Status, 'exited');
          assert.equal(final.State.ExitCode, 0);
          assert.equal(final.State.OOMKilled, false);
          assert.equal(final.State.Error, '');
        } finally {
          clearTimeout(timer);
        }
        // Never expose a syntactically complete stream from a live/failed/uncleaned producer.
        remove(name);
        return receiver.finish();
      } finally {
        if (names.has(name)) remove(name);
      }
    };
    const valid = await run('valid');
    assert.equal(valid.kind, 'artifact-data-only');
    assert.deepEqual(
      valid.files.map((f) => [f.path, f.bytes.toString()]),
      [
        ['assets/index.js', 'console.log("artifact, not host code");'],
        ['index.html', '<script src="assets/index.js"></script>'],
      ],
    );
    for (const mode of ['traversal', 'duplicate', 'metadata', 'oversize'])
      await assert.rejects(run(mode), /frame-refused/, mode);
    await assert.rejects(run('truncated'), /invalid-generated-artifact-transfer/);
    await assert.rejects(run('failed'), /transport\/process exit must succeed/);
    await assert.rejects(run('lingering'), /producer-deadline/);
    assert.equal(docker(['ps', '-aq', '--filter', `label=${label}=${owner}`], true), '');
    assert.ok(Date.now() < deadline, 'all sequential probes share one 55-second envelope');
    t.diagnostic(
      '8 actual Docker producers; no generated dispatch, observer, build provenance or crash/reopen claim.',
    );
  },
);
