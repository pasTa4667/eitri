import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, mkdir, writeFile, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { createStaticArtifactServer } from '../worker/frozen-browser/generated-static-server.mjs';

const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'eitri-static-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const files = [
    { path: 'index.html', bytes: Buffer.from('<!doctype html><title>inert</title>') },
    { path: 'assets/main.js', bytes: Buffer.from('throw new Error("never import on host");') },
    { path: 'report.json', bytes: Buffer.from('{"passed":true}') },
  ];
  await mkdir(join(root, 'assets'));
  for (const file of files) await writeFile(join(root, file.path), file.bytes);
  const manifest = files.map(({ path, bytes }) => ({
    path,
    size: bytes.length,
    sha256: hash(bytes),
  }));
  return { root, files, manifest };
}

test('static server serves only exact inventoried bytes and fixed SPA routes without importing them', async (t) => {
  const { root, files, manifest } = await fixture(t);
  const { server, inventory } = createStaticArtifactServer(root, manifest);
  t.after(
    () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(resolve);
      }),
  );
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  assert.deepEqual(
    inventory,
    manifest.toSorted((a, b) => a.path.localeCompare(b.path)),
  );
  // Neither caller-owned metadata nor later disk changes can change the in-memory snapshot.
  manifest[0].sha256 = '0'.repeat(64);
  await writeFile(join(root, 'index.html'), 'changed');
  for (const route of [
    '/',
    '/render-error',
    '/cart-total',
    '/expected-validation',
    '/transient-upstream',
    '/click-error',
    '/async-error',
  ]) {
    const response = await fetch(origin + route);
    assert.equal(response.status, 200);
    assert.deepEqual(Buffer.from(await response.arrayBuffer()), files[0].bytes);
    assert.match(response.headers.get('content-security-policy'), /worker-src 'none'/);
  }
  const js = await fetch(origin + '/assets/main.js');
  assert.match(js.headers.get('content-type'), /javascript/);
  assert.equal(await js.text(), files[1].bytes.toString());
  assert.equal(await (await fetch(origin + '/report.json')).text(), '{"passed":true}');
  for (const path of [
    '/assets/missing.js',
    '/src/main.js',
    '/@vite/client',
    '/node_modules/x',
    '/etc/passwd',
    '/unknown',
    '/assets%2fmain.js',
    '/assets/main.js?x',
    '//assets/main.js',
  ])
    assert.equal((await fetch(origin + path)).status, 404, path);
  assert.equal((await fetch(origin + '/', { method: 'POST', body: 'x' })).status, 404);
});

test('static server refuses missing, altered, extra, linked and noncanonical inventories', async (t) => {
  const { root, manifest } = await fixture(t);
  for (const expected of [
    [],
    manifest.slice(1),
    [...manifest, manifest[0]],
    manifest.map((file) => ({ ...file, sha256: '0'.repeat(64) })),
    manifest.map((file) => ({ ...file, size: file.size + 1 })),
    [{ path: '../x', size: 1, sha256: hash('x') }],
  ])
    assert.throws(() => createStaticArtifactServer(root, expected), /static-artifact-mismatch/);
  await writeFile(join(root, 'extra.txt'), 'extra');
  assert.throws(() => createStaticArtifactServer(root, manifest), /static-artifact-mismatch/);
  await rm(join(root, 'extra.txt'));
  await symlink('/etc/passwd', join(root, 'leak.js'));
  assert.throws(
    () => createStaticArtifactServer(root, manifest),
    /invalid-generated-build-artifacts/,
  );
});

test('static server entrypoint refuses ordinary host invocation before filesystem access', () => {
  const result = spawnSync(
    process.execPath,
    ['worker/frozen-browser/generated-static-server.mjs'],
    { encoding: 'utf8' },
  );
  assert.equal(result.status, 1);
  assert.match(result.stderr, /generated-static-container-required/);
  assert.doesNotMatch(result.stderr, /ENOENT/);
});

test('static server stops serving after the aggregate response byte allowance', async (t) => {
  const { root, manifest } = await fixture(t);
  const bytes = Buffer.alloc(8 * 1024 ** 2, 'x');
  await writeFile(join(root, 'large.txt'), bytes);
  const { server } = createStaticArtifactServer(root, [
    ...manifest,
    { path: 'large.txt', size: bytes.length, sha256: hash(bytes) },
  ]);
  t.after(
    () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(resolve);
      }),
  );
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  for (let index = 0; index < 4; index++) {
    const response = await fetch(origin + '/large.txt');
    assert.equal(response.status, 200);
    assert.equal((await response.arrayBuffer()).byteLength, bytes.length);
  }
  assert.equal((await fetch(origin + '/large.txt')).status, 429);
});

test('static server bounds requests instead of allowing an unbounded page fetch loop', async (t) => {
  const { root, manifest } = await fixture(t);
  const { server } = createStaticArtifactServer(root, manifest);
  t.after(
    () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(resolve);
      }),
  );
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  for (let i = 0; i < 256; i++) assert.equal((await fetch(origin + '/')).status, 200);
  assert.equal((await fetch(origin + '/')).status, 429);
});
