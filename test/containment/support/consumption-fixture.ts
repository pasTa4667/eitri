import assert from 'node:assert/strict';
import type { TestContext } from 'node:test';
import { mkdtemp, mkdir, realpath, rm, writeFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { frozenBrowserRequest } from '../../../src/containment/browser/index.ts';
import type {
  FrozenBrowserConsumptionJournal,
  FrozenBrowserJournal,
} from '../../../src/containment/browser/types.ts';
import {
  WorkspaceStore,
  caseId,
  repositoryId,
  virtualPath,
  sha256,
} from '../../../src/workspace.ts';
import { journalRows } from '../../controller-worker-association-fixture.ts';
import { dockerTranscript, useDocker } from './docker-transcript.ts';
import { openConsumption, openDirect } from '../../../src/containment/browser/worker-journal.ts';

export function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}
export async function consumptionFixture(t: TestContext, mode = 'normal') {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'eitri-worker-consumption-')));
  const workspaceRoot = join(root, 'workspace'),
    directory = join(root, 'validator');
  for (const path of [workspaceRoot, directory]) await mkdir(path, { mode: 0o700 });
  // Crash-worker children rebuild the same engine from `join(directory, '..', 'transcript.json')`.
  const statePath = join(root, 'transcript.json');
  await writeFile(statePath, JSON.stringify({ mode, calls: [] }));
  const docker = dockerTranscript(statePath);
  useDocker(t, docker);
  const workspace = await WorkspaceStore.open({
    directory: workspaceRoot,
    regressionDirectory: virtualPath('test/regression'),
  });
  const cid = caseId(randomUUID());
  const provisioned = await workspace.provision({
    caseId: cid,
    repositoryId: repositoryId(randomUUID()),
    baseline: [
      {
        virtualPath: virtualPath('src/index.html'),
        bytes: Buffer.from('<button id="run">Run</button><output id="result"></output>'),
      },
    ],
  });
  assert.equal(provisioned.state, 'ready');
  if (provisioned.state !== 'ready') throw Error('not-ready');
  const frozen = await workspace.freeze(cid, provisioned.checkpoint.revision);
  const raw = await openDirect({ workspace, directory });
  await raw.close();
  const { meta } = journalRows(directory);
  const expectedIdentity = {
    ownerId: String(meta.owner),
    configurationDigest: sha256(meta.configurationDigest),
  };
  const options = { directory, workspace, expectedIdentity };
  const request = frozenBrowserRequest({
    frozen,
    action: { caseId: cid, actionId: randomUUID(), epoch: 1 },
    scenarioId: 'synthetic-click-v1',
    role: 'baseline',
    allowanceMs: 60000,
  });
  const handles: FrozenBrowserJournal[] = [];
  t.after(async () => {
    try {
      await Promise.all(handles.map((h) => h.close()));
      await workspace.close();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
  const open = async (): Promise<FrozenBrowserConsumptionJournal> => {
    const handle = await openConsumption(options);
    handles.push(handle);
    return handle;
  };
  const journal = await open();
  const accepted = await journal.accept(request, () => true);
  return {
    root,
    directory,
    workspace,
    options,
    request,
    accepted,
    journal,
    open,
    docker,
    async state(): Promise<{ calls: string[][]; image?: boolean; container?: unknown }> {
      return JSON.parse(await readFile(statePath, 'utf8'));
    },
  };
}
