import installedInputs from '../scripts/profile-reconciliation/installed-inputs.json' with { type: 'json' };
import { checksum } from './artifacts.ts';
import { fail } from './domain.ts';
import { virtualPath, workspaceLimits } from './workspace.ts';
import type { BaselineFile } from './workspace.ts';

type Descriptor = { path: string; size: number; sha256: string };
export type GeneratedCandidateInspection = Readonly<{
  kind: 'input-policy-only';
  policyVersion: 'generated-input-policy-v1';
  manifest: Descriptor[];
  changedPaths: string[];
  newTestPaths: string[];
  deltaBytes: number;
}>;

// Capture the reviewed baseline privately; callers cannot select/refresh it.
const baseline = new Map(installedInputs.map((file) => [file.path, { ...file }]));
const editable = new Set([
  'src/App.jsx',
  'src/lib/errors.js',
  'src/lib/cart.js',
  'src/pages/RenderErrorPage.jsx',
  'src/pages/ClickErrorPage.jsx',
  'src/pages/AsyncErrorPage.jsx',
  'src/pages/CartPage.jsx',
]);
const newTest = /^src\/regression\/generated-[a-z0-9][a-z0-9-]{0,47}\.test\.jsx?$/;
const deltaLimits = Object.freeze({ files: 8, tests: 4, fileBytes: 64 * 1024, bytes: 256 * 1024 });

function record(value: unknown, keys: string[]): Record<string, unknown> {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Reflect.ownKeys(value).length !== keys.length ||
    !keys.every((key) => Object.hasOwn(value, key))
  )
    return fail('invalid-generated-candidate-input');
  return value as Record<string, unknown>;
}
function inventory(value: unknown): unknown[] {
  if (
    !Array.isArray(value) ||
    value.length < baseline.size ||
    value.length > Math.min(workspaceLimits.files, baseline.size + deltaLimits.tests)
  )
    return fail('generated-candidate-file-limit');
  return value;
}

/** Descriptor comparison only: hashes must be recomputed from verified frozen bytes by the caller. */
export function inspectGeneratedCandidateManifest(value: unknown): GeneratedCandidateInspection {
  const seen = new Set<string>();
  const manifest: Descriptor[] = [];
  const changedPaths: string[] = [];
  const newTestPaths: string[] = [];
  let totalBytes = 0;
  let deltaBytes = 0;
  for (const entry of inventory(value)) {
    const file = record(entry, ['path', 'size', 'sha256']);
    const path = virtualPath(file.path);
    if (seen.has(path)) fail('generated-candidate-duplicate-path');
    seen.add(path);
    if (
      typeof file.size !== 'number' ||
      !Number.isSafeInteger(file.size) ||
      file.size < 0 ||
      file.size > workspaceLimits.fileBytes ||
      typeof file.sha256 !== 'string' ||
      !/^[a-f0-9]{64}$/.test(file.sha256)
    )
      return fail('invalid-generated-candidate-descriptor');
    const size = file.size;
    const sha256 = file.sha256;
    totalBytes += size;
    if (totalBytes > workspaceLimits.workspaceBytes) fail('generated-candidate-size-limit');
    const expected = baseline.get(path);
    if (!expected || expected.size !== size || expected.sha256 !== sha256) {
      if (expected) {
        if (!editable.has(path)) fail('generated-candidate-protected-path');
        changedPaths.push(path);
      } else {
        if (!newTest.test(path)) fail('generated-candidate-unexpected-path');
        newTestPaths.push(path);
      }
      deltaBytes += size;
      if (
        size > deltaLimits.fileBytes ||
        deltaBytes > deltaLimits.bytes ||
        changedPaths.length + newTestPaths.length > deltaLimits.files ||
        newTestPaths.length > deltaLimits.tests
      )
        fail('generated-candidate-delta-limit');
    }
    manifest.push({ path, size, sha256 });
  }
  for (const path of baseline.keys())
    if (!seen.has(path)) fail('generated-candidate-missing-baseline');
  return {
    kind: 'input-policy-only',
    policyVersion: 'generated-input-policy-v1',
    manifest: manifest.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)),
    changedPaths: changedPaths.sort(),
    newTestPaths: newTestPaths.sort(),
    deltaBytes,
  };
}

/**
 * Hashes data only. Use WorkspaceStore.readFrozen for Git/metadata/identity verification.
 * Neither entrypoint grants dispatch authority or independently verifies execution results.
 */
export function inspectGeneratedCandidateInput(
  files: readonly BaselineFile[],
): GeneratedCandidateInspection {
  let totalBytes = 0;
  const manifest = inventory(files).map((entry) => {
    const file = record(entry, ['virtualPath', 'bytes']);
    const path = virtualPath(file.virtualPath);
    if (!(file.bytes instanceof Uint8Array)) return fail('invalid-generated-candidate-bytes');
    const size = file.bytes.byteLength;
    if ((!baseline.has(path) || editable.has(path)) && size > deltaLimits.fileBytes)
      return fail('generated-candidate-delta-limit');
    totalBytes += size;
    if (size > workspaceLimits.fileBytes || totalBytes > workspaceLimits.workspaceBytes)
      fail('generated-candidate-size-limit');
    return { path, size, sha256: checksum(file.bytes) };
  });
  return inspectGeneratedCandidateManifest(manifest);
}
