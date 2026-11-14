import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

async function inventory(t, missingModule = false) {
  const root = await mkdtemp(join(tmpdir(), 'eitri-sdk-inventory-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, 'scripts'));
  await writeFile(
    join(root, 'scripts/check-sdk.mjs'),
    await readFile(new URL('../scripts/check-sdk.mjs', import.meta.url)),
  );
  for (const [name, modules] of [
    [
      'pi-durable',
      ['harness/types', 'harness/generation', 'harness/compaction', 'storage/sqlite/node'],
    ],
    ['pi-ai', ['models']],
  ]) {
    const directory = join(root, 'node_modules/@earendil-works', name);
    await mkdir(directory, { recursive: true });
    await writeFile(
      join(directory, 'package.json'),
      JSON.stringify({ name: `@earendil-works/${name}`, version: '9.2.3' }),
    );
    for (const module of modules) {
      const path = join(directory, 'dist', `${module}.js`);
      await mkdir(join(path, '..'), { recursive: true });
      if (!(missingModule && module === 'models'))
        await writeFile(path, 'throw new Error("inventory must not execute modules");');
    }
  }
  const preload = join(root, 'no-network.mjs');
  await writeFile(
    preload,
    'globalThis.fetch = () => { throw new Error("inventory must stay offline"); };',
  );
  const result = spawnSync(process.execPath, ['--import', preload, 'scripts/check-sdk.mjs'], {
    cwd: root,
    encoding: 'utf8',
    timeout: 10_000,
  });
  return { root, result };
}

test('SDK source inventory accepts newer versions offline, records actual hashes and claims no compatibility verdict', async (t) => {
  const { root, result } = await inventory(t);
  assert.equal(result.status, 0, result.stderr);
  const report = JSON.parse(
    await readFile(join(root, 'docs/evidence/sdk-compatibility.json'), 'utf8'),
  );
  assert.equal(report.verdict, 'inventory-only');
  assert.equal(report.files.length, 5);
  for (const file of report.files) {
    assert.equal(file.version, '9.2.3');
    assert.match(file.sha256, /^[a-f0-9]{64}$/);
  }
});

test('SDK inventory does not hide a missing required module', async (t) => {
  const { result } = await inventory(t, true);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /ENOENT/);
});
