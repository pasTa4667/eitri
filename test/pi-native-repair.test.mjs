import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { reviewedNativePatch, nativeRepairStep } from '../prototypes/pi-native-repair-policy.mjs';
import { checksum } from '../src/artifacts.ts';
import { nativeLiveRepairResult } from '../prototypes/pi-native-repair.mjs';

const sourcePath = 'src/lib/errors.js';
const baselineSource = `// Small helpers that deliberately fail, so each page has a real code path to crash.

export function getUserDisplayName(user) {
  // Throws TypeError when user is null/undefined.
  return user.profile.name?.trim() || 'Anonymous'
}

export function parseConfig(json) {
  // Throws SyntaxError on invalid JSON.
  return JSON.parse(json)
}

export async function fetchOrder(id) {
  const res = await fetch(\`/api/orders/\${id}\`)
  if (!res.ok) {
    throw new Error(\`Failed to fetch order \${id}: \${res.status}\`)
  }
  return res.json()
}
`;

test('reviewed repair changes only the shared helper to the exact admitted candidate', async () => {
  const baseline = { virtualPath: sourcePath, bytes: Buffer.from(baselineSource) };
  const before = { ...baseline, bytes: Buffer.from(baseline.bytes) };
  const patch = reviewedNativePatch(baseline);
  assert.equal(patch.virtualPath, sourcePath);
  assert.equal(patch.expectedHash, checksum(baseline.bytes));
  assert.equal(
    checksum(patch.bytes),
    '53b49f629b4d6eededda418a888a5f3004815adbf7bd003ed8e5729f0f76c791',
  );
  assert.match(patch.bytes.toString(), /user\?\.profile\?\.name\?\.trim/);
  assert.deepEqual(baseline, before);
  for (const bad of [
    { ...baseline, virtualPath: 'src/other.js' },
    { ...baseline, bytes: patch.bytes },
    { ...baseline, bytes: Buffer.from(baselineSource.replace('Anonymous', 'Someone')) },
    { ...baseline, bytes: Buffer.alloc(0) },
  ])
    assert.throws(() => reviewedNativePatch(bad));
});

function context(phase = 'triage') {
  const caseId = randomUUID();
  return {
    caseId,
    input: {
      messages: [
        { role: 'user', content: JSON.stringify({ caseId, phase, expectedControlVersion: 4 }) },
      ],
    },
  };
}

test('repair starts with only a version-bound triage assessment, not editing authority', () => {
  const { caseId, input } = context();
  const step = nativeRepairStep(input, caseId);
  assert.equal(step.toolName, 'complete_assessment');
  assert.deepEqual(step.toolArguments, {
    phase: 'triage',
    expectedControlVersion: 4,
    conclusion: 'progress',
    reason: 'Bounded reviewed profile-name repair; no publication.',
    evidenceIds: [],
  });
});

for (const fault of [
  'wrong-case',
  'wrong-phase',
  'no-version',
  'unpaired',
  'wrong-tool',
  'error',
  'duplicate',
])
  test(`repair rejects ${fault} history before profile access`, () => {
    const { caseId, input } = context();
    if (fault === 'wrong-case')
      input.messages[0].content = input.messages[0].content.replace(caseId, randomUUID());
    if (fault === 'wrong-phase')
      input.messages[0].content = input.messages[0].content.replace('triage', 'publication');
    if (fault === 'no-version') input.messages[0].content = '{}';
    if (['unpaired', 'wrong-tool', 'error', 'duplicate'].includes(fault)) {
      const call = { type: 'toolCall', id: 'call-1', name: 'bash', arguments: {} };
      input.messages.push({ role: 'assistant', content: [call] });
      if (fault !== 'unpaired')
        input.messages.push({
          role: 'toolResult',
          toolName: 'bash',
          toolCallId: 'call-1',
          isError: fault === 'error',
          content: [{ type: 'text', text: 'Assessment recorded.' }],
        });
      if (fault === 'duplicate') input.messages.push(...structuredClone(input.messages.slice(-2)));
    }
    assert.throws(() => nativeRepairStep(input, caseId));
  });

function completeHistory() {
  const { caseId, input } = context();
  const baseline = {
    id: randomUUID(),
    caseId,
    actionId: randomUUID(),
    candidate: 'a'.repeat(40),
    configuration: 'b'.repeat(64),
    kind: 'baseline',
    passed: true,
    simulated: false,
    artifacts: [randomUUID()],
    controlVersion: 8,
    provenance: {
      kind: 'frozen-browser-consumed-v1',
      epoch: 1,
      ownerId: randomUUID(),
      acceptanceId: randomUUID(),
      runId: randomUUID(),
      requestDigest: 'c'.repeat(64),
      admittedAt: 1000,
      deadline: 61000,
      finishedAt: 2000,
      outcome: 'baseline-reproduced',
    },
  };
  const checkpoint = {
    id: randomUUID(),
    caseId,
    actionId: randomUUID(),
    candidate: 'd'.repeat(40),
    configuration: baseline.configuration,
    kind: 'checkpoint',
    passed: true,
    simulated: true,
    artifacts: [],
    controlVersion: 12,
  };
  const candidate = {
    ...baseline,
    id: randomUUID(),
    actionId: randomUUID(),
    candidate: checkpoint.candidate,
    kind: 'browser',
    controlVersion: 14,
    provenance: { ...baseline.provenance, outcome: 'candidate-passed' },
  };
  const values = [
    'Assessment recorded.',
    JSON.stringify({
      path: sourcePath,
      content: baselineSource,
      sha256: checksum(Buffer.from(baselineSource)),
    }),
    JSON.stringify(baseline),
    'Assessment recorded.',
    JSON.stringify(checkpoint),
    JSON.stringify(candidate),
  ];
  const names = [];
  for (let i = 0; i < 6; i++) {
    input.messages[0].content = JSON.stringify({
      caseId,
      phase: i === 0 ? 'triage' : i < 4 ? 'investigation' : 'implementation',
      expectedControlVersion: 4 + i * 2,
    });
    const step = nativeRepairStep(input, caseId);
    names.push(step.toolName);
    input.messages.push(
      {
        role: 'assistant',
        content: [
          { type: 'toolCall', id: `call-${i}`, name: step.toolName, arguments: step.toolArguments },
        ],
      },
      {
        role: 'toolResult',
        toolCallId: `call-${i}`,
        toolName: step.toolName,
        isError: false,
        content: [{ type: 'text', text: values[i] }],
      },
    );
  }
  assert.deepEqual(names, [
    'complete_assessment',
    'read_fixture',
    'run_check',
    'complete_assessment',
    'run_check',
    'run_check',
  ]);
  assert.deepEqual(nativeRepairStep(input, caseId), { expectedReply: candidate.id });
  return { caseId, input };
}

