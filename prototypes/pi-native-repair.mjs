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
import { validateNativeDiagnostic } from './pi-native-diagnostics.mjs';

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

export const nativeLiveTestingGateResult = Object.freeze({
  ...nativeLiveRepairResult,
  scope: 'dedicated-pi-native-testing-gate',
  verdict: 'native-testing-gate-pass',
  requests: 8,
  toolExecutions: 8,
  testingGateVerified: true,
  publicationEnabled: false,
});

export function runNativeLiveTestingGateProbe(options) {
  return runNativeLiveRepairProbe({ ...options, testingGate: true });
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
export const nativeTestingGateProgress = Object.freeze([...nativeRepairProgress, 'model']);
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
  return { type: 'workspace-checkpoint', configuration };
}

export async function runNativeLiveRepairProbe(options) {
  let stage = 'repair-prepare',
    failureStage;
  const diagnostic = {
    at(value) {
      stage = value;
    },
    capture(value = stage) {
      validateNativeDiagnostic({ failureStage: value });
      failureStage ??= value;
    },
  };
  try {
    return await runRepair(options, diagnostic);
  } catch (error) {
    // Controller/tool errors may be absorbed into Needs attention. Capture them at their
    // boundary and emit only once, after controller/helper drainage, without private data.
    options.onDiagnostic?.(failureStage ?? stage);
    throw error;
  }
}

