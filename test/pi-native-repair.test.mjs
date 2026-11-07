import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { reviewedNativePatch, nativeRepairStep } from '../prototypes/pi-native-repair-policy.mjs';
import { checksum } from '../src/artifacts.ts';
import {
  nativeLiveRepairResult,
  nativeLiveTestingResult,
  nativeLiveTestingGateResult,
} from '../prototypes/pi-native-repair.mjs';
import {
  nativeTestingEvidence,
  validateNativeTestingAssessment,
} from '../prototypes/pi-native-testing.mjs';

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
    simulated: false,
    artifacts: [],
    controlVersion: 12,
    provenance: {
      kind: 'workspace-checkpoint-v1',
      parentRevision: baseline.candidate,
      tree: 'e'.repeat(40),
      manifestDigest: 'f'.repeat(64),
      sequence: 1,
      requestId: randomUUID(),
      path: sourcePath,
      sourceSha256: '53b49f629b4d6eededda418a888a5f3004815adbf7bd003ed8e5729f0f76c791',
    },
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

test('testing gate permits only two version-bound assessments after the real repair', () => {
  const { caseId, input } = completeHistory();
  const results = input.messages.filter((m) => m.role === 'toolResult');
  const receipts = [2, 4, 5].map((i) => JSON.parse(results[i].content[0].text));
  for (const [i, phase] of ['implementation', 'testing'].entries()) {
    input.messages.push({
      role: 'user',
      content: JSON.stringify({ caseId, phase, expectedControlVersion: 20 + i }),
    });
    const step = nativeRepairStep(input, caseId, true);
    assert.equal(step.toolName, 'complete_assessment');
    assert.equal(step.toolArguments.phase, phase);
    assert.equal(step.toolArguments.candidate, receipts[2].candidate);
    assert.deepEqual(
      step.toolArguments.evidenceIds,
      receipts.map((r) => r.id),
    );
    input.messages.push(
      {
        role: 'assistant',
        content: [
          { type: 'toolCall', id: `gate-${i}`, name: step.toolName, arguments: step.toolArguments },
        ],
      },
      {
        role: 'toolResult',
        toolName: step.toolName,
        toolCallId: `gate-${i}`,
        isError: false,
        content: [{ type: 'text', text: 'Assessment recorded.' }],
      },
    );
  }
  assert.throws(() => nativeRepairStep(input, caseId, true));
});

