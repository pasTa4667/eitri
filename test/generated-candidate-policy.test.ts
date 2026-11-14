import assert from 'node:assert/strict';
import test from 'node:test';
import installed from '../scripts/profile-reconciliation/installed-inputs.json' with { type: 'json' };
import { checksum } from '../src/artifacts.ts';
import { virtualPath, workspaceLimits } from '../src/workspace.ts';
import {
  inspectGeneratedCandidateInput,
  inspectGeneratedCandidateManifest,
} from '../src/generated-candidate-policy.ts';
import { applicationVariant } from '../scripts/profile-reconciliation/application.mjs';

const descriptor = (
  path: string,
  bytes: Uint8Array = Buffer.from('independently authored data'),
) => ({
  path,
  size: bytes.length,
  sha256: checksum(bytes),
});
const replace = (file: ReturnType<typeof descriptor>) =>
  installed.map((entry) => (entry.path === file.path ? file : { ...entry }));
const inspect = inspectGeneratedCandidateManifest;
const testPath = 'src/regression/generated-null-profile.test.js';

// These descriptors describe data, not evidence that baseline bytes were read.
test('v2 accepts source, existing project tests and project configuration only as bounded input data', () => {
  assert.deepEqual(inspect(installed), {
    kind: 'input-policy-only',
    policyVersion: 'generated-input-policy-v2',
    manifest: installed,
    changedPaths: [],
    newPaths: [],
    newTestPaths: [],
    deltaBytes: 0,
  });
  for (const file of installed) {
    const patch = descriptor(file.path);
    const result = inspect(replace(patch));
    assert.deepEqual(result.changedPaths, [file.path]);
    assert.deepEqual(result.newPaths, []);
    assert.equal(result.deltaBytes, patch.size);
    for (const scenario of ['fixture-profile-v1', 'fixture-cart-v1'])
      assert.throws(() => applicationVariant(scenario, result.manifest), file.path);
  }
  const files = [
    descriptor('src/lib/new-module.js'),
    descriptor('src/App.css'),
    descriptor('src/setupExtra.ts'),
    descriptor('src/regression/profile-name.test.jsx'),
    descriptor('e2e/new-flow.spec.ts'),
    descriptor('public/icon.svg'),
    descriptor('vitest.config.ts'),
    descriptor('tsconfig.json'),
  ];
  const result = inspect([...installed, ...files].toReversed());
  assert.deepEqual(result.newPaths, files.map((file) => file.path).sort());
  assert.deepEqual(result.newTestPaths, [
    'e2e/new-flow.spec.ts',
    'src/regression/profile-name.test.jsx',
  ]);
  assert.deepEqual(result.changedPaths, []);
  for (const path of [
    'src/__tests__/new.test.ts',
    'src/main.ts',
    'public/image.png',
    'eslint.config.mjs',
    'postcss.config.cjs',
    'tailwind.config.ts',
    'jsconfig.json',
  ])
    assert.deepEqual(inspect([...installed, descriptor(path)]).newPaths, [path]);
  assert.equal(
    result.deltaBytes,
    files.reduce((sum, file) => sum + file.size, 0),
  );
  assert.deepEqual(
    result.manifest,
    [...installed, ...files].sort((a, b) => a.path.localeCompare(b.path)),
  );
});

test('inventory still requires every baseline file even with compensating additions', () => {
  for (const file of installed) {
    const missing = installed.filter((entry) => entry.path !== file.path);
    assert.throws(() => inspect(missing), file.path);
    assert.throws(() => inspect([...missing, descriptor(testPath)]), file.path);
  }
});

