import assert from 'node:assert/strict';
import test from 'node:test';
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { captureFixtureApplicationInput } from '../../src/fixture-profile-name.ts';
import { inspectGeneratedCandidateInput } from '../../src/generated-candidate-policy.ts';
import { GeneratedArtifactReceiver } from '../../src/generated-artifact-transfer.ts';
import { checksum } from '../../src/artifacts.ts';
import { observeGeneratedArtifacts } from '../helpers/generated-static-observer.ts';
import { applicationVariant } from '../../scripts/profile-reconciliation/application.mjs';
import { readFixturePolicy } from '../../scripts/profile-reconciliation/engine.mjs';
import { WorkspaceStore, caseId, repositoryId, virtualPath } from '../../src/workspace.ts';

if (
  process.env.EITRI_GENERATED_CONTAINED_BUILD_DOCKER !== '1' ||
  !process.env.EITRI_APPLICATION_FIXTURE_DIRECTORY
)
  throw new Error(
    'Requires EITRI_GENERATED_CONTAINED_BUILD_DOCKER=1 and EITRI_APPLICATION_FIXTURE_DIRECTORY; actual Docker, no skips.',
  );

const dependencies = 'sha256:cde9827f782cbcd81a74ccefa4c5fef521546724c83ca7da2da8dcdc5c408a5f';
const label = 'eitri.generated-contained-build';

