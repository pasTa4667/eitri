import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { posix } from 'node:path';

// Seams that are enforced: code outside each module reaches it only through its index.ts.
// Each module's own tests may also use internals (internal seams), nothing else may.
const modules = [
  { source: 'src/validation', tests: 'test/validation' },
  { source: 'src/budget', tests: 'test/budget' },
  { source: 'src/containment/browser', tests: 'test/containment' },
];

// Trusted policy that src/ still reads from prototypes/ and scripts/. Shrink it; never grow it.
const outsideReferences = [
  'src/containment/browser/configuration.ts -> prototypes/chromium/policy.mjs',
  'src/containment/browser/configuration.ts -> prototypes/chromium/seccomp/docker-29.4.0.json',
  'src/containment/browser/configuration.ts -> scripts/profile-reconciliation/seccomp/docker-29.8.2.json',
  'src/containment/browser/journal.ts -> scripts/profile-reconciliation/',
  'src/containment/browser/observation.ts -> prototypes/chromium/sandbox-status.mjs',
  'src/containment/browser/observation.ts -> scripts/profile-reconciliation/application.mjs',
  'src/fixture-profile-name.ts -> scripts/profile-reconciliation/installed-inputs.json',
  'src/generated-candidate-policy.ts -> scripts/profile-reconciliation/installed-inputs.json',
];

const root = fileURLToPath(new URL('..', import.meta.url));
const specifier = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)(['"])(\.{1,2}\/[^'"]+)\1/g;
const outside = /['"`]((?:\.\.\/)+(?:prototypes|scripts)\/[^'"`$]*)/g;

async function sources(directory: string): Promise<string[]> {
  const entries = await readdir(posix.join(root, directory), {
    recursive: true,
    withFileTypes: true,
  });
  return entries
    .filter((entry) => entry.isFile() && /\.(ts|mjs|js)$/.test(entry.name))
    .map((entry) => posix.relative(root, posix.join(entry.parentPath, entry.name)))
    .filter((path) => !path.split('/').includes('node_modules'));
}
const within = (path: string, directory: string) => path.startsWith(`${directory}/`);

test('modules are reached only through their index.ts', async () => {
  const violations: string[] = [];
  for (const directory of ['src', 'test', 'prototypes', 'scripts'])
    for (const file of await sources(directory)) {
      const text = await readFile(posix.join(root, file), 'utf8');
      for (const [, , target] of text.matchAll(specifier)) {
        const resolved = posix.normalize(posix.join(posix.dirname(file), target));
        for (const module of modules)
          if (
            within(resolved, module.source) &&
            !within(file, module.source) &&
            !within(file, module.tests) &&
            resolved !== `${module.source}/index.ts`
          )
            violations.push(`${file} -> ${resolved}`);
      }
    }
  assert.deepEqual(violations, []);
});

// The Docker client is a trusted seam for tests only: production validation always gets the CLI default.
test('src/validation/ never passes a Docker client to the browser validator', async () => {
  const violations: string[] = [];
  for (const file of await sources('src/validation')) {
    const text = await readFile(posix.join(root, file), 'utf8');
    if (/\bdocker\b|DockerClient|dockerCli/.test(text)) violations.push(file);
  }
  assert.deepEqual(violations, []);
});

// ADR-0009: roles are capabilities, not string modes, and the validator class stays internal.
test('code outside the browser module uses its interface, not modes or the validator class', async () => {
  const violations: string[] = [];
  for (const directory of ['src', 'prototypes', 'scripts', 'test'])
    for (const file of await sources(directory)) {
      if (within(file, 'src/containment/browser') || within(file, 'test/containment')) continue;
      if (file === 'test/architecture.test.ts') continue;
      const text = await readFile(posix.join(root, file), 'utf8');
      if (
        /['"](?:journal|acceptance|consumption)-only['"]|FrozenBrowserValidator|frozen-browser\.ts/.test(
          text,
        )
      )
        violations.push(file);
    }
  assert.deepEqual(violations, []);
});

test('src/ reads nothing new from prototypes/ or scripts/', async () => {
  const references = new Set<string>();
  for (const file of await sources('src')) {
    const text = await readFile(posix.join(root, file), 'utf8');
    for (const [, target] of text.matchAll(outside)) {
      references.add(`${file} -> ${posix.normalize(posix.join(posix.dirname(file), target))}`);
    }
  }
  assert.deepEqual([...references].sort(), outsideReferences);
});
