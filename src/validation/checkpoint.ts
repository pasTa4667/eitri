import { isDeepStrictEqual } from 'node:util';
import { checksum } from '../artifacts.ts';
import { fail, uuid } from '../domain.ts';
import type { RealCheckpointCheck } from '../domain.ts';
import { caseId, virtualPath, workspaceLimits } from '../workspace.ts';
import type { WorkspaceStore, RepositoryId, FrozenRevision, SavedReceipt } from '../workspace.ts';

export async function checkpointEvidence(
  store: WorkspaceStore,
  repository: RepositoryId,
  selected: FrozenRevision,
  receipt: SavedReceipt,
  configuration: string,
  signal: AbortSignal,
  assertCurrent: () => void,
): Promise<Pick<RealCheckpointCheck, 'candidate' | 'configuration' | 'provenance'>> {
  assertCurrent();
  const workspace = await store.inspect(caseId(selected.caseId));
  if (
    workspace.state !== 'ready' ||
    workspace.repositoryId !== repository ||
    !isDeepStrictEqual(workspace.checkpoint, receipt.checkpoint) ||
    receipt.checkpoint.revision === selected.revision
  )
    return fail('checkpoint-source-changed');
  const frozen = await store.freeze(caseId(selected.caseId), receipt.checkpoint.revision);
  const files = await store.readFrozen(frozen, signal);
  const changed = files.find((f) => f.virtualPath === receipt.virtualPath);
  if (!changed || checksum(changed.bytes) !== receipt.sha256) fail('checkpoint-source-changed');
  assertCurrent();
  return {
    candidate: frozen.revision,
    configuration,
    provenance: {
      kind: 'workspace-checkpoint-v1',
      parentRevision: selected.revision,
      tree: receipt.checkpoint.tree,
      manifestDigest: frozen.manifestDigest,
      sequence: receipt.checkpoint.sequence,
      requestId: receipt.requestId,
      path: receipt.virtualPath,
      sourceSha256: receipt.sha256,
    },
  };
}

// Persisted receipt boundary. A checkpoint attests saved Git source, never test execution.
export function validateCheckpointCheck(value: RealCheckpointCheck): RealCheckpointCheck {
  const keys = (v: object, expected: string[]) => {
    if (!v || Array.isArray(v) || !isDeepStrictEqual(Object.keys(v).sort(), expected.sort()))
      fail('invalid-checkpoint-receipt');
  };
  keys(value, [
    'id',
    'caseId',
    'actionId',
    'candidate',
    'configuration',
    'kind',
    'passed',
    'simulated',
    'artifacts',
    'provenance',
  ]);
  const p = value.provenance;
  keys(p, [
    'kind',
    'parentRevision',
    'tree',
    'manifestDigest',
    'sequence',
    'requestId',
    'path',
    'sourceSha256',
  ]);
  const revision = (v: string) => typeof v === 'string' && /^[0-9a-f]{40}$/.test(v);
  const digest = (v: string) => typeof v === 'string' && /^[0-9a-f]{64}$/.test(v);
  if (
    !uuid(value.id) ||
    !uuid(value.caseId) ||
    !uuid(value.actionId) ||
    value.kind !== 'checkpoint' ||
    value.simulated !== false ||
    value.passed !== true ||
    !Array.isArray(value.artifacts) ||
    value.artifacts.length !== 0 ||
    !revision(value.candidate) ||
    !revision(p.parentRevision) ||
    !revision(p.tree) ||
    value.candidate === p.parentRevision ||
    !digest(value.configuration) ||
    p.kind !== 'workspace-checkpoint-v1' ||
    !digest(p.manifestDigest) ||
    !digest(p.sourceSha256) ||
    !uuid(p.requestId) ||
    !Number.isSafeInteger(p.sequence) ||
    p.sequence < 1 ||
    p.sequence > workspaceLimits.receipts
  )
    fail('invalid-checkpoint-receipt');
  virtualPath(p.path);
  return value;
}
