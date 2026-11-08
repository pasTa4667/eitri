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

const editable = [
  'src/App.jsx',
  'src/lib/errors.js',
  'src/lib/cart.js',
  'src/pages/RenderErrorPage.jsx',
  'src/pages/ClickErrorPage.jsx',
  'src/pages/AsyncErrorPage.jsx',
  'src/pages/CartPage.jsx',
];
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
const regression = (slug = 'null-profile', bytes?: Buffer) =>
  descriptor(`src/regression/generated-${slug}.test.js`, bytes);
const inspect = inspectGeneratedCandidateManifest;

test('generated input policy describes baseline and arbitrary allowed deltas without execution authority', () => {
  assert.deepEqual(inspect(installed), {
    kind: 'input-policy-only',
    policyVersion: 'generated-input-policy-v1',
    manifest: installed,
    changedPaths: [],
    newTestPaths: [],
    deltaBytes: 0,
  });
  // These are descriptors, not evidence that the underlying baseline bytes were read.
  const patch = descriptor(
    'src/lib/errors.js',
    Buffer.from(
      'export function getUserDisplayName(u) { return u?.profile?.name?.trim() || "Anonymous"; }',
    ),
  );
  const added = regression(
    'null-profile',
    Buffer.from('throw new Error("data, never host code");'),
  );
  const manifest = [...replace(patch), added];
  const inspected = inspect(manifest.toReversed());
  assert.equal(inspected.kind, 'input-policy-only');
  assert.deepEqual(inspected.changedPaths, [patch.path]);
  assert.deepEqual(inspected.newTestPaths, [added.path]);
  assert.equal(inspected.deltaBytes, patch.size + added.size);
  assert.deepEqual(
    inspected.manifest,
    manifest.toSorted((a, b) => a.path.localeCompare(b.path)),
  );
  assert.throws(() => applicationVariant('fixture-profile-v1', inspected.manifest));
  for (const path of editable)
    assert.deepEqual(inspect(replace(descriptor(path))).changedPaths, [path]);
  for (const suffix of ['js', 'jsx'])
    for (const slug of ['a', 'a'.repeat(48), 'x-y-9'])
      assert.equal(
        inspect([...installed, descriptor(`src/regression/generated-${slug}.test.${suffix}`)])
          .newTestPaths.length,
        1,
      );
});

test('every protected baseline input is immutable and no baseline file can be removed', () => {
  for (const file of installed) {
    assert.throws(() => inspect(installed.filter((entry) => entry.path !== file.path)), file.path);
    if (editable.includes(file.path)) continue;
    assert.throws(() => inspect(replace(descriptor(file.path))), file.path);
    assert.throws(() => inspect(replace({ ...file, size: file.size + 1 })), file.path);
    assert.throws(() => inspect(replace({ ...file, sha256: '0'.repeat(64) })), file.path);
  }
  // A compensating new file cannot conceal a missing baseline entry.
  assert.throws(() => inspect([...installed.slice(1), regression()]));
});

test('unexpected paths, aliases, collisions and shadowed protected regressions are rejected', () => {
  for (const path of [
    '../package.json',
    '/tmp/unit.json',
    'src/../App.jsx',
    'src\\App.jsx',
    'SRC/App.jsx',
    'src/Ａpp.jsx',
    'src/App.jsx\0',
    'src/App.jsx/',
    '.env',
    '.git/config',
    'node_modules/forged.js',
    'verification.config.mjs',
    'src/lib/new-module.js',
    'src/setupTests.js',
    'e2e/built-assets.spec.js',
    'src/regression/profile-name.test.js',
    'src/regression/generated.test.js',
    'src/regression/generated-.test.js',
    'src/regression/generated--x.test.js',
    'src/regression/generated-X.test.js',
    'src/regression/generated-a_b.test.js',
    `src/regression/generated-${'a'.repeat(49)}.test.js`,
    'src/regression/generated-x.test.ts',
    'src/regression/generated-x.spec.js',
    'src/regression/generated-x.test.js/child',
  ])
    assert.throws(() => inspect([...installed, descriptor(path)]), path);
  assert.throws(() => inspect([...installed, { ...installed[0] }]));
  assert.throws(() => inspect([...installed, regression(), regression()]));
});

test('delta limits include changed and new files, permit exact edges and count UTF-8 bytes', () => {
  const sized = (path: string, size: number) => descriptor(path, Buffer.alloc(size, 65));
  const paths = editable.slice(0, 4);
  const exact = installed.map((file) =>
    paths.includes(file.path) ? sized(file.path, 64 * 1024) : { ...file },
  );
  assert.equal(inspect(exact).deltaBytes, 256 * 1024);
  assert.throws(() => inspect([...exact, regression('one-byte', Buffer.from('x'))]));
  for (const path of [editable[0], regression().path]) {
    const accepted = sized(path, 64 * 1024);
    const denied = sized(path, 64 * 1024 + 1);
    assert.equal(
      inspect(path === editable[0] ? replace(accepted) : [...installed, accepted]).deltaBytes,
      64 * 1024,
    );
    assert.throws(() => inspect(path === editable[0] ? replace(denied) : [...installed, denied]));
  }
  const four = Array.from({ length: 4 }, (_, i) => regression(`case-${i}`));
  assert.equal(inspect([...installed, ...four]).newTestPaths.length, 4);
  assert.throws(() => inspect([...installed, ...four, regression('fifth')]));
  const fiveChanges = installed.map((file) =>
    editable.slice(0, 5).includes(file.path) ? descriptor(file.path) : { ...file },
  );
  assert.equal(inspect([...fiveChanges, ...four.slice(0, 3)]).changedPaths.length, 5);
  assert.throws(() => inspect([...fiveChanges, ...four]));
  assert.throws(() => inspect(replace(descriptor(editable[0], Buffer.from('😀'.repeat(16385))))));
  // The unchanged protected lockfile exceeds 64 KiB and is not counted in the delta.
  assert.ok(installed.find((file) => file.path === 'package-lock.json')!.size > 64 * 1024);
  assert.equal(inspect(installed).deltaBytes, 0);
  assert.throws(() => inspect(replace(sized(editable[0], workspaceLimits.fileBytes + 1))));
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
  // Policy data stays detached from both caller and imported JSON mutations.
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

test('literal-byte preflight hashes actual bytes and never accepts supplied descriptors or imports source', () => {
  // Most protected bytes are deliberately synthetic; they cannot match the real pinned baseline.
  const files = installed.map((file) => ({
    virtualPath: virtualPath(file.path),
    bytes: Buffer.from('unreviewed'),
  }));
  files.find((file) => file.virtualPath === 'src/lib/errors.js')!.bytes =
    Buffer.from('process.exit(99);');
  assert.throws(() => inspectGeneratedCandidateInput(files), {
    message: 'generated-candidate-protected-path',
  });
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
        files.map((file) =>
          file.virtualPath === 'src/lib/errors.js'
            ? { ...file, bytes: Buffer.alloc(64 * 1024 + 1) }
            : file,
        ),
      ),
    { message: 'generated-candidate-delta-limit' },
  );
  for (const value of [null, {}, [], Array(1025).fill(files[0])])
    assert.throws(() => Reflect.apply(inspectGeneratedCandidateInput, null, [value]), {
      message: 'generated-candidate-file-limit',
    });
});
