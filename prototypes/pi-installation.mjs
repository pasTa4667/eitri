import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const sdkRoot = '/opt/homebrew/lib/node_modules/@earendil-works/pi-coding-agent';

// Trusted installation paths only, never CLI/model input. Metadata is not a compatibility verdict.
export async function inspectInstalledPi({
  sdkDirectory = sdkRoot,
  nativeDirectory = fileURLToPath(
    new URL('../node_modules/@earendil-works/pi-ai', import.meta.url),
  ),
} = {}) {
  const versions = {};
  for (const [directory, name, field] of [
    [sdkDirectory, 'pi-coding-agent', 'sdkVersion'],
    [nativeDirectory, 'pi-ai', 'nativeTypesVersion'],
  ]) {
    const metadata = JSON.parse(await readFile(join(directory, 'package.json'), 'utf8'));
    assert.equal(metadata.name, `@earendil-works/${name}`);
    assert.ok(typeof metadata.version === 'string' && metadata.version.trim().length > 0);
    versions[field] = metadata.version;
  }
  return versions;
}
