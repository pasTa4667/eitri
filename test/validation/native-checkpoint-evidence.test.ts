import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  WorkspaceStore,
  caseId,
  repositoryId,
  virtualPath,
  requestId,
  sha256,
} from '../../src/workspace.ts';
import { checksum } from '../../src/artifacts.ts';
import { checkpointEvidence, validateCheckpointCheck } from '../../src/validation/checkpoint.ts';
import type { RealCheckpointCheck } from '../../src/domain.ts';

const check = (): RealCheckpointCheck => ({
  id: randomUUID(),
  caseId: randomUUID(),
  actionId: randomUUID(),
  kind: 'checkpoint',
  candidate: 'a'.repeat(40),
  configuration: 'b'.repeat(64),
  passed: true,
  simulated: false,
  artifacts: [],
  provenance: {
    kind: 'workspace-checkpoint-v1',
    parentRevision: 'c'.repeat(40),
    tree: 'd'.repeat(40),
    manifestDigest: 'e'.repeat(64),
    sequence: 1,
    requestId: randomUUID(),
    path: 'src/value.ts',
    sourceSha256: 'f'.repeat(64),
  },
});
test('checkpoint schema accepts only bounded exact Git receipts, not test results', () => {
  const original = check();
  assert.deepEqual(validateCheckpointCheck(original), original);
  for (const [target, key, value] of [
    ['check', 'extra', 1],
    ['check', 'simulated', true],
    ['check', 'passed', false],
    ['check', 'kind', 'browser'],
    ['check', 'id', 'invalid'],
    ['check', 'candidate', 'f'.repeat(64)],
    ['check', 'configuration', 'bad'],
    ['check', 'artifacts', [randomUUID()]],
    ['check', 'provenance', null],
    ['provenance', 'extra', 'no'],
    ['provenance', 'kind', 'test-passed'],
    ['provenance', 'parentRevision', original.candidate],
    ['provenance', 'tree', 'invalid'],
    ['provenance', 'sequence', 0],
    ['provenance', 'sequence', 999999],
    ['provenance', 'requestId', 'invalid'],
    ['provenance', 'manifestDigest', 'invalid'],
    ['provenance', 'sourceSha256', 'invalid'],
    ['provenance', 'path', '../secret'],
  ]) {
    const valueToCheck = structuredClone(original);
    Reflect.set(target === 'check' ? valueToCheck : valueToCheck.provenance, key as string, value);
    assert.throws(() => validateCheckpointCheck(valueToCheck), String(key));
  }
});

test('checkpoint evidence reads actual frozen Git bytes and rejects stale or forged receipt data and lost authority', async (t) => {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'eitri-checkpoint-evidence-')));
  const store = await WorkspaceStore.open({
    directory,
    regressionDirectory: virtualPath('regression'),
  });
  t.after(async () => {
    await store.close();
    await rm(directory, { recursive: true, force: true });
  });
  const id = caseId(randomUUID()),
    repo = repositoryId(randomUUID()),
    path = virtualPath('src/value.ts');
  const workspace = await store.provision({
    caseId: id,
    repositoryId: repo,
    baseline: [{ virtualPath: path, bytes: Buffer.from('A') }],
  });
  assert.equal(workspace.state, 'ready');
  if (workspace.state !== 'ready') assert.fail('ready workspace required');
  const selected = await store.freeze(id, workspace.checkpoint.revision);
  const receipt = await store.edit(id, selected.revision, {
    requestId: requestId(randomUUID()),
    virtualPath: path,
    expectedHash: sha256(checksum(Buffer.from('A'))),
    bytes: Buffer.from('B'),
  });
  const signal = new AbortController().signal;
  let validations = 0;
  const current = () => {
    validations++;
  };
  const evidence = await checkpointEvidence(
    store,
    repo,
    selected,
    receipt,
    'b'.repeat(64),
    signal,
    current,
  );
  assert.equal(evidence.candidate, receipt.checkpoint.revision);
  assert.equal(evidence.provenance.parentRevision, selected.revision);
  assert.equal(evidence.provenance.sourceSha256, checksum(Buffer.from('B')));
  assert.equal(validations, 2);
  for (const bad of [
    { ...receipt, sha256: sha256('0'.repeat(64)) },
    { ...receipt, virtualPath: virtualPath('src/missing.ts') },
    { ...receipt, checkpoint: { ...receipt.checkpoint, tree: workspace.checkpoint.tree } },
  ])
    await assert.rejects(
      checkpointEvidence(store, repo, selected, bad, 'b'.repeat(64), signal, current),
    );
  await assert.rejects(
    checkpointEvidence(
      store,
      repositoryId(randomUUID()),
      selected,
      receipt,
      'b'.repeat(64),
      signal,
      current,
    ),
  );
  const aborted = AbortSignal.abort();
  await assert.rejects(
    checkpointEvidence(store, repo, selected, receipt, 'b'.repeat(64), aborted, current),
  );
  let calls = 0;
  await assert.rejects(
    checkpointEvidence(store, repo, selected, receipt, 'b'.repeat(64), signal, () => {
      if (++calls === 2) throw new Error('authority-revoked');
    }),
    /authority-revoked/,
  );
  await store.edit(id, receipt.checkpoint.revision, {
    requestId: requestId(randomUUID()),
    virtualPath: path,
    expectedHash: sha256(checksum(Buffer.from('B'))),
    bytes: Buffer.from('C'),
  });
  await assert.rejects(
    checkpointEvidence(store, repo, selected, receipt, 'b'.repeat(64), signal, current),
  );
});
