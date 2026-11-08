import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { captureFixtureApplicationInput } from '../../src/fixture-profile-name.ts';
import { inspectGeneratedCandidateInput } from '../../src/generated-candidate-policy.ts';
import { applicationVariant } from '../../scripts/profile-reconciliation/application.mjs';
import {
  WorkspaceStore,
  caseId,
  repositoryId,
  requestId,
  virtualPath,
} from '../../src/workspace.ts';

if (
  process.env.EITRI_GENERATED_INPUT_ACCEPTANCE !== '1' ||
  !process.env.EITRI_APPLICATION_FIXTURE_DIRECTORY
)
  throw new Error(
    'Requires EITRI_GENERATED_INPUT_ACCEPTANCE=1 and EITRI_APPLICATION_FIXTURE_DIRECTORY. Reads source as data only; no execution, skips or substitutes.',
  );

test('actual pinned application and real managed Git candidates pass byte preflight without enabling execution', async (t) => {
  const directory = process.env.EITRI_APPLICATION_FIXTURE_DIRECTORY!;
  const original = await captureFixtureApplicationInput(directory);
  const root = await realpath(await mkdtemp(join(tmpdir(), 'eitri-generated-input-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  let store = await WorkspaceStore.open({
    directory: root,
    regressionDirectory: virtualPath('regression'),
  });
  t.after(() => store.close());
  const id = caseId(randomUUID());
  const workspace = await store.provision({
    caseId: id,
    repositoryId: repositoryId(randomUUID()),
    baseline: original.files.map(({ virtualPath, bytes }) => ({ virtualPath, bytes })),
  });
  assert.equal(workspace.state, 'ready');
  if (workspace.state !== 'ready') throw new Error('ready required');
  const signal = new AbortController().signal;
  const baseline = await store.freeze(id, workspace.checkpoint.revision);
  const baselineInspection = inspectGeneratedCandidateInput(
    await store.readFrozen(baseline, signal),
  );
  assert.deepEqual(baselineInspection.changedPaths, []);
  assert.deepEqual(baselineInspection.newTestPaths, []);

  const path = virtualPath('src/lib/errors.js');
  const source = Buffer.from(
    'export function getUserDisplayName(user) { return user?.profile?.name?.trim() || "Anonymous"; }\n',
  );
  const patch = await store.edit(id, workspace.checkpoint.revision, {
    requestId: requestId(randomUUID()),
    virtualPath: path,
    expectedHash: original.files.find((file) => file.virtualPath === path)!.sha256,
    bytes: source,
  });
  const regression = virtualPath('src/regression/generated-null-profile.test.js');
  const added = await store.edit(id, patch.checkpoint.revision, {
    requestId: requestId(randomUUID()),
    virtualPath: regression,
    expectedHash: null,
    bytes: Buffer.from(
      'import { test, expect } from "vitest"; import { getUserDisplayName } from "../lib/errors.js"; test("missing profile", () => expect(getUserDisplayName({})).toBe("Anonymous"));\n',
    ),
  });
  const candidate = await store.freeze(id, added.checkpoint.revision);
  const inspected = inspectGeneratedCandidateInput(await store.readFrozen(candidate, signal));
  assert.equal(inspected.kind, 'input-policy-only');
  assert.deepEqual(inspected.changedPaths, [path]);
  assert.deepEqual(inspected.newTestPaths, [regression]);
  assert.throws(() => applicationVariant('fixture-profile-v1', inspected.manifest));
  assert.deepEqual(
    inspectGeneratedCandidateInput(await store.readFrozen(baseline, signal)),
    baselineInspection,
  );

  const protectedMutation = await store.readFrozen(candidate, signal);
  protectedMutation.find((file) => file.virtualPath === 'package.json')!.bytes[0] ^= 1;
  assert.throws(() => inspectGeneratedCandidateInput(protectedMutation));
  await assert.rejects(store.readFrozen({ ...candidate, caseId: caseId(randomUUID()) }, signal));

  // This malicious Node payload is admitted as data by the path policy, not imported/run.
  const malicious = await store.edit(id, added.checkpoint.revision, {
    requestId: requestId(randomUUID()),
    virtualPath: path,
    expectedHash: (await store.read(id, path)).sha256,
    bytes: Buffer.from('process.exit(99);\n'),
  });
  const maliciousFrozen = await store.freeze(id, malicious.checkpoint.revision);
  assert.equal(
    inspectGeneratedCandidateInput(await store.readFrozen(maliciousFrozen, signal)).kind,
    'input-policy-only',
  );
  await store.close();
  store = await WorkspaceStore.open({
    directory: root,
    regressionDirectory: virtualPath('regression'),
  });
  assert.deepEqual(
    inspectGeneratedCandidateInput(await store.readFrozen(candidate, signal)),
    inspected,
  );
  assert.equal(
    (await captureFixtureApplicationInput(directory)).captureDigest,
    original.captureDigest,
  );
  t.diagnostic(
    'Actual source read + managed Git only. No candidate import, unit/build/browser execution, Docker, inference or hosted API.',
  );
});
