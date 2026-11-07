import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { writeSync } from 'node:fs';
import { mkdtemp, realpath, rmdir } from 'node:fs/promises';
import { tmpdir, userInfo } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { withProfileProbe } from '../prototypes/pi-profile-login.mjs';
import { runControlledTurn, toolTurnResult } from '../prototypes/pi-controlled-turn.mjs';
import { JsonLines } from '../prototypes/pi-stream-protocol.mjs';
import { sdkRoot, verifyInstalledSources } from '../prototypes/pi-stream.mjs';
import {
  runNativeLiveProbe,
  nativeLiveResult,
  runNativeLiveReadProbe,
  nativeLiveReadResult,
  runNativeLiveCheckProbe,
  nativeLiveCheckResult,
  runNativeLiveWorkflowProbe,
  nativeLiveWorkflowResult,
  runNativeLiveDiagnosisProbe,
  nativeLiveDiagnosisResult,
} from '../prototypes/pi-native-live.mjs';
import { validateNativeDiagnostic } from '../prototypes/pi-native-diagnostics.mjs';

import {
  runNativeLiveRepairProbe,
  nativeLiveRepairResult,
  nativeRepairProgress,
  runNativeLiveTestingProbe,
  nativeLiveTestingResult,
  runNativeLiveTestingGateProbe,
  nativeLiveTestingGateResult,
  nativeTestingGateProgress,
} from '../prototypes/pi-native-repair.mjs';

const testingGate = process.argv[2] === '--native-testing-gate';
const testing = process.argv[2] === '--native-testing';
const repair = testingGate || testing || process.argv[2] === '--native-repair';
const diagnosis = process.argv[2] === '--native-diagnosis';
const workflow = diagnosis || process.argv[2] === '--native-workflow';
const fixtureRead = process.argv[2] === '--native-read';
const fixtureCheck = process.argv[2] === '--native-check';
const needsWorker = repair || fixtureCheck || workflow;
const native = repair || workflow || fixtureCheck || fixtureRead || process.argv[2] === '--native';
const nativeFlag = testingGate
  ? '--native-testing-gate'
  : testing
    ? '--native-testing'
    : repair
      ? '--native-repair'
      : diagnosis
        ? '--native-diagnosis'
        : workflow
          ? '--native-workflow'
          : fixtureCheck
            ? '--native-check'
            : fixtureRead
              ? '--native-read'
              : '--native';
const expectedResult = testingGate
  ? nativeLiveTestingGateResult
  : testing
    ? nativeLiveTestingResult
    : repair
      ? nativeLiveRepairResult
      : diagnosis
        ? nativeLiveDiagnosisResult
        : workflow
          ? nativeLiveWorkflowResult
          : fixtureCheck
            ? nativeLiveCheckResult
            : fixtureRead
              ? nativeLiveReadResult
              : native
                ? nativeLiveResult
                : toolTurnResult;
const commandName = testingGate
  ? 'test:pi-native-testing-gate'
  : testing
    ? 'test:pi-native-testing'
    : repair
      ? 'test:pi-native-repair'
      : diagnosis
        ? 'test:pi-native-diagnosis'
        : workflow
          ? 'test:pi-native-workflow'
          : fixtureCheck
            ? 'test:pi-native-check'
            : fixtureRead
              ? 'test:pi-native-read'
              : native
                ? 'test:pi-native'
                : 'test:pi-tool';
const failure = {
  scope: expectedResult.scope,
  verdict: 'sign-in-required',
};
const emit = (value) => writeSync(1, `${JSON.stringify(value)}\n`);

