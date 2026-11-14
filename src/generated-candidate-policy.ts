import installedInputs from '../scripts/profile-reconciliation/installed-inputs.json' with { type: 'json' };
import { checksum } from './artifacts.ts';
import { fail } from './domain.ts';
import { virtualPath, workspaceLimits } from './workspace.ts';
import type { BaselineFile } from './workspace.ts';

type Descriptor = { path: string; size: number; sha256: string };
export type GeneratedCandidateInspection = Readonly<{
  kind: 'input-policy-only';
  policyVersion: 'generated-input-policy-v2';
  manifest: Descriptor[];
  changedPaths: string[];
  newPaths: string[];
  newTestPaths: string[];
  deltaBytes: number;
}>;

// Capture the reviewed baseline privately; callers cannot select/refresh it.
const baseline = new Map(installedInputs.map((file) => [file.path, { ...file }]));
const projectConfig =
  /^(?:package(?:-lock)?\.json|(?:vite|vitest|playwright|postcss|tailwind|eslint)\.config\.(?:[cm]?js|ts)|(?:tsconfig|jsconfig)\.json|index\.html)$/;
const projectFile =
  /^(?:src|e2e|public)\/(?:[A-Za-z0-9_][A-Za-z0-9._-]*\/)*[A-Za-z0-9_][A-Za-z0-9._-]*\.(?:[cm]?[jt]s|[jt]sx|css|json|html|svg|png|jpe?g|webp|gif|ico)$/;
const reserved =
  /^(?:node_modules|dist|build|coverage|test-results|playwright-report|credentials?|secrets?|tokens?|oauth|connection|env|id_rsa|id_ed25519)(?:\.|$)/i;
const newTest = /\.(?:test|spec)\.[cm]?[jt]sx?$/;
const deltaLimits = Object.freeze({ files: 8, tests: 4, fileBytes: 64 * 1024, bytes: 256 * 1024 });

function editable(path: string): boolean {
  return (
    (projectConfig.test(path) || projectFile.test(path)) &&
    !path.split('/').some((part) => reserved.test(part)) &&
    path.toLowerCase() !== 'e2e/built-assets.spec.js'
  );
}

// New paths must not alias baseline names or make an existing file a directory.
function checkCollisions(paths: string[]) {
  const files = new Set(paths);
  const names = new Map<string, string>();
  for (const path of paths) {
    const parts = path.split('/');
    for (let i = 1; i <= parts.length; i++) {
      const prefix = parts.slice(0, i).join('/');
      const key = prefix.toLowerCase(); // editable paths are ASCII only
      if ((names.has(key) && names.get(key) !== prefix) || (i < parts.length && files.has(prefix)))
        fail('generated-candidate-path-collision');
      names.set(key, prefix);
    }
  }
}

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
    value.length > Math.min(workspaceLimits.files, baseline.size + deltaLimits.files)
  )
    return fail('generated-candidate-file-limit');
  return value;
}

/** Descriptor comparison only: hashes must be recomputed from verified frozen bytes by the caller. */
export function inspectGeneratedCandidateManifest(value: unknown): GeneratedCandidateInspection {
  const seen = new Set<string>();
  const manifest: Descriptor[] = [];
  const changedPaths: string[] = [];
  const newPaths: string[] = [];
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
      if (!editable(path)) fail('generated-candidate-protected-path');
      if (expected) changedPaths.push(path);
      else {
        newPaths.push(path);
        if (newTest.test(path)) newTestPaths.push(path);
      }
      deltaBytes += size;
      if (
        size > (path === 'package-lock.json' ? deltaLimits.bytes : deltaLimits.fileBytes) ||
        deltaBytes > deltaLimits.bytes ||
        changedPaths.length + newPaths.length > deltaLimits.files ||
        newTestPaths.length > deltaLimits.tests
      )
        fail('generated-candidate-delta-limit');
    }
    manifest.push({ path, size, sha256 });
  }
  for (const path of baseline.keys())
    if (!seen.has(path)) fail('generated-candidate-missing-baseline');
  checkCollisions([...seen]);
  return {
    kind: 'input-policy-only',
    policyVersion: 'generated-input-policy-v2',
    manifest: manifest.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)),
    changedPaths: changedPaths.sort(),
    newPaths: newPaths.sort(),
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
    totalBytes += size;
    if (size > workspaceLimits.fileBytes || totalBytes > workspaceLimits.workspaceBytes)
      fail('generated-candidate-size-limit');
    return { path, size, sha256: checksum(file.bytes) };
  });
  return inspectGeneratedCandidateManifest(manifest);
}
