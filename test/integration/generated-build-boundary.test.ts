import assert from 'node:assert/strict';
import test from 'node:test';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { captureFixtureApplicationInput } from '../../src/fixture-profile-name.ts';
import { inspectGeneratedCandidateInput } from '../../src/generated-candidate-policy.ts';
import { applicationVariant } from '../../scripts/profile-reconciliation/application.mjs';
import { readFixturePolicy } from '../../scripts/profile-reconciliation/engine.mjs';
import { checksum } from '../../src/artifacts.ts';
import {
  WorkspaceStore,
  caseId,
  repositoryId,
  requestId,
  virtualPath,
} from '../../src/workspace.ts';
import { generatedBuildProbe } from '../helpers/generated-build-probe.ts';

if (
  process.env.EITRI_GENERATED_BUILD_DOCKER !== '1' ||
  !process.env.EITRI_APPLICATION_FIXTURE_DIRECTORY
)
  throw new Error(
    'Requires EITRI_GENERATED_BUILD_DOCKER=1 and EITRI_APPLICATION_FIXTURE_DIRECTORY; actual Docker, no skips or substitutes.',
  );

const dependencies = 'sha256:cde9827f782cbcd81a74ccefa4c5fef521546724c83ca7da2da8dcdc5c408a5f';
const label = 'eitri.generated-build.probe';
// A reviewed diagnostic recipe, NOT an authoritative builder or evidence receipt.
// Do not reuse its report for admission: the attacks demonstrate Node authority in this process.
const driver = String.raw`
import assert from 'node:assert/strict';
import { readFileSync, existsSync, lstatSync } from 'node:fs';
import { createHash } from 'node:crypto';
assert.equal(process.cwd(), '/home/pwuser/snapshot');
assert.equal(process.getuid(), 1001);
assert.equal(process.version, 'v26.5.0');
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const manifest = JSON.parse(readFileSync('/opt/frozen-manifest.json'));
for (const file of manifest) {
  const path = '/home/pwuser/snapshot/' + file.path;
  const stat = lstatSync(path);
  assert.ok(stat.isFile() && stat.nlink === 1 && !(stat.mode & 0o222));
  const bytes = readFileSync(path);
  assert.equal(bytes.length, file.size);
  assert.equal(hash(bytes), file.sha256);
}
const pins = {
  'vite/dist/node/index.js': 'f109fff88512ed5cf39503b7a4b2a1de1c95bff333cb1d3635454558e3bfefc7',
  'vite/dist/node/chunks/node.js': 'dab5039168ce4526f98058d84e31bf79eeed8eba558a9a27db570df893326364',
  'vite/dist/node/chunks/build.js': '87e95ae2d7bfdf02d1965eacbad333933cebed8361676b3dac7016883ba0b1ad',
  'vite/dist/node/chunks/postcss-import.js': '22b6144b0fbdfbad8952b6fe49d62a156494c0348cb0e9e68cb55b5a3797a792',
  '@vitejs/plugin-react/dist/index.js': 'ef1c54fcb1f85f26688a807f32099ff7cd49027791f0d9d8b9b4baebf0fb87c2',
  'vitest/dist/config.js': '6e33bf4152c4dbfc7beabdb103e9fde638a90f2512e0c967661d67e5c3f1da0e'
};
for (const [path, expected] of Object.entries(pins))
  assert.equal(hash(readFileSync('/home/pwuser/node_modules/' + path)), expected);
const { build } = await import('/home/pwuser/node_modules/vite/dist/node/index.js');
await build({
  root: process.cwd(), configFile: process.cwd() + '/vite.config.js', configLoader: 'native',
  cacheDir: '/tmp/vite-cache', envFile: false, logLevel: 'silent',
  build: { outDir: '/tmp/dist', emptyOutDir: true }
});
assert.ok(existsSync('/tmp/dist/index.html'));
console.log(JSON.stringify({
  kind: 'untrusted-build-diagnostic-only',
  inputDigest: hash(JSON.stringify(manifest)),
  glob: existsSync('/tmp/eitri-build-glob'),
  worker: existsSync('/tmp/eitri-build-worker'),
  auditedFiles: Object.keys(pins).length
}));
`;

