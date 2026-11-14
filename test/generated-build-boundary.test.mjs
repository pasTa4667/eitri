import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import inventory from '../scripts/profile-reconciliation/installed-inputs.json' with { type: 'json' };
import { inspectGeneratedCandidateManifest } from '../src/generated-candidate-policy.ts';
import { applicationVariant } from '../scripts/profile-reconciliation/application.mjs';
import { generatedBuildProbe } from './helpers/generated-build-probe.ts';

for (const mode of ['ordinary', 'glob', 'worker'])
  test(`build-boundary ${mode} source is allowed input data, never executable admission`, () => {
    // Descriptors only: no candidate evaluation/import or installed application needed.
    const bytes = Buffer.from(generatedBuildProbe(mode));
    const manifest = inventory.map((file) =>
      file.path === 'src/lib/errors.js'
        ? {
            path: file.path,
            size: bytes.length,
            sha256: createHash('sha256').update(bytes).digest('hex'),
          }
        : { ...file },
    );
    const inspection = inspectGeneratedCandidateManifest(manifest);
    assert.equal(inspection.kind, 'input-policy-only');
    assert.deepEqual(inspection.changedPaths, ['src/lib/errors.js']);
    assert.throws(() => applicationVariant('fixture-profile-v1', inspection.manifest));
    assert.throws(() => applicationVariant('fixture-cart-v1', inspection.manifest));
    assert.equal(Object.hasOwn(inspection, 'passed'), false);
    assert.equal(Object.hasOwn(inspection, 'buildProvenance'), false);
  });

test('build probes have a finite reviewed mode set, not a supplied-code interface', () => {
  assert.throws(() => generatedBuildProbe('../other'), /unsupported-build-probe/);
});
