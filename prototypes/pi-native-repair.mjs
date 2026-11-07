import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { Controller } from '../src/controller.ts';
import { checksum } from '../src/artifacts.ts';
import { nativeProbeProvider } from './pi-native-provider.mjs';
import { streamNativeLiveProbe } from './pi-native-stream.mjs';
import { reconcileNativeResources } from './pi-native-resources.mjs';
import { nativeReadResult } from './pi-native-read.mjs';
import { prepareNativeCheck, consumeNativeCheck, verifyNativeCheck } from './pi-native-check.mjs';
import { reviewedNativePatch, nativeRepairStep } from './pi-native-repair-policy.mjs';
import { nativeTestingEvidence, validateNativeTestingAssessment } from './pi-native-testing.mjs';
import { applicationVariant } from '../scripts/profile-reconciliation/application.mjs';

export const nativeLiveRepairResult = Object.freeze({
  scope: 'dedicated-pi-native-repair',
  verdict: 'native-repair-pass',
  provider: 'openai-codex',
  model: 'gpt-6.1-sol',
  requests: 7,
  toolExecutions: 6,
  sourceEdits: 1,
  scriptedPatch: true,
  protectedChecks: 2,
  resultVerified: true,
  paused: true,
  reopened: true,
  budgetPreserved: true,
  disposed: true,
});
export const nativeLiveTestingResult = Object.freeze({
  ...nativeLiveRepairResult,
  scope: 'dedicated-pi-native-testing',
  verdict: 'native-testing-pass',
  testingAssessmentSaved: true,
  assessmentOnly: true,
});

export function runNativeLiveTestingProbe(options) {
  return runNativeLiveRepairProbe({ ...options, testingAssessment: true });
}

export const nativeRepairProgress = Object.freeze([
  'model',
  'model',
  'tool',
  'model',
  'tool',
  'model',
  'model',
  'tool',
  'model',
  'tool',
  'model',
]);
const manifest = (files) =>
  files.map((f) => ({ path: f.virtualPath, size: f.bytes.length, sha256: checksum(f.bytes) }));

// Trusted fixed recipe only. No CLI/model input can select edit paths or bytes.
export async function checkpointNativeRepair(request, source, configuration) {
  assert.equal(request.kind, 'checkpoint');
  request.signal.throwIfAborted();
  const files = await source.readSelected();
  assert.equal(
    applicationVariant('fixture-profile-v1', manifest(files)),
    'baseline-with-regressions',
  );
  const patch = reviewedNativePatch(files.find((f) => f.virtualPath === 'src/lib/errors.js'));
  assert.equal(
    applicationVariant(
      'fixture-profile-v1',
      manifest(files.map((f) => (f.virtualPath === patch.virtualPath ? patch : f))),
    ),
    'scripted-candidate',
  );
  request.signal.throwIfAborted();
  const receipt = await source.edit(source.selection.revision, patch);
  request.signal.throwIfAborted();
  assert.notEqual(receipt.checkpoint.revision, source.selection.revision);
  assert.deepEqual(await source.readSelected(), files);
  return {
    type: 'completed',
    check: {
      kind: 'checkpoint',
      candidate: receipt.checkpoint.revision,
      configuration,
      passed: true,
      simulated: true,
      outputs: [],
    },
  };
}