async function probe() {
  const controller = new AbortController();
  const cancel = () => controller.abort();
  process.on('SIGINT', cancel);
  process.on('SIGTERM', cancel);
  // Standalone mode owns auth here; native mode's sole-auth helpers exit on IPC disconnect.
  // Hard interruption may lose the login. No success or automatic retry follows.
  const timer = setTimeout(() => process.exit(1), repair ? 240_000 : 120_000);
  try {
    await verifyInstalledSources();
    const result = native
      ? await (
          testingGate
            ? runNativeLiveTestingGateProbe
            : testing
              ? runNativeLiveTestingProbe
              : repair
                ? runNativeLiveRepairProbe
                : diagnosis
                  ? runNativeLiveDiagnosisProbe
                  : workflow
                    ? runNativeLiveWorkflowProbe
                    : fixtureCheck
                      ? runNativeLiveCheckProbe
                      : fixtureRead
                        ? runNativeLiveReadProbe
                        : runNativeLiveProbe
        )({
          directory: process.cwd(),
          profileHome: process.env.EITRI_PI_TOOL_HOME,
          signal: controller.signal,
          onProgress: (progress) => emit({ progress }),
          onDiagnostic: (failureStage) => emit({ failureStage }),
        })
      : await withProfileProbe(process.env.EITRI_PI_TOOL_HOME, async ({ authPath }) => {
          controller.signal.throwIfAborted();
          const { ModelRuntime } = await import(`${sdkRoot}/dist/index.js`);
          const runtime = await ModelRuntime.create({
            authPath,
            modelsPath: null,
            allowModelNetwork: false,
            refreshOnCreate: false,
            signal: controller.signal,
          });
          return runControlledTurn(runtime, {
            signal: controller.signal,
            onProgress: (progress) => emit({ progress }),
          });
        });
    emit(result);
    return 0;
  } catch {
    // No raw provider errors, tokens, transcript, callback URLs or response bodies.
    emit(failure);
    return 1;
  } finally {
    clearTimeout(timer);
    controller.abort();
    // Keep signal handlers until process.exit; SDK signal-exit may re-signal cancellation.
  }
}

async function launch() {
  const home = await realpath(await mkdtemp(join(tmpdir(), 'eitri-pi-tool-')));
  try {
    const actualHome = resolve(userInfo().homedir);
    const child = spawn(
      process.execPath,
      [fileURLToPath(import.meta.url), ...(native ? [nativeFlag] : []), '--run'],
      {
        cwd: home,
        stdio: ['ignore', 'pipe', 'ignore'],
        env: {
          // Only the check controller's Docker client needs the existing OrbStack context.
          // Inference helpers still receive separate empty homes and the unchanged allowlist.
          HOME: needsWorker ? actualHome : home,
          PATH: needsWorker ? '/usr/local/bin:/usr/bin:/bin' : '/usr/bin:/bin',
          PI_CODING_AGENT_DIR: join(actualHome, 'Library', 'Application Support', 'eitri', 'pi'),
          EITRI_PI_TOOL_HOME: actualHome,
          EITRI_PI_TOOL_CHILD: '1',
          PI_OFFLINE: '1',
          PI_SKIP_VERSION_CHECK: '1',
          PI_TELEMETRY: '0',
        },
      },
    );
    let failed = false,
      terminal,
      bytes = 0,
      progressCount = 0,
      diagnosticCount = 0;
    const decoder = new JsonLines();
    const cancel = () => {
      failed = true;
      child.kill('SIGKILL');
    };
    const timer = setTimeout(cancel, repair ? 245_000 : 125_000);
    process.on('SIGINT', cancel);
    process.on('SIGTERM', cancel);
    try {
      const exit = await new Promise((settle) => {
        child.on('error', cancel);
        child.stdout.on('error', cancel);
        child.stdout.on('data', (chunk) => {
          if (failed) return;
          try {
            bytes += chunk.length;
            assert.ok(bytes <= 4096);
            for (const frame of decoder.push(chunk)) {
              assert.equal(terminal, undefined);
              if (native && Object.hasOwn(frame, 'failureStage')) {
                assert.equal(diagnosticCount++, 0);
                const stage = validateNativeDiagnostic(frame);
                writeSync(2, `Pi native failure stage: ${stage}.\n`);
              } else if (Object.hasOwn(frame, 'progress')) {
                assert.equal(diagnosticCount, 0);
                const expected = (
                  testingGate
                    ? nativeTestingGateProgress
                    : repair
                      ? nativeRepairProgress
                      : workflow
                        ? ['model', 'tool', 'model', 'tool', 'model']
                        : ['model', 'tool', 'model']
                )[progressCount++];
                assert.ok(expected);
                assert.deepEqual(frame, { progress: expected });
                writeSync(
                  2,
                  expected === 'model'
                    ? 'Pi model request (streaming).\n'
                    : repair
                      ? 'Fixed managed repair tool completed.\n'
                      : fixtureCheck || (workflow && progressCount === 4)
                        ? 'Fixed protected fixture check executed.\n'
                        : fixtureRead || workflow
                          ? 'Fixed fixture read executed.\n'
                          : 'Fixed probe tool executed.\n',
                );
              } else {
                assert.ok(
                  [expectedResult, failure].some((allowed) => {
                    try {
                      assert.deepEqual(frame, allowed);
                      return true;
                    } catch {
                      return false;
                    }
                  }),
                );
                terminal = frame;
              }
            }
          } catch {
            cancel();
          }
        });
        child.on('close', (code, signal) => settle({ code, signal }));
      });
      decoder.finish();
      assert.ok(
        !failed &&
          exit.signal === null &&
          exit.code === 0 &&
          progressCount ===
            (testingGate
              ? nativeTestingGateProgress.length
              : repair
                ? nativeRepairProgress.length
                : workflow
                  ? 5
                  : 3) &&
          diagnosticCount === 0,
      );
      assert.deepEqual(terminal, expectedResult);
      if (diagnosis || repair)
        writeSync(
          2,
          `${testingGate ? 'Testing gate' : testing ? 'Testing assessment' : repair ? 'Repair' : 'Diagnosis'} saved in private native store: ${join(home, 'native')}.\n`,
        );
      return { ...expectedResult };
    } finally {
      clearTimeout(timer);
      process.removeListener('SIGINT', cancel);
      process.removeListener('SIGTERM', cancel);
    }
  } finally {
    // Delivery probes remove only an empty home. Diagnosis retains its authoritative store;
    // failures in either mode retain private data without retry or automatic recovery.
    await rmdir(home).catch((error) => {
      if ((!diagnosis && !repair) || error.code !== 'ENOTEMPTY') throw error;
    });
  }
}