for (const fault of [
  'stale-proposal',
  'unreviewed-source',
  'fake-baseline',
  'simulated-checkpoint',
  'wrong-checkpoint-parent',
  'wrong-checkpoint-source',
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
    if (fault === 'simulated-checkpoint')
      change(4, (r) => {
        r.simulated = true;
      });
    if (fault === 'wrong-checkpoint-parent')
      change(4, (r) => {
        r.provenance.parentRevision = 'e'.repeat(40);
      });
    if (fault === 'wrong-checkpoint-source')
      change(4, (r) => {
        r.provenance.sourceSha256 = 'e'.repeat(64);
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

function testingAssessment() {
  const { caseId, input } = completeHistory();
  const evidence = nativeTestingEvidence(input, caseId);
  const value = {
    version: 1,
    status: 'assessment-only',
    ...evidence,
    checkpointSimulated: false,
    publicationReady: false,
    summary: 'Protected baseline reproduced the defect; the reviewed candidate passed Ω.',
    limitations: [
      'Fixed scenario only; a Git checkpoint is not a test result; no publication gate.',
    ],
  };
  return { caseId, input, evidence, value };
}

test('testing assessment binds both real receipts, source identities, candidate and artifacts', () => {
  const { input, evidence, value } = testingAssessment();
  const results = input.messages.filter((m) => m.role === 'toolResult');
  const baseline = JSON.parse(results[2].content[0].text);
  const checkpoint = JSON.parse(results[4].content[0].text);
  const candidate = JSON.parse(results[5].content[0].text);
  assert.deepEqual(evidence, {
    caseId: baseline.caseId,
    baselineSourceSha256: checksum(Buffer.from(baselineSource)),
    candidateSourceSha256: '53b49f629b4d6eededda418a888a5f3004815adbf7bd003ed8e5729f0f76c791',
    baselineRevision: baseline.candidate,
    candidateRevision: candidate.candidate,
    configuration: baseline.configuration,
    baselineReceiptId: baseline.id,
    checkpointReceiptId: checkpoint.id,
    candidateReceiptId: candidate.id,
    baselineArtifactIds: baseline.artifacts,
    candidateArtifactIds: candidate.artifacts,
  });
  assert.deepEqual(validateNativeTestingAssessment(JSON.stringify(value), evidence), value);
  evidence.candidateArtifactIds.push(randomUUID());
  assert.equal(candidate.artifacts.length, 1);
});

for (const key of [
  'caseId',
  'baselineSourceSha256',
  'candidateSourceSha256',
  'baselineRevision',
  'candidateRevision',
  'configuration',
  'baselineReceiptId',
  'checkpointReceiptId',
  'candidateReceiptId',
  'baselineArtifactIds',
  'candidateArtifactIds',
])
  test(`testing assessment refuses stale ${key}`, () => {
    const { evidence, value } = testingAssessment();
    value[key] = Array.isArray(value[key]) ? [randomUUID()] : 'wrong';
    assert.throws(() => validateNativeTestingAssessment(JSON.stringify(value), evidence));
  });

for (const [name, change] of [
  [
    'extra field',
    (v) => {
      v.command = 'private-shell';
    },
  ],
  [
    'missing field',
    (v) => {
      delete v.limitations;
    },
  ],
  [
    'wrong version',
    (v) => {
      v.version = 2;
    },
  ],
  [
    'phase authority',
    (v) => {
      v.status = 'testing-complete';
    },
  ],
  [
    'publication claim',
    (v) => {
      v.publicationReady = true;
    },
  ],
  [
    'simulated checkpoint claim',
    (v) => {
      v.checkpointSimulated = true;
    },
  ],
  [
    'blank summary',
    (v) => {
      v.summary = '  ';
    },
  ],
  [
    'oversize summary',
    (v) => {
      v.summary = 'Ω'.repeat(1001);
    },
  ],
  [
    'control character',
    (v) => {
      v.summary = 'bad\u0000data';
    },
  ],
  [
    'missing limitations',
    (v) => {
      v.limitations = [];
    },
  ],
  [
    'too many limitations',
    (v) => {
      v.limitations = Array(7).fill('limit');
    },
  ],
  [
    'oversize limitation',
    (v) => {
      v.limitations = ['Ω'.repeat(257)];
    },
  ],
  [
    'nontext limitation',
    (v) => {
      v.limitations = [42];
    },
  ],
])
  test(`testing assessment refuses ${name}`, () => {
    const { evidence, value } = testingAssessment();
    change(value);
    assert.throws(() => validateNativeTestingAssessment(JSON.stringify(value), evidence));
  });

test('testing assessment rejects incomplete history, failed candidate and unbounded/malformed JSON', () => {
  const { caseId, input, evidence } = testingAssessment();
  assert.throws(() => nativeTestingEvidence({ messages: input.messages.slice(0, -2) }, caseId));
  const last = input.messages.at(-1);
  const candidate = JSON.parse(last.content[0].text);
  candidate.passed = false;
  last.content[0].text = JSON.stringify(candidate);
  assert.throws(() => nativeTestingEvidence(input, caseId));
  for (const text of ['null', '[]', '{}', 'not-json', ' '.repeat(16385)])
    assert.throws(() => validateNativeTestingAssessment(text, evidence));
});

for (const scenario of [
  'launcher',
  'launcher-private',
  'launcher-late',
  'launcher-nonzero',
  'launcher-diagnostic-success',
])
  for (const mode of ['repair', 'testing', 'testing-gate'])
    test(`${mode} launcher ${scenario} validates completion and retains only a successful store path`, () => {
      const result = spawnSync(
        process.execPath,
        [
          '--import',
          new URL(`./fixtures/pi-tool-preload.mjs?scenario=${scenario}`, import.meta.url).href,
          'scripts/test-pi-tool.mjs',
          `--native-${mode}`,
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
          ? mode === 'testing-gate'
            ? nativeLiveTestingGateResult
            : mode === 'testing'
              ? nativeLiveTestingResult
              : nativeLiveRepairResult
          : { scope: `dedicated-pi-native-${mode}`, verdict: 'sign-in-required' },
      );
      if (scenario === 'launcher')
        assert.match(
          result.stderr,
          /(?:Repair|Testing assessment|Testing gate) saved in private native store: .*eitri-pi-tool-[^/]+\/native\./,
        );
      else assert.doesNotMatch(result.stderr, /(?:Repair|Testing assessment|Testing gate) saved/);
    });

for (const args of [[], ['--help'], ['--run', '--extra']])
  for (const mode of ['repair', 'testing', 'testing-gate'])
    test(`${mode} command ${JSON.stringify(args)} requires exact opt-in`, () => {
      const result = spawnSync(
        process.execPath,
        ['scripts/test-pi-tool.mjs', `--native-${mode}`, ...args],
        { encoding: 'utf8', timeout: 10000, env: { PATH: process.env.PATH } },
      );
      assert.equal(result.status, args.length === 2 ? 1 : 0);
      assert.ok((result.stdout + result.stderr).includes(`Usage: npm run test:pi-native-${mode}`));
      assert.doesNotMatch(result.stdout, /native-(repair|testing)-pass/);
    });
