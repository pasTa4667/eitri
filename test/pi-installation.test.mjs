import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { inspectInstalledPi } from '../prototypes/pi-installation.mjs';

async function installation(t) {
  const root = await mkdtemp(join(tmpdir(), 'eitri-pi-installation-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const sdkDirectory = join(root, 'sdk');
  const nativeDirectory = join(root, 'native');
  for (const [directory, name, version] of [
    [sdkDirectory, 'pi-coding-agent', '9.2.3'],
    [nativeDirectory, 'pi-ai', '8.1.0'],
  ]) {
    await mkdir(directory);
    await writeFile(
      join(directory, 'package.json'),
      JSON.stringify({ name: `@earendil-works/${name}`, version }),
    );
    await writeFile(
      join(directory, 'index.js'),
      'throw new Error("metadata only; never import me");',
    );
  }
  return { sdkDirectory, nativeDirectory };
}

test('newer, independently versioned Pi packages are reported without hashing or executing SDK code', async (t) => {
  const directories = await installation(t);
  assert.deepEqual(await inspectInstalledPi(directories), {
    sdkVersion: '9.2.3',
    nativeTypesVersion: '8.1.0',
  });
  await writeFile(
    join(directories.sdkDirectory, 'index.js'),
    'changed source is not a pin violation',
  );
  assert.deepEqual(await inspectInstalledPi(directories), {
    sdkVersion: '9.2.3',
    nativeTypesVersion: '8.1.0',
  });
});

test('missing, malformed and wrong-package installations still fail metadata inspection', async (t) => {
  const directories = await installation(t);
  for (const metadata of [
    '{',
    '{}',
    '{"name":"other","version":"9.2.3"}',
    '{"name":"@earendil-works/pi-coding-agent","version":""}',
    '{"name":"@earendil-works/pi-coding-agent","version":42}',
  ]) {
    await writeFile(join(directories.sdkDirectory, 'package.json'), metadata);
    await assert.rejects(inspectInstalledPi(directories));
  }
  await rm(join(directories.sdkDirectory, 'package.json'));
  await assert.rejects(inspectInstalledPi(directories), { code: 'ENOENT' });
});

test('project Pi packages allow updates while the lockfile records installed resolutions', async () => {
  const manifest = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
  const lock = JSON.parse(await readFile(new URL('../package-lock.json', import.meta.url), 'utf8'));
  for (const name of ['pi-ai', 'pi-durable', 'chord']) {
    assert.equal(manifest.dependencies[`@earendil-works/${name}`], '*');
    assert.equal(lock.packages[''].dependencies[`@earendil-works/${name}`], '*');
    assert.ok(lock.packages[`node_modules/@earendil-works/${name}`].integrity);
  }
});