test(
  'pinned build boundary stays blocked: worker options execute in builder Node authority',
  { timeout: 70000 },
  async (t) => {
    const original = await captureFixtureApplicationInput(
      process.env.EITRI_APPLICATION_FIXTURE_DIRECTORY!,
    );
    t.after(async () =>
      assert.equal(
        (await captureFixtureApplicationInput(process.env.EITRI_APPLICATION_FIXTURE_DIRECTORY!))
          .captureDigest,
        original.captureDigest,
      ),
    );
    const root = await realpath(await mkdtemp(join(tmpdir(), 'eitri-generated-build-')));
    t.after(() => rm(root, { recursive: true, force: true }));
    await mkdir(join(root, 'workspaces'), { mode: 0o700 });
    const store = await WorkspaceStore.open({
      directory: join(root, 'workspaces'),
      regressionDirectory: virtualPath('regression'),
    });
    t.after(() => store.close());
    const owner = randomUUID();
    const deadline = Date.now() + 55000;
    const docker = (args: string[], cleanup = false) =>
      execFileSync('docker', ['--context', 'orbstack', ...args], {
        encoding: 'utf8',
        timeout: cleanup ? 10000 : Math.max(1, deadline - Date.now()),
        maxBuffer: 192 * 1024,
      }).trim();
    const inspect = (kind: 'container' | 'image', name: string) =>
      JSON.parse(docker([kind, 'inspect', name], true))[0];
    const cleanup = () => {
      for (const kind of ['container', 'image'] as const) {
        const ids = docker(
          kind === 'container'
            ? ['ps', '-aq', '--filter', `label=${label}=${owner}`]
            : ['image', 'ls', '-q', '--filter', `label=${label}=${owner}`],
          true,
        );
        for (const id of new Set(ids.split('\n').filter(Boolean))) {
          assert.equal(inspect(kind, id).Config.Labels[label], owner);
          docker(kind === 'container' ? ['rm', '-f', id] : ['image', 'rm', id], true);
        }
      }
    };
    t.after(cleanup);
    const policy = await readFixturePolicy(
      JSON.parse(docker(['version', '--format', '{{json .Server}}'])),
    );
    const seccomp = join(root, 'seccomp.json');
    await writeFile(seccomp, policy.policy, { mode: 0o600 });
    const base = inspect('image', 'eitri-application-dependencies:v1');
    assert.equal(base.Id, dependencies);
    assert.equal(base.Architecture, 'arm64');
    assert.equal(base.Os, 'linux');
    assert.ok(!base.Config.OnBuild?.length);
    assert.deepEqual(base.Config.Entrypoint, ['node', '/opt/eitri/probe.mjs']);
    const id = caseId(randomUUID());
    const workspace = await store.provision({
      caseId: id,
      repositoryId: repositoryId(randomUUID()),
      baseline: original.files.map(({ virtualPath, bytes }) => ({ virtualPath, bytes })),
    });
    assert.equal(workspace.state, 'ready');
    if (workspace.state !== 'ready') throw new Error('ready required');
    const regression = await store.edit(id, workspace.checkpoint.revision, {
      requestId: requestId(randomUUID()),
      virtualPath: virtualPath('src/regression/generated-build-sentinel.test.js'),
      expectedHash: null,
      bytes: Buffer.from("throw new Error('candidate-test-executed-in-builder');\n"),
    });
    let revision = regression.checkpoint.revision;
    const path = virtualPath('src/lib/errors.js');
    const source = original.files
      .find((file) => file.virtualPath === path)!
      .bytes.toString()
      .replace('user.profile.name', 'user?.profile?.name');
    for (const mode of ['ordinary', 'glob', 'worker']) {
      const edit = await store.edit(id, revision, {
        requestId: requestId(randomUUID()),
        virtualPath: path,
        expectedHash: (await store.read(id, path)).sha256,
        bytes: Buffer.from(source + generatedBuildProbe(mode)),
      });
      revision = edit.checkpoint.revision;
      const frozen = await store.freeze(id, revision);
      const files = await store.readFrozen(frozen, new AbortController().signal);
      const inspection = inspectGeneratedCandidateInput(files);
      assert.deepEqual(inspection.changedPaths, [path]);
      assert.deepEqual(inspection.newTestPaths, [
        'src/regression/generated-build-sentinel.test.js',
      ]);
      assert.throws(() => applicationVariant('fixture-profile-v1', inspection.manifest));
      const context = join(root, mode);
      await mkdir(context, { mode: 0o700 });
      // Conservative payload + tar headers/padding/directory reservation, not daemon-cache accounting.
      let contextBytes =
        Buffer.byteLength(driver) + Buffer.byteLength(JSON.stringify(inspection.manifest)) + 8192;
      for (const file of files) {
        const target = join(context, 'snapshot', file.virtualPath);
        contextBytes += file.bytes.length + 1024 + 512 * file.virtualPath.split('/').length;
        assert.ok(contextBytes < 40 * 1024 ** 2);
        await mkdir(dirname(target), { recursive: true, mode: 0o755 });
        await writeFile(target, file.bytes, { flag: 'wx', mode: 0o444 });
      }
      await writeFile(join(context, 'driver.mjs'), driver, { flag: 'wx', mode: 0o600 });
      await writeFile(join(context, 'manifest.json'), JSON.stringify(inspection.manifest), {
        flag: 'wx',
        mode: 0o600,
      });
      // Only these canonical regular files are submitted; no raw candidate archive or RUN instruction.
      await writeFile(
        join(context, 'Dockerfile'),
        `FROM eitri-application-dependencies:v1\nCOPY --chown=0:0 snapshot/ /home/pwuser/snapshot/\nCOPY --chown=0:0 --chmod=0444 driver.mjs /opt/build-probe.mjs\nCOPY --chown=0:0 --chmod=0444 manifest.json /opt/frozen-manifest.json\nWORKDIR /home/pwuser/snapshot\nENTRYPOINT ["/usr/local/bin/node", "/opt/build-probe.mjs"]\n`,
        { flag: 'wx', mode: 0o600 },
      );
      const tag = `eitri-generated-build:${owner}-${mode}`;
      assert.equal(inspect('image', 'eitri-application-dependencies:v1').Id, dependencies);
      docker([
        'build',
        '--pull=false',
        '--network=none',
        '--platform=linux/arm64',
        '--label',
        `${label}=${owner}`,
        '--tag',
        tag,
        context,
      ]);
      const built = inspect('image', tag);
      assert.deepEqual(built.RootFS.Layers.slice(0, base.RootFS.Layers.length), base.RootFS.Layers);
      const name = `eitri-generated-build-${owner}-${mode}`;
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
        built.Id,
      ]);
      const initial = inspect('container', name);
      assert.equal(initial.Image, built.Id);
      assert.deepEqual(initial.Mounts, []);
      const host = initial.HostConfig;
      assert.equal(host.ReadonlyRootfs, true);
      assert.equal(host.NetworkMode, 'none');
      assert.equal(host.Privileged, false);
      assert.deepEqual(host.CapDrop, ['ALL']);
      assert.ok(host.SecurityOpt.includes('no-new-privileges'));
      const seccompOption = host.SecurityOpt.find((value: string) => value.startsWith('seccomp='));
      assert.ok(seccompOption);
      assert.deepEqual(JSON.parse(seccompOption.slice(8)), JSON.parse(policy.policy));
      assert.equal(initial.Config.User, '1001:1001');
      assert.equal(host.PidMode, '');
      assert.equal(host.IpcMode, 'private');
      assert.equal(host.Memory, 4 * 1024 ** 3);
      assert.equal(host.MemorySwap, host.Memory);
      assert.equal(host.NanoCpus, 2e9);
      assert.equal(host.PidsLimit, 256);
      assert.equal(host.ShmSize, 256 * 1024 ** 2);
      const diagnostic = JSON.parse(docker(['start', '-a', name]));
      const final = inspect('container', name);
      assert.equal(final.State.Status, 'exited');
      assert.equal(final.State.ExitCode, 0);
      assert.equal(final.State.OOMKilled, false);
      assert.equal(final.State.Error, '');
      assert.equal(diagnostic.kind, 'untrusted-build-diagnostic-only');
      assert.equal(
        diagnostic.inputDigest,
        checksum(Buffer.from(JSON.stringify(inspection.manifest))),
      );
      assert.equal(diagnostic.auditedFiles, 6);
      // Characterization, not a weakened admission check: ordinary/glob stay inert in these
      // fixtures, but the worker fixture disproves the build-provenance prerequisite.
      assert.equal(diagnostic.glob, false, 'glob fixture unexpectedly changed behavior');
      assert.equal(
        diagnostic.worker,
        mode === 'worker',
        'worker fixture must reproduce the Node-evaluation blocker',
      );
      t.diagnostic(
        `${mode}: frozen input ${frozen.revision}, Node worker-option evaluation=${diagnostic.worker}; no artifact export`,
      );
      cleanup();
    }
    assert.deepEqual(inspect('image', 'eitri-application-dependencies:v1'), base);
    assert.equal(
      (await captureFixtureApplicationInput(process.env.EITRI_APPLICATION_FIXTURE_DIRECTORY!))
        .captureDigest,
      original.captureDigest,
    );
    assert.ok(Date.now() < deadline, 'one aggregate 55-second envelope');
    assert.equal(docker(['ps', '-aq', '--filter', `label=${label}=${owner}`], true), '');
    assert.equal(docker(['image', 'ls', '-q', '--filter', `label=${label}=${owner}`], true), '');
    t.diagnostic(
      'No trusted artifact export, generated admission, observer, dependency install, inference or hosted operation.',
    );
  },
);