export async function runNativeLiveRepairProbe({
  directory,
  profileHome,
  signal,
  onProgress,
  onDiagnostic,
  onSpawn,
  fixtureDirectory,
  stream = streamNativeLiveProbe,
  testingAssessment = false,
}) {
  assert.equal(typeof testingAssessment, 'boolean');
  signal?.throwIfAborted();
  assert.deepEqual(await readdir(directory), []);
  const store = join(directory, 'native');
  await mkdir(store, { mode: 0o700 });
  const prepared = await prepareNativeCheck(store, fixtureDirectory);
  const source = prepared.offlineWorkspace.baseline.find(
    (f) => f.virtualPath === 'src/lib/errors.js',
  );
  const capturedRead = nativeReadResult(source.bytes);
  const requests = [];
  const deadline = performance.now() + 235000;
  const check = () => {
    signal?.throwIfAborted();
    assert.ok(performance.now() < deadline);
  };
  let controller,
    readCount = 0,
    checkCount = 0;
  const pauses = [];
  const policy = {
    project: 'native-probe',
    environment: 'validation',
    repository: 'no-repository',
  };
  const pause = (id) => {
    check();
    onProgress?.('tool');
    const promise = controller.command({
      requestId: randomUUID(),
      intent: { type: 'pause', caseId: id },
    });
    pauses.push(promise);
    void promise.catch(() => {});
    return promise;
  };
  const options = {
    ...prepared,
    directory: store,
    policy,
    allowanceMs: 240000,
    clock: () => Math.floor(performance.timeOrigin + performance.now()),
    providerForCase: (id) =>
      nativeProbeProvider(
        store,
        id,
        requests,
        (request, opts) =>
          stream(request, {
            ...opts,
            fixture: testingAssessment ? 'testing-fixture' : 'repair-fixture',
            profileHome,
            onDiagnostic,
          }),
        {
          before: (request) => {
            check();
            assert.ok(requests.length <= 7);
            nativeRepairStep(request.context, id);
            onProgress?.('model');
          },
          onSpawn,
        },
      ),
    readFixture: async (id, actionSignal) => {
      check();
      actionSignal.throwIfAborted();
      assert.equal(++readCount, 1);
      assert.equal(requests.length, 2);
      await pause(id);
      return capturedRead;
    },
    fault: (point, id) => {
      if (point === 'after-check-receipt') pause(id);
    },
    check: async (request, selected) => {
      check();
      assert.equal(request.kind, ['baseline', 'checkpoint', 'browser'][checkCount++]);
      assert.equal(requests.length, [3, 5, 6][checkCount - 1]);
      const result =
        request.kind === 'checkpoint'
          ? await checkpointNativeRepair(
              request,
              selected,
              prepared.offlineWorkerJournal.configurationDigest,
            )
          : await consumeNativeCheck(request, selected, request.kind);
      check();
      return result;
    },
  };
  const open = async () => {
    check();
    await reconcileNativeResources(store);
    controller = await Controller.open(options);
  };
  const view = async (id) => (await controller.snapshot({ selected: id })).selected;
  const counters = (s) => [s.case.usedMs, s.case.remainingMs, s.case.attempt, s.case.repairs];
  const parked = async (id) => {
    while (true) {
      check();
      const s = await view(id);
      if (['paused', 'needs-attention'].includes(s.case.status)) return s;
      await delay(10, undefined, { signal });
    }
  };
  const verify = async (selected) => {
    const evidence = [];
    for (const kind of ['baseline', 'browser']) {
      const checks = selected.checks.filter((c) => c.kind === kind);
      if (!checks.length) continue;
      const item = await verifyNativeCheck(controller, { ...selected, checks }, kind);
      const transfer = item.history.history.value.report.evidence.provenance.transfer;
      const expected = kind === 'baseline' ? source.bytes : reviewedNativePatch(source).bytes;
      assert.equal(transfer.find((f) => f.path === source.virtualPath).sha256, checksum(expected));
      evidence.push(item);
    }
    return evidence;
  };
  const cancel = () => {
    void controller?.close().catch(() => {});
  };
  signal?.addEventListener('abort', cancel, { once: true });
  try {
    await open();
    const { caseId } = await controller.command({
      requestId: randomUUID(),
      intent: {
        type: 'investigate',
        issue: {
          ...policy,
          id: 'bounded-reviewed-repair',
          title: 'Bounded reviewed profile-name repair',
          priority: 'high',
          status: 'unresolved',
          regressed: false,
          escalating: false,
        },
      },
    });
    let previousUsed = 0;
    for (const [i, count] of [2, 3, 5, 6].entries()) {
      const paused = await parked(caseId);
      assert.equal(paused.case.status, 'paused');
      await pauses[i];
      assert.equal(requests.length, count);
      assert.equal(readCount, 1);
      assert.equal(checkCount, i);
      assert.equal(paused.checks.length, i);
      assert.ok(paused.case.usedMs >= previousUsed && paused.case.usedMs < 240000);
      previousUsed = paused.case.usedMs;
      const evidence = await verify(paused);
      await controller.close();
      await open();
      const reopened = await view(caseId);
      assert.equal(reopened.case.status, 'paused');
      assert.deepEqual(counters(reopened), counters(paused));
      assert.deepEqual(reopened.messages, paused.messages);
      assert.deepEqual(reopened.checks, paused.checks);
      assert.deepEqual(reopened.artifacts, paused.artifacts);
      assert.deepEqual(await verify(reopened), evidence);
      assert.equal(requests.length, count);
      await controller.command({
        requestId: randomUUID(),
        expectedControlVersion: reopened.case.version,
        intent: { type: 'continue', caseId },
      });
    }
    const done = await parked(caseId);
    assert.equal(done.case.status, 'needs-attention');
    assert.equal(done.case.reason, 'assessment-required');
    assert.equal(done.case.phase, 'implementation');
    assert.equal(requests.length, 7);
    assert.equal(checkCount, 3);
    assert.equal(readCount, 1);
    assert.equal(new Set(requests.map((r) => r.actionId)).size, 7);
    const step = nativeRepairStep(requests.at(-1).context, caseId);
    const assistants = done.messages
      .flatMap((m) => m.data?.messages ?? [])
      .filter((m) => m.role === 'assistant');
    assert.equal(assistants.length, 7);
    assert.equal(assistants.at(-1).stopReason, 'stop');
    const finalText = assistants
      .at(-1)
      .content.filter((b) => b.type === 'text')
      .map((b) => b.text)
      .join('')
      .trim();
    if (testingAssessment) {
      const assessment = validateNativeTestingAssessment(
        finalText,
        nativeTestingEvidence(requests.at(-1).context, caseId),
      );
      assert.equal(assessment.baselineRevision, done.case.base);
      assert.equal(assessment.candidateRevision, done.case.candidate);
      for (const [kind, prefix] of [
        ['baseline', 'baseline'],
        ['browser', 'candidate'],
      ]) {
        const receipt = done.checks.find((c) => c.kind === kind);
        assert.equal(assessment[`${prefix}ReceiptId`], receipt.id);
        assert.equal(assessment.configuration, receipt.configuration);
        assert.deepEqual(assessment[`${prefix}ArtifactIds`], receipt.artifacts);
      }
      assert.equal(
        assessment.checkpointReceiptId,
        done.checks.find((c) => c.kind === 'checkpoint').id,
      );
    } else assert.equal(finalText, step.expectedReply);
    assert.equal(done.checks.length, 3);
    assert.equal(done.artifacts.length, 2);
    assert.equal(done.checks.find((c) => c.kind === 'checkpoint').simulated, true);
    assert.notEqual(done.case.base, done.case.candidate);
    assert.equal(done.case.usedMs + done.case.remainingMs, 240000);
    assert.ok(done.case.usedMs >= previousUsed);
    assert.equal(done.case.attempt, 1);
    assert.equal(done.case.repairs, 0);
    const evidence = await verify(done);
    assert.equal(evidence.length, 2);
    await controller.close();
    await open();
    const final = await view(caseId);
    // Reopening fences stale execution by advancing the epoch, without redispatch.
    assert.equal(final.case.epoch, done.case.epoch + 1);
    assert.deepEqual(final, { ...done, case: { ...done.case, epoch: final.case.epoch } });
    assert.deepEqual(await verify(final), evidence);
    assert.equal(requests.length, 7);
    assert.equal(checkCount, 3);
    check();
  } finally {
    signal?.removeEventListener('abort', cancel);
    await controller?.close();
  }
  return { ...(testingAssessment ? nativeLiveTestingResult : nativeLiveRepairResult) };
}