test('repair permits the fixed six-result history then only candidate acknowledgement', () => {
  completeHistory();
});

for (const fault of [
  'stale-proposal',
  'unreviewed-source',
  'fake-baseline',
  'real-checkpoint',
  'same-revision',
  'wrong-configuration',
  'stale-version',
  'wrong-candidate',
  'reused-receipt',
  'reordered',
  'extra-arguments',
  'failed-result',
])
  test(`repair rejects later ${fault} history before profile access`, () => {
    const { caseId, input } = completeHistory();
    const calls = input.messages.filter((m) => m.role === 'assistant').map((m) => m.content[0]);
    const results = input.messages.filter((m) => m.role === 'toolResult');
    const change = (i, f) => {
      const value = JSON.parse(results[i].content[0].text);
      f(value);
      results[i].content[0].text = JSON.stringify(value);
    };
    if (fault === 'stale-proposal') calls[3].arguments.evidenceIds = [randomUUID()];
    if (fault === 'unreviewed-source')
      change(1, (r) => {
        r.content = 'unreviewed';
        r.sha256 = checksum(Buffer.from(r.content));
      });
    if (fault === 'fake-baseline')
      change(2, (r) => {
        r.simulated = true;
      });
    if (fault === 'real-checkpoint')
      change(4, (r) => {
        r.simulated = false;
      });
    if (fault === 'same-revision')
      change(4, (r) => {
        r.candidate = 'a'.repeat(40);
      });
    if (fault === 'wrong-configuration')
      change(5, (r) => {
        r.configuration = 'f'.repeat(64);
      });
    if (fault === 'stale-version')
      change(5, (r) => {
        r.controlVersion = 8;
      });
    if (fault === 'wrong-candidate')
      change(5, (r) => {
        r.candidate = 'e'.repeat(40);
      });
    if (fault === 'reused-receipt')
      change(5, (r) => {
        r.id = JSON.parse(results[2].content[0].text).id;
      });
    if (fault === 'reordered')
      [input.messages[9], input.messages[11]] = [input.messages[11], input.messages[9]];
    if (fault === 'extra-arguments') calls[4].arguments.command = 'private-command';
    if (fault === 'failed-result') results[5].isError = true;
    assert.throws(() => nativeRepairStep(input, caseId));
  });

for (const scenario of [
  'launcher',
  'launcher-private',
  'launcher-late',
  'launcher-nonzero',
  'launcher-diagnostic-success',
])
  test(`repair launcher ${scenario} validates completion and retains only a successful store path`, () => {
    const result = spawnSync(
      process.execPath,
      [
        '--import',
        new URL(`./fixtures/pi-tool-preload.mjs?scenario=${scenario}`, import.meta.url).href,
        'scripts/test-pi-tool.mjs',
        '--native-repair',
        '--run',
      ],
      {
        encoding: 'utf8',
        timeout: 15000,
        stdio: ['ignore', 'pipe', 'pipe', 'pipe'],
        env: {
          PATH: process.env.PATH,
          OPENAI_API_KEY: 'private-ambient',
          DOCKER_HOST: 'private-remote',
        },
      },
    );
    assert.equal(result.error, undefined);
    assert.equal(result.status, scenario === 'launcher' ? 0 : 1);
    assert.doesNotMatch(result.stdout + result.stderr, /private-|AssertionError|private-command/);
    assert.deepEqual(
      JSON.parse(result.stdout),
      scenario === 'launcher'
        ? nativeLiveRepairResult
        : { scope: 'dedicated-pi-native-repair', verdict: 'sign-in-required' },
    );
    if (scenario === 'launcher')
      assert.match(
        result.stderr,
        /Repair saved in private native store: .*eitri-pi-tool-[^/]+\/native\./,
      );
    else assert.doesNotMatch(result.stderr, /Repair saved/);
  });

for (const args of [[], ['--help'], ['--run', '--extra']])
  test(`repair command ${JSON.stringify(args)} requires exact opt-in`, () => {
    const result = spawnSync(
      process.execPath,
      ['scripts/test-pi-tool.mjs', '--native-repair', ...args],
      { encoding: 'utf8', timeout: 10000, env: { PATH: process.env.PATH } },
    );
    assert.equal(result.status, args.length === 2 ? 1 : 0);
    assert.match(result.stdout + result.stderr, /Usage: npm run test:pi-native-repair/);
    assert.doesNotMatch(result.stdout, /native-repair-pass/);
  });