test('credential, execution-policy, dependency, output and external-observer locations remain excluded', () => {
  for (const path of [
    '.env',
    '.env.local',
    '.npmrc',
    '.git/config',
    '.github/workflows/run.yml',
    'node_modules/forged.js',
    'dist/index.html',
    'build/main.js',
    'coverage/report.json',
    'test-results/result.json',
    'playwright-report/index.html',
    'worker/recipe.mjs',
    'scripts/run.mjs',
    'controller/policy.json',
    'src/policy.sh',
    'verification.config.mjs',
    'e2e/built-assets.spec.js',
    'verify/built-assets.spec.js',
    'src/.env',
    'src/.npmrc',
    'src/.git/config',
    'src/node_modules/forged.js',
    'src/dist/main.js',
    'src/build/main.js',
    'src/coverage/report.json',
    'src/credentials.json',
    'src/oauth.json',
    'src/connection.json',
    'src/id_rsa.json',
    'src/id_ed25519.js',
    'src/env.json',
    'e2e/Built-assets.spec.js',
    'public/secrets.json',
    'src/token.json',
    'public/id_rsa',
    'public/key.pem',
    'src/config/secret.key',
    'src/.hidden/module.js',
    'README.md',
    'Dockerfile',
    'unknown.config.js',
  ])
    assert.throws(() => inspect([...installed, descriptor(path)]), path);
});

test('path aliases, duplicate entries and file/directory collisions are refused in either order', () => {
  for (const path of [
    '../package.json',
    '/tmp/unit.json',
    'src/../App.jsx',
    'src\\App.jsx',
    'SRC/App.jsx',
    'src/Ａpp.jsx',
    'src/App.jsx\0',
    'src/App.jsx/',
    'src/a//b.js',
  ])
    assert.throws(() => inspect([...installed, descriptor(path)]), path);
  for (const extra of [
    [descriptor('src/app.jsx')],
    [descriptor('src/Lib/new.js')],
    [descriptor('src/lib/cart.js/child.js')],
    [descriptor('src/new.js'), descriptor('src/new.js/child.js')],
    [descriptor('src/New/a.js'), descriptor('src/new/b.js')],
    [{ ...installed[0] }],
    [descriptor(testPath), descriptor(testPath)],
  ])
    for (const files of [extra, extra.toReversed()])
      for (const manifest of [
        [...installed, ...files],
        [...files, ...installed],
      ])
        assert.throws(() => inspect(manifest));
});

test('delta limits include all changed/new files and count UTF-8 bytes; lockfile proposals fit bounded data', () => {
  const sized = (path: string, size: number) => descriptor(path, Buffer.alloc(size, 65));
  const paths = ['src/App.jsx', 'src/lib/cart.js', 'src/lib/errors.js', 'src/setupTests.js'];
  const exact = installed.map((file) =>
    paths.includes(file.path) ? sized(file.path, 64 * 1024) : { ...file },
  );
  assert.equal(inspect(exact).deltaBytes, 256 * 1024);
  assert.throws(() => inspect([...exact, descriptor(testPath, Buffer.from('x'))]));
  for (const path of [paths[0], testPath, 'vite.config.js', 'package.json']) {
    const manifest = (size: number) =>
      installed.some((file) => file.path === path)
        ? replace(sized(path, size))
        : [...installed, sized(path, size)];
    assert.equal(inspect(manifest(64 * 1024)).deltaBytes, 64 * 1024);
    assert.throws(() => inspect(manifest(64 * 1024 + 1)));
  }
  const lock = installed.find((file) => file.path === 'package-lock.json')!;
  assert.ok(lock.size > 64 * 1024);
  assert.equal(inspect(replace({ ...lock, sha256: '0'.repeat(64) })).deltaBytes, lock.size);
  assert.equal(inspect(replace(sized(lock.path, 256 * 1024))).deltaBytes, 256 * 1024);
  assert.throws(() => inspect(replace(sized(lock.path, 256 * 1024 + 1))));
  const eight = Array.from({ length: 8 }, (_, i) => descriptor(`src/new-${i}.js`));
  assert.equal(inspect([...installed, ...eight]).newPaths.length, 8);
  assert.throws(() => inspect([...installed, ...eight, descriptor('src/ninth.js')]));
  assert.throws(() => inspect([...replace(descriptor(paths[0])), ...eight]));
  const four = Array.from({ length: 4 }, (_, i) => descriptor(`src/new-${i}.test.js`));
  assert.equal(inspect([...installed, ...four]).newTestPaths.length, 4);
  assert.throws(() => inspect([...installed, ...four, descriptor('e2e/fifth.spec.js')]));
  assert.throws(() => inspect(replace(descriptor(paths[0], Buffer.from('😀'.repeat(16385))))));
  assert.equal(inspect(installed).deltaBytes, 0);
  assert.throws(() => inspect(replace(sized(paths[0], workspaceLimits.fileBytes + 1))));
});