test(
  'contained generated config/source build exports only bounded inert artifacts after owned cleanup',
  { timeout: 70000 },
  async (t) => {
    const directory = process.env.EITRI_APPLICATION_FIXTURE_DIRECTORY!;
    const original = await captureFixtureApplicationInput(directory);
    t.after(async () =>
      assert.equal(
        (await captureFixtureApplicationInput(directory)).captureDigest,
        original.captureDigest,
      ),
    );
    const root = await realpath(await mkdtemp(join(tmpdir(), 'eitri-contained-build-')));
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
    const base = inspect('image', 'eitri-application-dependencies:v1');
    assert.equal(base.Id, dependencies);
    assert.equal(base.Architecture, 'arm64');
    assert.equal(base.Os, 'linux');
    assert.ok(!base.Config.OnBuild?.length);
    const policy = await readFixturePolicy(
      JSON.parse(docker(['version', '--format', '{{json .Server}}'])),
    );
    const seccomp = join(root, 'seccomp.json');
    await writeFile(seccomp, policy.policy, { mode: 0o600 });
    const sender = await readFile(
      new URL('../../worker/frozen-browser/generated-build.mjs', import.meta.url),
    );
    const originalConfig = original.files
      .find((file) => file.virtualPath === 'vite.config.js')!
      .bytes.toString();
    const packageJson = JSON.parse(
      original.files.find((file) => file.virtualPath === 'package.json')!.bytes.toString(),
    );
    packageJson.scripts = {
      build: 'node -e "process.exit(91)"',
      test: 'node -e "process.exit(92)"',
    };
    const untrusted = '{"kind":"forged-receipt","passed":true}';

    const run = async (mode: string) => {
      // New frozen inventories avoid broadening the legacy edit broker in this build-only slice.
      const config =
        `import { symlinkSync } from 'node:fs';\nconsole.log(${JSON.stringify(untrusted)});\n` +
        originalConfig.replace(
          'plugins: [react()],',
          `plugins: [react(), {
          name: 'independently-authored-project-config',
          generateBundle() { this.emitFile({type:'asset', fileName:'generated.txt', source:${JSON.stringify(untrusted)}}); },
          closeBundle() { ${mode === 'symlink' ? "symlinkSync('/etc/passwd', '/tmp/dist/leak.js');" : ''} }
        }],`,
        ) +
        (mode === 'failed' ? '\nthrow new Error("intentional-project-build-failure");\n' : '') +
        (mode === 'exit-zero' ? '\nprocess.exit(0);\n' : '');
      assert.notEqual(config, originalConfig);
      const files = new Map(
        original.files.map((file) => [
          file.virtualPath,
          { virtualPath: file.virtualPath, bytes: file.bytes },
        ]),
      );
      for (const [path, source] of [
        [
          'src/lib/errors.js',
          original.files
            .find((file) => file.virtualPath === 'src/lib/errors.js')!
            .bytes.toString()
            .replace('user.profile.name', 'user?.profile?.name'),
        ],
        [
          'src/regression/generated-build-only.test.js',
          'throw new Error("not-independent-unit-evidence");\n',
        ],
        ['package.json', JSON.stringify(packageJson)],
        ['vite.config.js', config],
      ])
        files.set(virtualPath(path), {
          virtualPath: virtualPath(path),
          bytes: Buffer.from(source),
        });
      const id = caseId(randomUUID());
      const workspace = await store.provision({
        caseId: id,
        repositoryId: repositoryId(randomUUID()),
        baseline: [...files.values()],
      });
      if (workspace.state !== 'ready') throw new Error('ready required');
      const frozen = await store.freeze(id, workspace.checkpoint.revision);
      const inputs = await store.readFrozen(frozen, new AbortController().signal);
      const inspection = inspectGeneratedCandidateInput(inputs);
      assert.deepEqual(inspection.changedPaths, [
        'package.json',
        'src/lib/errors.js',
        'vite.config.js',
      ]);
      assert.deepEqual(inspection.newTestPaths, ['src/regression/generated-build-only.test.js']);
      assert.throws(() => applicationVariant('fixture-profile-v1', inspection.manifest));
      const context = join(root, mode);
      await mkdir(context, { mode: 0o700 });
      let contextBytes =
        sender.length + Buffer.byteLength(JSON.stringify(inspection.manifest)) + 8192;
      for (const file of inputs) {
        contextBytes += file.bytes.length + 1024 + 512 * file.virtualPath.split('/').length;
        assert.ok(
          contextBytes < 40 * 1024 ** 2,
          'bounded COPY context including conservative tar reservation',
        );
        const target = join(context, 'snapshot', file.virtualPath);
        await mkdir(dirname(target), { recursive: true, mode: 0o755 });
        await writeFile(target, file.bytes, { flag: 'wx', mode: 0o444 });
      }
      await writeFile(join(context, 'sender.mjs'), sender, { flag: 'wx', mode: 0o444 });
      await writeFile(join(context, 'manifest.json'), JSON.stringify(inspection.manifest), {
        flag: 'wx',
        mode: 0o444,
      });
      await writeFile(
        join(context, 'Dockerfile'),
        `FROM eitri-application-dependencies:v1
COPY --chown=0:0 snapshot/ /home/pwuser/snapshot/
COPY --chown=0:0 --chmod=0444 sender.mjs /opt/generated-build.mjs
COPY --chown=0:0 --chmod=0444 manifest.json /opt/frozen-manifest.json
WORKDIR /home/pwuser/snapshot
ENTRYPOINT ["/usr/local/bin/node", "/opt/generated-build.mjs"]
`,
        { flag: 'wx', mode: 0o600 },
      );
      assert.equal(inspect('image', 'eitri-application-dependencies:v1').Id, dependencies);
      const tag = `eitri-contained-build:${owner}-${mode}`;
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
      const image = inspect('image', tag);
      assert.deepEqual(image.RootFS.Layers.slice(0, base.RootFS.Layers.length), base.RootFS.Layers);
      const name = `eitri-contained-build-${owner}-${mode}`;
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
        image.Id,
      ]);
      const initial = inspect('container', name);
      assert.equal(initial.Image, image.Id);
      assert.equal(initial.Config.User, '1001:1001');
      assert.equal(initial.Config.Labels[label], owner);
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
      assert.equal(host.PidMode, '');
      assert.equal(host.IpcMode, 'private');
      assert.equal(host.Memory, 4 * 1024 ** 3);
      assert.equal(host.MemorySwap, host.Memory);
      assert.equal(host.NanoCpus, 2e9);
      assert.equal(host.PidsLimit, 256);
      assert.equal(host.ShmSize, 256 * 1024 ** 2);
      const receiver = new GeneratedArtifactReceiver();
      const child = spawn('docker', ['--context', 'orbstack', 'start', '-a', name], {
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let failure: Error | undefined;
      let diagnostics = '';
      let diagnosticBytes = 0;
      const stop = (error: Error) => {
        failure ??= error;
        child.kill('SIGKILL');
      };
      child.stdout.on('data', (bytes: Buffer) => {
        if (!failure)
          try {
            receiver.push(bytes);
          } catch {
            stop(new Error('artifact-frame-refused'));
          }
      });
      child.stderr.on('data', (bytes: Buffer) => {
        diagnosticBytes += bytes.length;
        if (diagnosticBytes > 192 * 1024) stop(new Error('diagnostic-overflow'));
        else diagnostics += bytes.toString();
      });
      const timer = setTimeout(
        () => stop(new Error('build-deadline')),
        Math.max(1, deadline - Date.now()),
      );
      try {
        const exit = await new Promise<number | null>((resolve, reject) => {
          child.once('error', reject);
          child.once('close', resolve);
        });
        if (failure) throw failure;
        const final = inspect('container', name);
        assert.equal(final.Config.Labels[label], owner);
        assert.equal(final.State.Status, 'exited');
        assert.equal(final.State.OOMKilled, false);
        assert.equal(final.State.Error, '');
        if (exit !== 0 || final.State.ExitCode !== 0) {
          if (mode === 'valid') t.diagnostic(`project diagnostic (untrusted): ${diagnostics}`);
          else
            assert.match(
              diagnostics,
              mode === 'symlink'
                ? /invalid-generated-build-artifacts/
                : mode === 'failed'
                  ? /intentional-project-build-failure/
                  : /ENOENT.*\/tmp\/dist/,
            );
          throw new Error('contained-build-failed');
        }
        // Cleanup precedes exposing even a syntactically complete stream. No report is a verdict.
        cleanup();
        const result = receiver.finish();
        assert.ok(diagnostics.includes(untrusted), 'forged project report stayed in diagnostics');
        return { result, frozen };
      } finally {
        clearTimeout(timer);
        cleanup();
      }
    };
    const { result, frozen } = await run('valid');
    assert.equal(result.kind, 'artifact-data-only');
    assert.ok(result.files.some((file) => file.path === 'index.html'));
    assert.ok(
      result.files.some((file) => file.path.startsWith('assets/') && file.path.endsWith('.js')),
    );
    assert.equal(
      result.files.find((file) => file.path === 'generated.txt')!.bytes.toString(),
      untrusted,
    );
    for (const file of result.files) assert.equal(checksum(file.bytes), file.sha256);
    assert.ok(!('passed' in result));
    t.diagnostic(
      `frozen revision ${frozen.revision}; ${result.files.length} inert artifacts; no acceptance receipt`,
    );
    for (const probe of ['corrupt-handoff', 'forged-page'] as const) {
      await assert.rejects(
        observeGeneratedArtifacts({
          root,
          owner,
          deadline,
          seccomp,
          policy: policy.policy,
          artifacts: result.files,
          probe,
          legacySpec: original.files.find((file) => file.virtualPath === 'e2e/errors.spec.js')!
            .bytes,
        }),
        probe === 'corrupt-handoff'
          ? /static-artifact-mismatch/
          : /external-observer-forged-page-refused/,
      );
    }
    const observation = await observeGeneratedArtifacts({
      root,
      owner,
      deadline,
      seccomp,
      policy: policy.policy,
      artifacts: result.files,
      legacySpec: original.files.find((file) => file.virtualPath === 'e2e/errors.spec.js')!.bytes,
    });
    assert.equal(observation.kind, 'artifact-data-only');
    if (process.env.EITRI_GENERATED_OBSERVER_EVIDENCE) {
      await mkdir(process.env.EITRI_GENERATED_OBSERVER_EVIDENCE, { recursive: true, mode: 0o700 });
      for (const path of ['application.png', 'browser.json', 'built-proof.json', 'sandbox.txt'])
        await writeFile(
          join(process.env.EITRI_GENERATED_OBSERVER_EVIDENCE, path),
          observation.files.find((file) => file.path === path)!.bytes,
          { mode: 0o600 },
        );
    }
    t.diagnostic(
      'Separate static observer: all nine protected browser checks plus Chromium sandbox check pass; PNG and served-response hashes captured. No native receipt.',
    );
    for (const mode of ['symlink', 'failed', 'exit-zero'])
      await assert.rejects(run(mode), /contained-build-failed/, mode);
    assert.deepEqual(inspect('image', 'eitri-application-dependencies:v1'), base);
    assert.equal(docker(['ps', '-aq', '--filter', `label=${label}=${owner}`], true), '');
    assert.equal(docker(['image', 'ls', '-q', '--filter', `label=${label}=${owner}`], true), '');
    assert.ok(
      Date.now() < deadline,
      'sequential builds and separate observer share one 55-second envelope',
    );
    t.diagnostic(
      'No independent unit proof, durable lifecycle, generated dispatch, install, inference or hosted operation.',
    );
  },
);
