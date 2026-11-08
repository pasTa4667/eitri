import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, realpath, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { inflateSync } from 'node:zlib';
import {
  fauxProvider,
  fauxAssistantMessage,
  fauxToolCall,
} from '@earendil-works/pi-ai/providers/faux';
import { Controller } from '../src/controller.ts';
import { openRunningController } from './helpers/running-controller.ts';
import { repositoryId, virtualPath, sha256 } from '../src/workspace.ts';
import { checksum } from '../src/artifacts.ts';

const configuration = 'b'.repeat(64);
for (const mode of [
  'success',
  'missing-edit',
  'multiple-edits',
  'extra-fields',
  'forged-completed',
  'mutated-receipt',
  'invalid-configuration',
  'expired-action',
])
  test(`native Git checkpoint admission: ${mode}`, async (t) => {
    const directory = await realpath(await mkdtemp(join(tmpdir(), 'eitri-checkpoint-test-')));
    const policy = { project: 'demo', environment: 'demo', repository: 'fixture' };
    let controller: Controller;
    let edits = 0;
    let clockOffset = 0;
    const path = virtualPath('src/value.ts');
    const options = {
      directory,
      policy,
      clock: () => Date.now() + clockOffset,
      offlineWorkspace: {
        repositoryId: repositoryId(randomUUID()),
        regressionDirectory: virtualPath('regression'),
        baseline: [{ virtualPath: path, bytes: Buffer.from('A\n') }],
      },
      providerForCase: (id: string) => {
        const faux = fauxProvider({ tokensPerSecond: 100000 });
        const next = async () => {
          const view = (await controller.snapshot({ selected: id })).selected!;
          const c = view.case;
          if (c.phase === 'triage' || (c.phase === 'investigation' && c.base))
            return fauxAssistantMessage(
              fauxToolCall('complete_assessment', {
                phase: c.phase,
                expectedControlVersion: c.version,
                conclusion: 'progress',
                reason: 'Synthetic checkpoint integration',
                evidenceIds: view.checks.map((c) => c.id),
                proposal: 'Edit one file',
                paths: [path],
              }),
              { stopReason: 'toolUse' },
            );
          if (c.candidate) return fauxAssistantMessage('Done');
          return fauxAssistantMessage(
            fauxToolCall('run_check', {
              kind: c.phase === 'investigation' ? 'baseline' : 'checkpoint',
            }),
            { stopReason: 'toolUse' },
          );
        };
        faux.setResponses(Array.from({ length: 6 }, () => next));
        return { provider: faux.provider, modelId: faux.getModel().id };
      },
      check: async (request, source) => {
        assert(source);
        if (request.kind === 'baseline')
          return {
            type: 'completed',
            check: {
              kind: 'baseline',
              candidate: source.selection.revision,
              configuration,
              passed: true,
              simulated: true,
              outputs: [],
            },
          };
        if (mode !== 'missing-edit') {
          const receipt = await source.edit(source.selection.revision, {
            virtualPath: path,
            expectedHash: sha256(checksum(Buffer.from('A\n'))),
            bytes: Buffer.from('B\n'),
          });
          edits++;
          if (mode === 'mutated-receipt') {
            (receipt.checkpoint as { revision: string }).revision = 'f'.repeat(40);
            (receipt as { sha256: string }).sha256 = 'f'.repeat(64);
          }
          if (mode === 'multiple-edits') {
            await source.edit(receipt.checkpoint.revision, {
              virtualPath: path,
              expectedHash: sha256(checksum(Buffer.from('B\n'))),
              bytes: Buffer.from('C\n'),
            });
            edits++;
          }
        }
        if (mode === 'forged-completed') {
          const forged = {
            kind: 'checkpoint' as const,
            candidate: 'f'.repeat(40),
            configuration,
            passed: true,
            simulated: true as const,
            outputs: [],
          };
          Reflect.set(forged, 'simulated', false); // Deliberately violate the callback contract.
          return { type: 'completed', check: forged };
        }
        if (mode === 'expired-action') clockOffset = 61000;
        return {
          type: 'workspace-checkpoint',
          configuration: mode === 'invalid-configuration' ? 'invalid' : configuration,
          ...(mode === 'extra-fields' ? { candidate: 'f'.repeat(40) } : {}),
        };
      },
    } satisfies Parameters<typeof Controller.open>[0];
    controller = await openRunningController(options);
    t.after(async () => {
      await controller.close();
      await rm(directory, { recursive: true, force: true });
    });
    const { caseId: id } = await controller.command({
      requestId: randomUUID(),
      intent: {
        type: 'investigate',
        issue: {
          ...policy,
          id: 'checkpoint',
          title: 'Checkpoint',
          priority: 'high',
          status: 'unresolved',
          regressed: false,
          escalating: false,
        },
      },
    });
    const deadline = Date.now() + 10000;
    let selected;
    do {
      selected = (await controller.snapshot({ selected: id! })).selected!;
      if (selected.case.status === 'needs-attention') break;
      assert.ok(Date.now() < deadline, 'checkpoint did not settle');
      await new Promise((r) => setTimeout(r, 5));
    } while (Date.now() < deadline);
    assert.equal(selected.case.status, 'needs-attention');
    const success = mode === 'success' || mode === 'mutated-receipt';
    assert.equal(selected.case.phase, 'implementation');
    assert.equal(selected.checks.length, success ? 2 : 1);
    assert.equal(selected.case.candidate === null, !success);
    if (success) {
      const checkpoint = selected.checks[1];
      assert.equal(checkpoint.simulated, false);
      assert.equal(checkpoint.kind, 'checkpoint');
      if (checkpoint.simulated || checkpoint.kind !== 'checkpoint')
        assert.fail('real checkpoint required');
      assert.equal(checkpoint.passed, true);
      assert.deepEqual(checkpoint.artifacts, []);
      assert.equal(checkpoint.candidate, selected.case.candidate);
      assert.notEqual(checkpoint.candidate, selected.case.base);
      assert.equal(checkpoint.configuration, configuration);
      assert.equal(checkpoint.provenance.kind, 'workspace-checkpoint-v1');
      assert.equal(checkpoint.provenance.parentRevision, selected.case.base);
      assert.equal(checkpoint.provenance.sequence, 1);
      assert.equal(checkpoint.provenance.path, path);
      assert.equal(checkpoint.provenance.sourceSha256, checksum(Buffer.from('B\n')));
      assert.match(checkpoint.provenance.tree, /^[0-9a-f]{40}$/);
      assert.match(checkpoint.provenance.manifestDigest, /^[0-9a-f]{64}$/);
      assert.equal(edits, 1);
      const repo = join(
        directory,
        'workspaces/repositories',
        options.offlineWorkspace.repositoryId + '.git',
      );
      const oid = checkpoint.candidate;
      const object = inflateSync(
        await readFile(join(repo, 'objects', oid.slice(0, 2), oid.slice(2))),
      );
      assert.equal(createHash('sha1').update(object).digest('hex'), oid);
      const commit = object.subarray(object.indexOf(0) + 1).toString();
      assert.ok(
        commit.startsWith(`tree ${checkpoint.provenance.tree}\nparent ${selected.case.base}\n`),
      );
    }
    const before = selected;
    await controller.close();
    controller = await openRunningController(options);
    const reopened = (await controller.snapshot({ selected: id! })).selected!;
    assert.deepEqual(reopened.checks, before.checks);
    assert.equal(reopened.case.candidate, before.case.candidate);
    assert.equal(reopened.case.status, 'needs-attention');
  });
