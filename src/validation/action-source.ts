import { createHash } from 'node:crypto';
import { actionDeadlineAt, digest, fail, uuid } from '../domain.ts';
import type { Action, Case } from '../domain.ts';
import type { OfflineWorkspaceOptions } from './types.ts';

export function offlineSourceDigest(offline: OfflineWorkspaceOptions): string {
  return digest({
    version: 1,
    ...(offline.workerScenarioId !== undefined && offline.workerScenarioId !== 'synthetic-click-v1'
      ? { workerScenarioId: offline.workerScenarioId }
      : {}),
    repositoryId: offline.repositoryId,
    regressionDirectory: offline.regressionDirectory,
    baseline: offline.baseline
      .map((file) => ({
        path: file.virtualPath,
        size: file.bytes.byteLength,
        hash: createHash('sha256').update(file.bytes).digest('hex'),
      }))
      .sort((a, b) => Buffer.compare(Buffer.from(a.path), Buffer.from(b.path))),
  });
}
export function hasFields(value: object, fields: string[]): boolean {
  return (
    Object.keys(value).length === fields.length &&
    Object.keys(value).every((key) => fields.includes(key))
  );
}
export function sameAction(a: Readonly<Action>, b: Readonly<Action>): boolean {
  return (['id', 'caseId', 'epoch', 'kind', 'startedAt', 'limitMs', 'usedAtStart'] as const).every(
    (key) => a[key] === b[key],
  );
}
export function validateSourceAction(action: Readonly<Action>, c: Case) {
  if (
    !action ||
    Object.keys(action).sort().join(',') !== 'caseId,epoch,id,kind,limitMs,startedAt,usedAtStart' ||
    !uuid(action.id) ||
    action.caseId !== c.id ||
    action.kind !== 'tool' ||
    ![action.epoch, action.startedAt, action.limitMs, action.usedAtStart].every(
      (n) => Number.isSafeInteger(n) && n >= 0,
    ) ||
    action.limitMs < 1 ||
    action.limitMs > 60000 ||
    action.epoch > c.epoch ||
    action.usedAtStart > c.usedMs
  )
    fail('invalid-action-source');
  actionDeadlineAt(action);
}
