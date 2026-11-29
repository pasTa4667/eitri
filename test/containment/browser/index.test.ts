// The contained browser validator through its interface (ADR-0009): role-shaped capabilities on one
// journal location, the bootstrap, and the direct validator. Only index.ts is imported from src/.
import test from 'node:test';
import type { TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, realpath, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import {
  DirectValidator,
  WorkerJournal,
  createWorkerJournal,
  frozenBrowserRequest,
} from '../../../src/containment/browser/index.ts';
import { WorkspaceStore, caseId, repositoryId, virtualPath } from '../../../src/workspace.ts';
import { dockerTranscript } from '../support/docker-transcript.ts';

async function setup(t: TestContext) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'eitri-browser-interface-')));
  const directory = join(root, 'journal');
  await mkdir(directory, { mode: 0o700 });
  await mkdir(join(root, 'workspace'), { mode: 0o700 });
  const statePath = join(root, 'transcript.json');
  await writeFile(statePath, JSON.stringify({ mode: 'normal', calls: [] }));
  const docker = dockerTranscript(statePath);
  const workspace = await WorkspaceStore.open({
    directory: join(root, 'workspace'),
    regressionDirectory: virtualPath('test/regression'),
  });
  t.after(async () => {
    try {
      await workspace.close();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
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
  if (provisioned.state !== 'ready') throw Error('not-ready');
  const frozen = await workspace.freeze(cid, provisioned.checkpoint.revision);
  const request = (actionId = randomUUID()) =>
    frozenBrowserRequest({
      frozen,
      action: { caseId: cid, actionId, epoch: 1 },
      scenarioId: 'synthetic-click-v1',
      role: 'baseline',
      allowanceMs: 60000,
    });
  return { directory, docker, workspace, request };
}

test('createWorkerJournal bootstraps a journal and returns the identity that pins it', async (t) => {
  const { directory, docker } = await setup(t);
  const identity = await createWorkerJournal(directory);
  assert.deepEqual(Object.keys(identity).sort(), ['configurationDigest', 'ownerId']);
  assert.deepEqual(await createWorkerJournal(directory), identity);
  const inventory = await new WorkerJournal({ directory, identity }).inventory();
  assert.equal(inventory.ownerId, identity.ownerId);
  assert.equal(inventory.configurationDigest, identity.configurationDigest);
  assert.deepEqual(inventory.runs, []);
  assert.equal(docker.commands, 0);
});

test('a journal pinned to another identity is refused for every role', async (t) => {
  const { directory, workspace, request } = await setup(t);
  const identity = await createWorkerJournal(directory);
  const journal = new WorkerJournal({
    directory,
    identity: { ...identity, ownerId: randomUUID() },
  });
  const key = {
    acceptanceId: randomUUID(),
    runId: randomUUID(),
    requestDigest: identity.configurationDigest,
  };
  const refused = { code: 'worker-journal-identity-mismatch' };
  await assert.rejects(journal.inventory(), refused);
  await assert.rejects(
    journal.accept(request(), () => true),
    refused,
  );
  await assert.rejects(journal.consumer({ workspace }), refused);
  await assert.rejects(journal.consumedReport(key), refused);
  await assert.rejects(journal.selection(request().action), refused);
});

test('a journal without an identity is refused for every role', async (t) => {
  const { directory, workspace, request } = await setup(t);
  const identity = await createWorkerJournal(directory);
  const journal = new WorkerJournal({
    directory,
    identity: undefined as unknown as typeof identity,
  });
  const key = {
    acceptanceId: randomUUID(),
    runId: randomUUID(),
    requestDigest: identity.configurationDigest,
  };
  const refused = { code: 'worker-journal-identity-required' };
  await assert.rejects(journal.inventory(), refused);
  await assert.rejects(
    journal.accept(request(), () => true),
    refused,
  );
  await assert.rejects(journal.consumer({ workspace }), refused);
  await assert.rejects(journal.consumedReport(key), refused);
  await assert.rejects(journal.selection(request().action), refused);
  await assert.rejects(journal.reconcile(key, { workspace }), refused);
});

test('accept records an acceptance only under current authority', async (t) => {
  const { directory, request, docker } = await setup(t);
  const journal = new WorkerJournal({ directory, identity: await createWorkerJournal(directory) });
  await assert.rejects(
    journal.accept(request(), () => {
      throw Object.assign(Error('revoked'), { code: 'revoked' });
    }),
    { code: 'revoked' },
  );
  assert.deepEqual((await journal.inventory()).runs, []);
  const wanted = request();
  const accepted = await journal.accept(wanted, () => true);
  assert.deepEqual(accepted.request, wanted);
  assert.deepEqual(await journal.selection(wanted.action), {
    kind: 'accepted-unconsumed',
    acceptance: accepted,
  });
  assert.equal(docker.commands, 0);
});

test('only the consumer executes; history reads and reconciliation follow the consumed run', async (t) => {
  const { directory, workspace, docker, request } = await setup(t);
  const journal = new WorkerJournal({ directory, identity: await createWorkerJournal(directory) });
  const wanted = request();
  const consumer = await journal.consumer({ workspace, docker });
  let consumption;
  try {
    // The consumer holds the journal exclusively until it closes.
    await assert.rejects(journal.inventory(), { code: 'validator-already-open' });
    const accepted = await consumer.accept(wanted, () => true);
    consumption = await consumer.consume(accepted, () => 60000, new AbortController().signal);
  } finally {
    await consumer.close();
  }
  assert.deepEqual(consumption.run.outcome, { kind: 'baseline-reproduced' });
  assert.ok(docker.commands > 0);
  const key = {
    acceptanceId: consumption.acceptanceId,
    runId: consumption.run.runId,
    requestDigest: consumption.run.requestDigest,
  };
  const report = await journal.consumedReport(key);
  assert.equal(report.state, 'settled');
  const selection = await journal.selection(wanted.action);
  assert.equal(selection?.kind, 'consumed');
  assert.deepEqual(selection?.kind === 'consumed' && selection.history, report);
  const commands = docker.commands;
  const reconciled = await journal.reconcile(key, { workspace, docker });
  assert.equal(reconciled.acceptanceId, key.acceptanceId);
  assert.equal(reconciled.run.cleanup.kind, 'owned-removed');
  assert.equal(docker.commands, commands, 'settled cleanup needs no Docker command');
});

test('the direct validator runs one synthetic request to a settled report', async (t) => {
  const { directory, workspace, docker, request } = await setup(t);
  const validator = await DirectValidator.open({ directory, workspace, docker });
  try {
    const report = await validator.validate(request(), new AbortController().signal);
    assert.deepEqual(report.outcome, { kind: 'baseline-reproduced' });
    assert.equal(report.cleanup.kind, 'owned-removed');
  } finally {
    await validator.close();
  }
});
