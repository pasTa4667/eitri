import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, linkSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { generatedArtifactFrames } from '../worker/frozen-browser/generated-build.mjs';
import { GeneratedArtifactReceiver } from '../src/generated-artifact-transfer.ts';

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'eitri-build-artifacts-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

function receive(root) {
  const receiver = new GeneratedArtifactReceiver();
  for (const frame of generatedArtifactFrames(root)) receiver.push(frame);
  return receiver.finish();
}

test('built artifacts round trip as sorted inert binary bytes, never imported', (t) => {
  const root = fixture(t);
  mkdirSync(join(root, 'assets'));
  writeFileSync(join(root, 'index.html'), '<script src="assets/app.js"></script>');
  writeFileSync(join(root, 'assets/app.js'), 'throw new Error("must not execute");');
  writeFileSync(join(root, 'assets/pixel.png'), Buffer.from([0, 255, 10, 13]));
  const result = receive(root);
  assert.equal(result.kind, 'artifact-data-only');
  assert.deepEqual(
    result.files.map((file) => file.path),
    ['assets/app.js', 'assets/pixel.png', 'index.html'],
  );
  assert.deepEqual(result.files[1].bytes, Buffer.from([0, 255, 10, 13]));
});

for (const attack of [
  'symlink',
  'directory-link',
  'hardlink',
  'empty',
  'oversize',
  'depth',
  'count',
  'entries',
  'hidden',
  'path-length',
])
  test(`artifact sender refuses ${attack} instead of completing a transfer`, (t) => {
    const root = fixture(t);
    const outside = fixture(t);
    writeFileSync(join(outside, 'outside'), 'not an artifact');
    if (attack === 'symlink') symlinkSync(join(outside, 'outside'), join(root, 'link'));
    if (attack === 'directory-link') symlinkSync(outside, join(root, 'assets'));
    if (attack === 'hardlink') linkSync(join(outside, 'outside'), join(root, 'linked'));
    if (attack === 'oversize') writeFileSync(join(root, 'big.js'), Buffer.alloc(8 * 1024 ** 2 + 1));
    if (attack === 'depth') {
      const deep = join(root, ...Array(8).fill('a'));
      mkdirSync(deep, { recursive: true });
      writeFileSync(join(deep, 'a.js'), 'x');
    }
    if (attack === 'count')
      for (let i = 0; i < 129; i++) writeFileSync(join(root, `file-${i}.js`), 'x');
    if (attack === 'entries') {
      for (let i = 0; i < 1024; i++) mkdirSync(join(root, `dir-${i}`));
      writeFileSync(join(root, 'file.js'), 'x');
    }
    if (attack === 'hidden') writeFileSync(join(root, '.hidden'), 'x');
    if (attack === 'path-length') writeFileSync(join(root, 'a'.repeat(241)), 'x');
    assert.throws(() => receive(root), /invalid-generated-build-artifacts/);
  });

test('build entrypoint refuses ordinary host invocation before reading candidate inputs', () => {
  const child = spawnSync(
    process.execPath,
    [new URL('../worker/frozen-browser/generated-build.mjs', import.meta.url).pathname],
    { encoding: 'utf8' },
  );
  assert.equal(child.status, 1);
  assert.match(child.stderr, /generated-build-container-required/);
});

test('sender respects exact per-file and aggregate byte bounds', (t) => {
  const root = fixture(t);
  for (let i = 0; i < 4; i++) writeFileSync(join(root, `${i}.js`), Buffer.alloc(8 * 1024 ** 2, i));
  assert.equal(
    receive(root).files.reduce((sum, file) => sum + file.size, 0),
    32 * 1024 ** 2,
  );
  writeFileSync(join(root, 'extra.js'), 'x');
  assert.throws(() => receive(root), /invalid-generated-build-artifacts/);
});
