import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { GeneratedArtifactReceiver } from '../../src/generated-artifact-transfer.ts';
import { checksum, validateOutput } from '../../src/artifacts.ts';

type Artifact = ReturnType<GeneratedArtifactReceiver['finish']>['files'][number];

// Opt-in test orchestration only; NOT a controller dispatch/admission API or durable stage journal.
export async function observeGeneratedArtifacts(options: {
  root: string;
  owner: string;
  deadline: number;
  seccomp: string;
  policy: string;
  artifacts: Artifact[];
  legacySpec: Buffer;
  probe?: 'corrupt-handoff' | 'forged-page';
}) {
  const { root, owner, deadline, seccomp, policy, artifacts, legacySpec, probe } = options;
  const label = 'eitri.generated-static-observer';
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
  const base = inspect('image', 'eitri-application-dependencies:v1');
  assert.equal(base.Id, 'sha256:cde9827f782cbcd81a74ccefa4c5fef521546724c83ca7da2da8dcdc5c408a5f');
  assert.ok(!base.Config.OnBuild?.length);
  assert.equal(
    checksum(legacySpec),
    '00017efea512224cd171635c7a7d8e2982c50fb45fe27b88d72252c97bd96b9f',
  );
  const context = join(root, `observer-${probe ?? 'valid'}`);
  const put = async (path: string, bytes: string | Buffer) => {
    const target = join(context, path);
    await mkdir(dirname(target), { recursive: true, mode: 0o755 });
    await writeFile(target, bytes, { flag: 'wx', mode: 0o444 });
  };
  const transferred = artifacts.map((file) => {
    if (probe !== 'forged-page' || file.path !== 'index.html') return file;
    const bytes = Buffer.from(`<!doctype html><p data-testid="badge">Hello, ada</p>
<button onclick="document.querySelector('p').textContent='Forged'">Trigger render error</button>
<script>console.log('{"passed":true,"proofPassed":true}'); window.report={passed:true};</script>`);
    return { path: file.path, size: bytes.length, sha256: checksum(bytes), bytes };
  });
  const manifest = transferred.map(({ path, size, sha256 }) => ({ path, size, sha256 }));
  assert.ok(artifacts.reduce((sum, file) => sum + file.size + 8192, 0) < 34 * 1024 ** 2);
  for (const file of transferred) {
    assert.equal(checksum(file.bytes), file.sha256);
    await put(
      `artifacts/${file.path}`,
      probe === 'corrupt-handoff' && file.path === 'index.html'
        ? Buffer.concat([file.bytes, Buffer.from('<!-- corrupted after transfer -->')])
        : file.bytes,
    );
  }
  await put('manifest.json', JSON.stringify(manifest));
  for (const name of ['generated-build.mjs', 'generated-static-server.mjs'])
    await put(
      name,
      await readFile(new URL(`../../worker/frozen-browser/${name}`, import.meta.url)),
    );
  await put(
    'sandbox-status.mjs',
    await readFile(new URL('../../prototypes/chromium/sandbox-status.mjs', import.meta.url)),
  );
  await put('tests/errors.spec.js', legacySpec);
  for (const [name, path] of [
    ['scenarios.spec.js', 'overlay/e2e/scenarios.spec.js'],
    ['profile-name.spec.js', 'regressions/profile-name.spec.js'],
  ])
    await put(
      `tests/${name}`,
      await readFile(new URL(`../../scripts/profile-reconciliation/${path}`, import.meta.url)),
    );
  // Reuse the protected byte/response proof unchanged except its truthful server descriptor.
  const proof = await readFile(
    new URL('../../scripts/profile-reconciliation/built-assets.spec.js', import.meta.url),
    'utf8',
  );
  assert.equal(proof.split("server: 'vite-preview'").length, 2);
  await put(
    'tests/built-assets.spec.js',
    proof.replace("server: 'vite-preview'", "server: 'inert-static'"),
  );
  await put(
    'tests/sandbox.spec.js',
    `import assert from 'node:assert/strict';
import { test } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { isSandboxStatusVerified } from '../sandbox-status.mjs';
test('external observer requires Chromium namespace and seccomp sandbox', async ({ page }) => {
  await page.goto('chrome://sandbox');
  const text = await page.locator('body').innerText();
  assert.ok(isSandboxStatusVerified(text), text);
  writeFileSync('/tmp/evidence/sandbox.txt', text, {flag:'wx'});
});
`,
  );
  await put(
    'playwright.config.mjs',
    `export default {
  testDir: './tests', workers: 1, retries: 0, forbidOnly: true, timeout: 15000,
  reporter: [['json', { outputFile: '/tmp/evidence/browser.json' }]],
  outputDir: '/tmp/test-results',
  webServer: { command: '/usr/local/bin/node /home/pwuser/observer/generated-static-server.mjs',
    url: 'http://127.0.0.1:4173', reuseExistingServer: false, timeout: 5000 },
  use: { baseURL: 'http://127.0.0.1:4173', serviceWorkers: 'block', channel: 'chromium',
    launchOptions: { chromiumSandbox: true }, viewport: {width:640,height:480} }
};
`,
  );
  await put(
    'run.mjs',
    `import { spawnSync } from 'node:child_process';
import { mkdirSync, copyFileSync, readFileSync, lstatSync, existsSync } from 'node:fs';
import { once } from 'node:events';
import { generatedArtifactFrames } from './generated-build.mjs';
mkdirSync('/tmp/evidence');
const result = spawnSync('/usr/local/bin/node', ['/home/pwuser/node_modules/@playwright/test/cli.js', 'test', '--config=/home/pwuser/observer/playwright.config.mjs', ...${JSON.stringify(probe === 'forged-page' ? ['--grep=profile caller renders Anonymous'] : [])}], {
  cwd: '/home/pwuser/observer', stdio:['ignore', 2, 2], timeout: Math.max(1, Number(process.env.EITRI_DEADLINE) - Date.now()),
  env: { PATH:'/usr/local/bin:/usr/bin:/bin', HOME:'/tmp', PLAYWRIGHT_BROWSERS_PATH:'/ms-playwright', EITRI_APPLICATION_SCREENSHOT:'1' }
});
if(result.error || result.signal || result.status !== 0) {
  if(existsSync('/tmp/evidence/browser.json')) {
    const stat = lstatSync('/tmp/evidence/browser.json');
    if(stat.isFile() && stat.nlink === 1 && stat.size <= 64 * 1024)
      process.stderr.write(readFileSync('/tmp/evidence/browser.json'));
  }
  throw new Error('external-browser-checks-failed');
}
for(const name of ['built-proof.json', 'built-manifest.json', 'application.png']) copyFileSync('/tmp/' + name, '/tmp/evidence/' + name);
for(const frame of generatedArtifactFrames('/tmp/evidence')) if(!process.stdout.write(frame)) await once(process.stdout, 'drain');
`,
  );
  await put(
    'Dockerfile',
    `FROM eitri-application-dependencies:v1
COPY --chown=0:0 artifacts/ /artifacts/
COPY --chown=0:0 --chmod=0444 manifest.json /opt/artifact-manifest.json
COPY --chown=0:0 *.mjs /home/pwuser/observer/
COPY --chown=0:0 tests/ /home/pwuser/observer/tests/
WORKDIR /home/pwuser/observer
ENTRYPOINT ["/usr/local/bin/node", "/home/pwuser/observer/run.mjs"]
`,
  );
  const tag = `eitri-static-observer:${owner}`;
  const name = `eitri-static-observer-${owner}`;
  try {
    assert.deepEqual(inspect('image', 'eitri-application-dependencies:v1'), base);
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
      '--env',
      `EITRI_DEADLINE=${deadline}`,
      image.Id,
    ]);
    const container = inspect('container', name);
    assert.equal(container.Image, image.Id);
    assert.equal(container.Config.User, '1001:1001');
    assert.equal(container.Config.Labels[label], owner);
    assert.deepEqual(container.Mounts, []);
    const host = container.HostConfig;
    assert.equal(host.ReadonlyRootfs, true);
    assert.equal(host.NetworkMode, 'none');
    assert.equal(host.Privileged, false);
    assert.deepEqual(host.CapDrop, ['ALL']);
    assert.ok(host.SecurityOpt.includes('no-new-privileges'));
    const seccompOption = host.SecurityOpt.find((value: string) => value.startsWith('seccomp='));
    assert.ok(seccompOption);
    assert.deepEqual(JSON.parse(seccompOption.slice(8)), JSON.parse(policy));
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
    let diagnosticBytes = 0;
    let diagnostic = '';
    const stop = (error: Error) => {
      failure ??= error;
      child.kill('SIGKILL');
    };
    child.stdout.on('data', (bytes: Buffer) => {
      if (!failure)
        try {
          receiver.push(bytes);
        } catch {
          stop(new Error('observer-frame-refused'));
        }
    });
    child.stderr.on('data', (bytes: Buffer) => {
      diagnosticBytes += bytes.length;
      if (diagnosticBytes > 192 * 1024) stop(new Error('observer-diagnostic-overflow'));
      else diagnostic += bytes.toString();
    });
    const timer = setTimeout(
      () => stop(new Error('observer-deadline')),
      Math.max(1, deadline - Date.now()),
    );
    try {
      const exit = await new Promise<number | null>((resolve, reject) => {
        child.once('error', reject);
        child.once('close', resolve);
      });
      if (failure) throw failure;
      const state = inspect('container', name).State;
      if (probe === 'forged-page' && exit !== 0 && !state.OOMKilled && !state.Running) {
        assert.match(diagnostic, /Hello, Anonymous/);
        assert.match(diagnostic, /Received[^\n]*Forged/);
        throw new Error('external-observer-forged-page-refused');
      }
      assert.equal(exit, 0, diagnostic);
      assert.equal(state.Running, false);
      assert.equal(state.ExitCode, 0, diagnostic);
      assert.equal(state.OOMKilled, false);
      assert.equal(state.Error, '');
      cleanup();
      const result = receiver.finish();
      const bytes = (path: string) => {
        const file = result.files.find((entry) => entry.path === path);
        assert.ok(file);
        return file.bytes;
      };
      const report = JSON.parse(bytes('browser.json').toString());
      assert.equal(report.stats.expected, 10);
      for (const field of ['unexpected', 'skipped', 'flaky']) assert.equal(report.stats[field], 0);
      assert.deepEqual(report.errors, []);
      const observed = JSON.parse(bytes('built-proof.json').toString());
      assert.equal(observed.server, 'inert-static');
      assert.equal(observed.proofPassed, true);
      assert.equal(observed.manifestDigest, checksum(Buffer.from(JSON.stringify(manifest))));
      validateOutput({
        label: 'External observer screenshot',
        mime: 'image/png',
        bytes: bytes('application.png'),
      });
      return result;
    } finally {
      clearTimeout(timer);
    }
  } finally {
    cleanup();
    assert.deepEqual(inspect('image', 'eitri-application-dependencies:v1'), base);
    assert.equal(docker(['ps', '-aq', '--filter', `label=${label}=${owner}`], true), '');
    assert.equal(docker(['image', 'ls', '-q', '--filter', `label=${label}=${owner}`], true), '');
  }
}