async function runRepair(
  {
    directory,
    profileHome,
    signal,
    onProgress,
    onSpawn,
    fixtureDirectory,
    stream = streamNativeLiveProbe,
    testingAssessment = false,
    testingGate = false,
  },
  diagnostic,
) {
  assert.equal(typeof testingAssessment, 'boolean');
  assert.equal(typeof testingGate, 'boolean');
  assert.ok(!(testingGate && testingAssessment));
  const expectedRequests = testingGate ? 8 : 7;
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
        async (request, opts) => {
          diagnostic.at('repair-model-stream');
          try {
            const result = await stream(request, {
              ...opts,
              fixture: testingGate
                ? 'testing-gate-fixture'
                : testingAssessment
                  ? 'testing-fixture'
                  : 'repair-fixture',
              profileHome,
              onDiagnostic: (stage) => diagnostic.capture(stage),
            });
            diagnostic.at('repair-native-settlement');
            return result;
          } catch (error) {
            diagnostic.capture();
            throw error;
          }
        },
        {
          before: (request) => {
            diagnostic.at('repair-model-admission');
            try {
              check();
              assert.ok(requests.length <= expectedRequests);
              nativeRepairStep(request.context, id, testingGate);
              onProgress?.('model');
            } catch (error) {
              diagnostic.capture();
              throw error;
            }
          },
          onSpawn,
        },
      ),
    readFixture: async (id, actionSignal) => {
      diagnostic.at('repair-read');
      try {
        check();
        actionSignal.throwIfAborted();
        assert.equal(++readCount, 1);
        assert.equal(requests.length, 2);
        await pause(id);
        return capturedRead;
      } catch (error) {
        diagnostic.capture();
        throw error;
      }
    },
    fault: (point, id) => {
      if (point === 'after-check-receipt') pause(id);
    },
    check: async (request, selected) => {
      const stage = ['repair-baseline-check', 'repair-checkpoint', 'repair-candidate-check'][
        checkCount
      ];
      diagnostic.at(stage ?? 'repair-native-settlement');
      try {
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
        diagnostic.at('repair-native-settlement');
        return result;
      } catch (error) {
        diagnostic.capture();
        throw error;
      }
    },
  };
  const open = async () => {
    diagnostic.at('repair-open');
    check();
    await reconcileNativeResources(store);
    controller = await Controller.open(options);
    // This bounded harness is already explicitly opted in; restart is never activation.
    await controller.command({
      requestId: randomUUID(),
      expectedControlVersion: (await controller.snapshot()).workflow.version,
      intent: { type: 'start-workflow' },
    });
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
    diagnostic.at('repair-evidence-verification');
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
      diagnostic.at('repair-pause-verification');
      await pauses[i];
      assert.equal(requests.length, count);
      assert.equal(readCount, 1);
      assert.equal(checkCount, i);
      assert.equal(paused.checks.length, i);
      assert.ok(paused.case.usedMs >= previousUsed && paused.case.usedMs < 240000);
      previousUsed = paused.case.usedMs;
      const evidence = await verify(paused);
      diagnostic.at('repair-close');
      await controller.close();
      await open();
      diagnostic.at('repair-reopen-verification');
      const reopened = await view(caseId);
      assert.equal(reopened.case.status, 'paused');
      assert.deepEqual(counters(reopened), counters(paused));
      assert.deepEqual(reopened.messages, paused.messages);
      assert.deepEqual(reopened.checks, paused.checks);
      assert.deepEqual(reopened.artifacts, paused.artifacts);
      assert.deepEqual(await verify(reopened), evidence);
      assert.equal(requests.length, count);
      diagnostic.at('repair-continue');
      await controller.command({
        requestId: randomUUID(),
        expectedControlVersion: reopened.case.version,
        intent: { type: 'continue', caseId },
      });
    }
    const done = await parked(caseId);
    diagnostic.at('repair-final-verification');
    assert.equal(done.case.status, 'needs-attention');
    assert.equal(done.case.reason, testingGate ? 'publication-not-enabled' : 'assessment-required');
    assert.equal(done.case.phase, testingGate ? 'publication' : 'implementation');
    assert.equal(requests.length, expectedRequests);
    assert.equal(checkCount, 3);
    assert.equal(readCount, 1);
    assert.equal(new Set(requests.map((r) => r.actionId)).size, expectedRequests);
    const step = nativeRepairStep(requests.at(-1).context, caseId, testingGate);
    const assistants = done.messages
      .flatMap((m) => m.data?.messages ?? [])
      .filter((m) => m.role === 'assistant');
    assert.equal(assistants.length, expectedRequests);
    assert.equal(assistants.at(-1).stopReason, testingGate ? 'toolUse' : 'stop');
    const finalText = assistants
      .at(-1)
      .content.filter((b) => b.type === 'text')
      .map((b) => b.text)
      .join('')
      .trim();
    if (testingGate) {
      const call = assistants.at(-1).content.filter((b) => b.type === 'toolCall');
      assert.equal(call.length, 1);
      assert.equal(call[0].name, step.toolName);
      assert.deepEqual(call[0].arguments, step.toolArguments);
      const assessments = done.messages
        .filter((m) => m.kind === 'eitri.assessment')
        .map((m) => m.data);
      assert.deepEqual(
        assessments.map((a) => a.phase),
        ['triage', 'investigation', 'implementation', 'testing'],
      );
      const receiptIds = ['baseline', 'checkpoint', 'browser'].map(
        (kind) => done.checks.find((c) => c.kind === kind).id,
      );
      for (const assessment of assessments.slice(-2)) {
        assert.equal(assessment.candidate, done.case.candidate);
        assert.deepEqual(assessment.evidenceIds, receiptIds);
      }
    } else if (testingAssessment) {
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
    assert.equal(done.checks.find((c) => c.kind === 'checkpoint').simulated, false);
    assert.notEqual(done.case.base, done.case.candidate);
    assert.equal(done.case.usedMs + done.case.remainingMs, 240000);
    assert.ok(done.case.usedMs >= previousUsed);
    assert.equal(done.case.attempt, 1);
    assert.equal(done.case.repairs, 0);
    const evidence = await verify(done);
    assert.equal(evidence.length, 2);
    diagnostic.at('repair-close');
    await controller.close();
    await open();
    diagnostic.at('repair-reopen-verification');
    const final = await view(caseId);
    // Reopening fences stale execution by advancing the epoch, without redispatch.
    assert.equal(final.case.epoch, done.case.epoch + 1);
    assert.deepEqual(final, { ...done, case: { ...done.case, epoch: final.case.epoch } });
    assert.deepEqual(await verify(final), evidence);
    assert.equal(requests.length, expectedRequests);
    assert.equal(checkCount, 3);
    check();
  } catch (error) {
    diagnostic.capture();
    throw error;
  } finally {
    signal?.removeEventListener('abort', cancel);
    diagnostic.at('repair-close');
    await controller?.close();
  }
  return {
    ...(testingGate
      ? nativeLiveTestingGateResult
      : testingAssessment
        ? nativeLiveTestingResult
        : nativeLiveRepairResult),
  };
}