test('malformed descriptors and extra fields never carry input authority', () => {
  for (const manifest of [null, {}, 'manifest', [], Array(1025).fill(installed[0])])
    assert.throws(() => inspect(manifest));
  for (const file of [
    null,
    [],
    {},
    { ...installed[0], path: null },
    { ...installed[0], size: -1 },
    { ...installed[0], size: 0.5 },
    { ...installed[0], size: Infinity },
    { ...installed[0], size: NaN },
    { ...installed[0], sha256: 'a'.repeat(63) },
    { ...installed[0], sha256: 'A'.repeat(64) },
    { ...installed[0], mode: '100755' },
    { ...installed[0], kind: 'symlink' },
  ])
    assert.throws(() => inspect([file, ...installed.slice(1)]));
  const manifest = structuredClone(installed);
  const result = inspect(manifest);
  manifest[0].path = '.env';
  result.manifest[0].sha256 = '0'.repeat(64);
  const original = { ...installed[0] };
  try {
    installed[0].path = '.env';
    installed[0].sha256 = '1'.repeat(64);
    const restored = result.manifest.map((file, i) => (i === 0 ? original : file));
    assert.equal(inspect(restored).kind, 'input-policy-only');
  } finally {
    Object.assign(installed[0], original);
  }
});

test('literal-byte preflight counts actual byte deltas without importing hostile configuration', () => {
  // All 28 synthetic files differ from the baseline: the eight-file delta bound must reject them.
  // The opt-in managed-Git test exercises successful hashing of actual baseline/candidate bytes.
  const files = installed.map((file) => ({
    virtualPath: virtualPath(file.path),
    bytes: Buffer.from('process.exit(99);'),
  }));
  assert.throws(() => inspectGeneratedCandidateInput(files), {
    message: 'generated-candidate-delta-limit',
  });
});

test('literal-byte preflight refuses oversized, malformed and metadata-forged inputs', () => {
  const files = installed.map((file) => ({
    virtualPath: virtualPath(file.path),
    bytes: Buffer.from('unreviewed'),
  }));
  // Use exact descriptor identities for this entrypoint only after hashing; no supplied hashes accepted.
  const withFirst = (file: unknown) => [file, ...files.slice(1)];
  for (const bytes of ['forged', { byteLength: 1 }, null])
    assert.throws(
      () =>
        Reflect.apply(inspectGeneratedCandidateInput, null, [withFirst({ ...files[0], bytes })]),
      { message: 'invalid-generated-candidate-bytes' },
    );
  for (const extra of [{ sha256: installed[0].sha256 }, { mode: '100755' }, { kind: 'symlink' }])
    assert.throws(
      () =>
        Reflect.apply(inspectGeneratedCandidateInput, null, [withFirst({ ...files[0], ...extra })]),
      { message: 'invalid-generated-candidate-input' },
    );
  assert.throws(() => Reflect.apply(inspectGeneratedCandidateInput, null, [installed]), {
    message: 'invalid-generated-candidate-input',
  });
  assert.throws(
    () =>
      Reflect.apply(inspectGeneratedCandidateInput, null, [
        withFirst({
          ...files[0],
          bytes: Buffer.alloc(workspaceLimits.fileBytes + 1),
        }),
      ]),
    { message: 'generated-candidate-size-limit' },
  );
  assert.throws(
    () =>
      inspectGeneratedCandidateInput(
        files.map((file, index) =>
          index === 0 ? { ...file, bytes: Buffer.alloc(64 * 1024 + 1) } : file,
        ),
      ),
    { message: 'generated-candidate-delta-limit' },
  );
  for (const value of [null, {}, [], Array(1025).fill(files[0])])
    assert.throws(() => Reflect.apply(inspectGeneratedCandidateInput, null, [value]), {
      message: 'generated-candidate-file-limit',
    });
});