const args = process.argv.slice(native ? 3 : 2);
if (args.length === 0 || (args.length === 1 && args[0] === '--help')) {
  writeSync(
    1,
    `Usage: npm run ${commandName} -- --run\n${testingGate ? 'Eight bounded genuine Pi streams: reviewed managed repair and evidence-bound implementation/testing assessments; park before publication (private store retained)' : testing ? 'Seven bounded genuine Pi streams: reviewed managed repair then saved evidence-bound JSON testing assessment (no phase advancement; private store retained)' : repair ? 'Seven bounded genuine Pi streams: fixed triage/read/baseline/proposal/reviewed edit/candidate check/acknowledgement (managed workspace only; private store retained)' : diagnosis ? 'Three bounded genuine Pi streams: fixed source read, protected baseline recipe, then a saved JSON diagnosis/proposed fix (no edits; private probe store retained)' : workflow ? 'Three bounded genuine Pi streams, one fixed read_fixture({}) (uploads only src/lib/errors.js) then one protected run_check({kind:"baseline"}) recipe (no edits)' : `Two bounded genuine Pi streams and one fixed ${fixtureCheck ? 'run_check({kind:"baseline"}) protected unit/build/browser recipe (no source upload or edits)' : fixtureRead ? 'read_fixture({}) tool (uploads only src/lib/errors.js)' : 'side-effect-free tool'}`}${native ? ' through the real native controller/SQLite lifecycle' : ''}. No production dispatch.\n`,
  );
} else if (args.length !== 1 || args[0] !== '--run' || process.platform !== 'darwin') {
  writeSync(2, `Usage: npm run ${commandName} -- --run (macOS only)\n`);
  process.exitCode = 1;
} else if (process.env.EITRI_PI_TOOL_CHILD === '1') {
  process.exit(await probe());
} else {
  try {
    const result = await launch();
    emit(result);
  } catch {
    emit(failure);
    process.exitCode = 1;
  }
}
