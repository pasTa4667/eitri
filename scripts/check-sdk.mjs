import assert from 'node:assert/strict';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const root = new URL('../', import.meta.url);
const inputs = [
  ['pi-durable', 'harness/types'],
  ['pi-durable', 'harness/generation'],
  ['pi-durable', 'harness/compaction'],
  ['pi-durable', 'storage/sqlite/node'],
  ['pi-ai', 'models'],
];
const files = [];

// Inventory only: no fixed version/source allowlist, SDK execution or upstream fetch.
for (const [npmName, module] of inputs) {
  const packageRoot = new URL(`node_modules/@earendil-works/${npmName}/`, root);
  const metadata = JSON.parse(await readFile(new URL('package.json', packageRoot), 'utf8'));
  assert.equal(metadata.name, `@earendil-works/${npmName}`);
  assert.ok(typeof metadata.version === 'string' && metadata.version.trim().length > 0);
  const source = await readFile(new URL(`dist/${module}.js`, packageRoot));
  files.push({
    package: metadata.name,
    version: metadata.version,
    module,
    sha256: createHash('sha256').update(source).digest('hex'),
  });
}

const report = {
  checkedAt: new Date().toISOString(),
  verdict: 'inventory-only',
  scope:
    'Installed SDK identities only. Compatibility requires passing tests, not matching historical versions or hashes.',
  files,
};
const destination = new URL('docs/evidence/sdk-compatibility.json', root);
await mkdir(new URL('./', destination), { recursive: true });
await writeFile(destination, `${JSON.stringify(report, null, 2)}\n`, { mode: 0o600 });
console.log(`inventory-only. Evidence saved to ${fileURLToPath(destination)}.`);
for (const file of files)
  console.log(`${file.package}@${file.version}/${file.module} ${file.sha256}`);
