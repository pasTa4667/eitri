// The run journal: a guarded private directory (owner marker, reviewed seccomp policy, SQLite
// journal) and the codecs for its records. The on-disk format is part of the validator's contract.
import { constants } from 'node:fs';
import { lstat, open, readdir, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { checksum, validateOutput } from '../../artifacts.ts';
import { digest, fail } from '../../domain.ts';
import { profileNameDefinition } from '../../profile-name-definition.ts';
import { caseId, gitRevision, sha256, virtualPath } from '../../workspace.ts';
import type {
  FrozenBrowserAcceptance,
  FrozenBrowserCleanup,
  FrozenBrowserConsumedReport,
  FrozenBrowserEvidence,
  FrozenBrowserJournalIdentity,
  FrozenBrowserOutcome,
  FrozenBrowserProvenance,
  FrozenBrowserReport,
  FrozenBrowserRequest,
  PendingFrozenBrowserConsumption,
  RecoveryRun,
} from '../../frozen-browser.ts';
import {
  applicationDependencies,
  baseId,
  baseTag,
  entrypoint,
  labelOwner,
  labelRun,
  limits,
  matchesEngine,
  namespaceChrootPolicy,
  reviewedPolicies,
  reviewedPolicy,
} from './configuration.ts';
import { classify, envSet, observations } from './observation.ts';
import {
  array,
  containerId,
  exact,
  id,
  imageId,
  integer,
  object,
  parseJson,
  same,
  string,
} from './values.ts';

type ActionId = FrozenBrowserRequest['action']['actionId'];
type ControlEpoch = FrozenBrowserRequest['action']['epoch'];

export const owners = new Set<string>();
export type Identity = { dev: string; ino: string; mode: number };
export type JournalIdentities = {
  root: Identity;
  journal: Identity;
  marker: Identity;
  policy: Identity;
};
export type HistoricalJournal = {
  records: JournalRecord[];
  guard(): Promise<void>;
  close(): void;
};
export type Resource = { kind: 'none' } | { kind: 'intent' } | { kind: 'acquired'; id: string };
export type Intent = {
  runId: string;
  request: FrozenBrowserRequest;
  requestDigest: string;
  configurationDigest: string;
  nonce: string;
  owner: string;
  imageTag: string;
  containerName: string;
  admittedAt: number;
  deadline: number;
  reservation: number;
};
export type Ledger = {
  build: 'not-started' | 'unknown' | 'completed';
  image: Resource;
  container: Resource;
};
export type Result =
  | { kind: 'pending' }
  | { kind: 'recorded'; outcome: FrozenBrowserOutcome; evidence: FrozenBrowserEvidence | null }
  | { kind: 'settled'; report: FrozenBrowserReport };
export type Run = { intent: Intent; ledger: Ledger; result: Result };
export type AcceptanceRecord = { kind: 'offline-acceptance' } & FrozenBrowserAcceptance;
export type ConsumedAcceptanceRecord = {
  kind: 'consumed-acceptance';
  acceptance: AcceptanceRecord;
  execution: {
    admission: {
      kind: 'current-action-allowance';
      translatedAt: number;
      translatedAllowanceMs: number;
    };
    run: Run;
  };
};
export type JournalRecord =
  | { kind: 'execution'; run: Run }
  | AcceptanceRecord
  | ConsumedAcceptanceRecord;
export const acceptanceCapacity = 256;
export type Meta = {
  version: 1 | 2 | 3;
  owner: string;
  configurationDigest: string;
  attempts: number;
  contribution: number;
};
export type Assets = {
  dockerfile: Buffer;
  driver: Buffer;
  watchdog: Buffer;
  scenario: Buffer;
  policy: Buffer;
  application: Buffer;
};
const metaSchema =
  'CREATE TABLE meta (id INTEGER PRIMARY KEY CHECK(id=1), body TEXT NOT NULL, digest TEXT NOT NULL) STRICT';
const runSchema =
  'CREATE TABLE runs (id INTEGER PRIMARY KEY, body TEXT NOT NULL, digest TEXT NOT NULL) STRICT';

export async function guardJournalFiles(
  directory: string,
  identities: JournalIdentities,
  marker: Buffer,
  policy: Buffer,
  historical = false,
): Promise<void> {
  if (
    (await realpath(directory)) !== directory ||
    !same(await identity(directory), identities.root) ||
    !(await lstat(directory)).isDirectory()
  )
    fail('validator-root-replaced');
  for (const [name, expected] of [
    ['journal.sqlite', identities.journal],
    ['owner.json', identities.marker],
    ['seccomp.json', identities.policy],
  ] as const)
    if (!same(await identity(join(directory, name)), expected)) fail('validator-file-replaced');
  if (
    !same(await readRegular(join(directory, 'owner.json'), 8192), marker) ||
    !same(await readRegular(join(directory, 'seccomp.json'), limits.control), policy)
  )
    fail('validator-ownership-changed');
  for (const name of await readdir(directory)) {
    if (historical && name === 'journal.sqlite-journal') fail('validator-rollback-sidecar');
    if (!['journal.sqlite', 'journal.sqlite-journal', 'owner.json', 'seccomp.json'].includes(name))
      fail('unexpected-validator-file');
    await readRegular(
      join(directory, name),
      name === 'journal.sqlite-journal' ? limits.journal * 2 : limits.journal,
    );
  }
}
export function frozenBrowserRequest(value: unknown): FrozenBrowserRequest {
  const r = exact(value, ['frozen', 'action', 'scenarioId', 'role', 'allowanceMs']);
  const f = exact(r.frozen, ['caseId', 'revision', 'manifestDigest']);
  const a = exact(r.action, ['caseId', 'actionId', 'epoch']);
  const frozen = {
    caseId: caseId(f.caseId),
    revision: gitRevision(f.revision),
    manifestDigest: sha256(f.manifestDigest),
  };
  const action = {
    caseId: caseId(a.caseId),
    actionId: id(a.actionId) as ActionId,
    epoch: integer(a.epoch) as ControlEpoch,
  };
  if (
    action.caseId !== frozen.caseId ||
    !['synthetic-click-v1', 'profile-name-v1', 'fixture-profile-v1', 'fixture-cart-v1'].includes(
      string(r.scenarioId),
    ) ||
    (r.role !== 'baseline' && r.role !== 'candidate')
  )
    return fail('invalid-frozen-browser-request');
  return {
    frozen,
    action,
    scenarioId: r.scenarioId as FrozenBrowserRequest['scenarioId'],
    role: r.role,
    allowanceMs: integer(r.allowanceMs, 1, 60000),
  };
}
export const key = (r: FrozenBrowserRequest) =>
  `${r.action.caseId}/${r.action.actionId}/${r.action.epoch}`;
export async function identity(path: string): Promise<Identity> {
  const stat = await lstat(path, { bigint: true });
  if (stat.uid !== BigInt(process.getuid?.() ?? -1)) fail('unsafe-validator-owner');
  return { dev: String(stat.dev), ino: String(stat.ino), mode: Number(stat.mode & 0o7777n) };
}
export async function readRegular(path: string, max: number, privateMode = true): Promise<Buffer> {
  const before = await lstat(path, { bigint: true });
  if (
    !before.isFile() ||
    before.nlink !== 1n ||
    before.size > BigInt(max) ||
    (privateMode && (before.mode & 0o7777n) !== 0o600n)
  )
    fail('unsafe-validator-file');
  const fd = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const opened = await fd.stat({ bigint: true });
    if (opened.dev !== before.dev || opened.ino !== before.ino) fail('validator-file-replaced');
    const bytes = await fd.readFile();
    const after = await fd.stat({ bigint: true });
    const named = await lstat(path, { bigint: true });
    if (
      bytes.length > max ||
      after.size !== before.size ||
      after.mtimeNs !== before.mtimeNs ||
      after.ctimeNs !== before.ctimeNs ||
      after.nlink !== 1n ||
      named.dev !== before.dev ||
      named.ino !== before.ino
    )
      fail('validator-file-replaced');
    return bytes;
  } finally {
    await fd.close();
  }
}
export async function writePrivate(path: string, bytes: Buffer) {
  const fd = await open(
    path,
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
    0o600,
  );
  try {
    await fd.writeFile(bytes);
    await fd.sync();
  } finally {
    await fd.close();
  }
}
export function resource(value: unknown, kind: 'image' | 'container'): Resource {
  const r = object(value);
  if (r.kind === 'none' || r.kind === 'intent') {
    exact(r, ['kind']);
    return { kind: r.kind };
  }
  exact(r, ['kind', 'id']);
  if (r.kind !== 'acquired') return fail('corrupt-validator-ledger');
  return { kind: 'acquired', id: kind === 'image' ? imageId(r.id) : containerId(r.id) };
}
export function outcome(value: unknown): FrozenBrowserOutcome {
  const r = object(value);
  switch (r.kind) {
    case 'baseline-reproduced':
    case 'baseline-not-reproduced':
    case 'candidate-passed':
    case 'candidate-failed':
    case 'unrelated-failure':
      exact(r, ['kind']);
      return { kind: r.kind };
    case 'infrastructure-failed':
    case 'cancelled':
    case 'uncertain':
      exact(r, ['kind', 'code']);
      return { kind: r.kind, code: string(r.code, 128) };
    default:
      return fail('corrupt-validator-outcome');
  }
}
export function cleanup(value: unknown): FrozenBrowserCleanup {
  const r = object(value);
  if (r.cache !== 'retained') fail('corrupt-validator-cleanup');
  if (r.kind === 'not-needed' || r.kind === 'owned-removed') {
    exact(r, ['kind', 'cache']);
    return { kind: r.kind, cache: 'retained' };
  }
  exact(r, ['kind', 'cache', 'code']);
  if (r.kind !== 'incomplete') return fail('corrupt-validator-cleanup');
  return { kind: 'incomplete', cache: 'retained', code: string(r.code, 128) };
}
export function evidence(value: unknown): FrozenBrowserEvidence | null {
  if (value === null) return null;
  const r = exact(value, ['provenance', 'observations', 'png']);
  if (Buffer.byteLength(JSON.stringify(r)) > limits.evidence) fail('evidence-overflow');
  const p = exact(r.png, ['mime', 'size', 'sha256', 'base64']);
  if (p.mime !== 'image/png') fail('invalid-png-mime');
  const base64 = string(p.base64, Math.ceil((4 * 1024 ** 2) / 3) * 4);
  const bytes = validateOutput({
    label: 'Browser screenshot',
    mime: 'image/png',
    bytes: Buffer.from(base64, 'base64'),
  });
  if (
    bytes.toString('base64') !== base64 ||
    integer(p.size) !== bytes.length ||
    sha256(p.sha256) !== checksum(bytes)
  )
    fail('invalid-png-integrity');
  const pHost = exact(r.provenance, [
    'requestDigest',
    'configurationDigest',
    'frozen',
    'transfer',
    'contextBytes',
    'contextSha256',
    'assets',
    'policy',
    'engine',
    'baseBefore',
    'baseAfter',
    'imageId',
    'containerId',
    'applied',
    'admittedAt',
    'deadline',
    'finishedAt',
    'exitCode',
    'oomKilled',
    'stdoutSha256',
    'stderrSha256',
    'buildStdoutSha256',
    'buildStderrSha256',
  ]);
  const f = exact(pHost.frozen, ['caseId', 'revision', 'manifestDigest']);
  if (pHost.oomKilled !== false) fail('invalid-host-exit');
  const provenance: FrozenBrowserProvenance = {
    requestDigest: sha256(pHost.requestDigest),
    configurationDigest: sha256(pHost.configurationDigest),
    frozen: {
      caseId: caseId(f.caseId),
      revision: gitRevision(f.revision),
      manifestDigest: sha256(f.manifestDigest),
    },
    transfer: array(pHost.transfer, 1024).map((v) => {
      const f = exact(v, ['path', 'size', 'sha256']);
      return {
        path: virtualPath(f.path),
        size: integer(f.size, 0, 1024 * 1024),
        sha256: sha256(f.sha256),
      };
    }),
    contextBytes: integer(pHost.contextBytes, 1, limits.context),
    contextSha256: sha256(pHost.contextSha256),
    assets: object(pHost.assets),
    policy: object(pHost.policy),
    engine: object(pHost.engine),
    baseBefore: object(pHost.baseBefore),
    baseAfter: object(pHost.baseAfter),
    imageId: imageId(pHost.imageId),
    containerId: containerId(pHost.containerId),
    applied: object(pHost.applied),
    admittedAt: integer(pHost.admittedAt),
    deadline: integer(pHost.deadline),
    finishedAt: integer(pHost.finishedAt),
    exitCode: integer(pHost.exitCode),
    oomKilled: false,
    stdoutSha256: sha256(pHost.stdoutSha256),
    stderrSha256: sha256(pHost.stderrSha256),
    buildStdoutSha256: sha256(pHost.buildStdoutSha256),
    buildStderrSha256: sha256(pHost.buildStderrSha256),
  };
  return {
    provenance,
    observations: object(r.observations),
    png: { mime: 'image/png', size: bytes.length, sha256: checksum(bytes), base64 },
  };
}
export function validateRecorded(
  result: Exclude<Result, { kind: 'pending' }>,
  intent: Intent,
  assets: Assets,
) {
  const saved = result.kind === 'recorded' ? result : result.report;
  const behavioral = !['infrastructure-failed', 'cancelled', 'uncertain'].includes(
    saved.outcome.kind,
  );
  if (!saved.evidence) {
    if (behavioral) fail('missing-committed-evidence');
    return;
  }
  const p = exact(saved.evidence.provenance, [
    'requestDigest',
    'configurationDigest',
    'frozen',
    'transfer',
    'contextBytes',
    'contextSha256',
    'assets',
    'policy',
    'engine',
    'baseBefore',
    'baseAfter',
    'imageId',
    'containerId',
    'applied',
    'admittedAt',
    'deadline',
    'finishedAt',
    'exitCode',
    'oomKilled',
    'stdoutSha256',
    'stderrSha256',
    'buildStdoutSha256',
    'buildStderrSha256',
  ]);
  const manifest = array(p.transfer, 1024).map((value) => {
    const f = exact(value, ['path', 'size', 'sha256']);
    return {
      path: virtualPath(f.path),
      size: integer(f.size, 0, 1024 * 1024),
      sha256: sha256(f.sha256),
    };
  });
  if (
    new Set(manifest.map((f) => f.path)).size !== manifest.length ||
    manifest.reduce((n, f) => n + f.size, 0) > 32 * 1024 ** 2 ||
    p.requestDigest !== intent.requestDigest ||
    p.configurationDigest !== intent.configurationDigest ||
    !same(p.frozen, intent.request.frozen) ||
    p.admittedAt !== intent.admittedAt ||
    p.deadline !== intent.deadline ||
    p.exitCode !== 0 ||
    p.oomKilled !== false ||
    !same(p.assets, Object.fromEntries(Object.entries(assets).map(([k, v]) => [k, checksum(v)])))
  )
    fail('corrupt-committed-provenance');
  integer(p.contextBytes, 1, limits.context);
  integer(p.finishedAt, intent.admittedAt);
  for (const field of [
    'contextSha256',
    'stdoutSha256',
    'stderrSha256',
    'buildStdoutSha256',
    'buildStderrSha256',
  ])
    sha256(p[field]);
  imageId(p.imageId);
  containerId(p.containerId);
  const { sha256: policyHash, engineCommit, baselineSha256 } = reviewedPolicy(assets.policy);
  const policy = exact(p.policy, ['sha256', 'engineCommit', 'baselineSha256']);
  if (!same(policy, { sha256: policyHash, engineCommit, baselineSha256 }))
    fail('corrupt-committed-policy');
  const engine = exact(p.engine, ['version', 'arch', 'commit', 'security']);
  if (
    !matchesEngine(engine.version, engine.arch, engine.commit, reviewedPolicy(assets.policy)) ||
    !array(engine.security, 32).includes('name=seccomp,profile=builtin')
  )
    fail('corrupt-committed-engine');
  const before = exact(p.baseBefore, ['id', 'architecture', 'os', 'rootFS', 'env']);
  exact(p.baseAfter, ['id', 'architecture', 'os', 'rootFS', 'env']);
  const root = exact(before.rootFS, ['Type', 'Layers']);
  if (
    before.id !== baseId ||
    before.architecture !== 'arm64' ||
    before.os !== 'linux' ||
    root.Type !== 'layers' ||
    !array(root.Layers, 256).length ||
    !same(before, p.baseAfter)
  )
    fail('corrupt-committed-base');
  for (const layer of array(root.Layers, 256)) imageId(layer);
  const applied = exact(p.applied, ['image', 'inspectionSha256', 'config', 'hostConfig', 'mounts']);
  sha256(applied.inspectionSha256);
  if (applied.image !== p.imageId || !same(applied.mounts, [])) fail('corrupt-committed-container');
  const c = exact(applied.config, [
    'User',
    'WorkingDir',
    'Entrypoint',
    'Cmd',
    'StopTimeout',
    'OpenStdin',
    'Tty',
    'Env',
    'Labels',
  ]);
  if (
    c.User !== '1001:1001' ||
    c.WorkingDir !== '/opt/eitri' ||
    !same(c.Entrypoint, entrypoint) ||
    !same(c.Cmd, []) ||
    c.StopTimeout !== 2 ||
    c.OpenStdin !== false ||
    c.Tty !== false ||
    !same(c.Labels, { [labelOwner]: intent.owner, [labelRun]: intent.runId }) ||
    !same(
      envSet(c.Env),
      envSet([
        ...envSet(before.env),
        `EITRI_DEADLINE=${intent.deadline}`,
        `EITRI_NONCE=${intent.nonce}`,
        `EITRI_REQUEST=${intent.requestDigest}`,
        `EITRI_SCENARIO=${intent.request.scenarioId}`,
      ]),
    )
  )
    fail('corrupt-committed-bindings');
  const h = object(applied.hostConfig);
  const hostKeys = [
    'NetworkMode',
    'ReadonlyRootfs',
    'Privileged',
    'CapAdd',
    'CapDrop',
    'SecurityOpt',
    'Memory',
    'MemorySwap',
    'NanoCpus',
    'PidsLimit',
    'IpcMode',
    'ShmSize',
    'Tmpfs',
    'Ulimits',
    'PublishAllPorts',
    'AutoRemove',
    'Runtime',
    'CgroupnsMode',
    'RestartPolicy',
  ];
  if (
    Object.keys(h).some((key) => !hostKeys.includes(key)) ||
    h.NetworkMode !== 'none' ||
    h.ReadonlyRootfs !== true ||
    h.Privileged !== false ||
    (h.CapAdd !== undefined && h.CapAdd !== null && array(h.CapAdd, 0).length) ||
    !same(h.CapDrop, ['ALL']) ||
    h.Memory !== 4294967296 ||
    h.MemorySwap !== 4294967296 ||
    h.NanoCpus !== 2e9 ||
    h.PidsLimit !== 256 ||
    h.IpcMode !== 'private' ||
    h.ShmSize !== 268435456 ||
    h.PublishAllPorts !== false ||
    h.AutoRemove !== false ||
    !same(h.Tmpfs, { '/tmp': 'rw,exec,nosuid,size=256m,uid=1001,gid=1001' }) ||
    !same(h.Ulimits, [{ Name: 'core', Hard: 0, Soft: 0 }]) ||
    !same(h.RestartPolicy, { Name: 'no', MaximumRetryCount: 0 })
  )
    fail('corrupt-committed-contract');
  const security = array(h.SecurityOpt, 2).map((value) => string(value, limits.control));
  if (
    security.length !== 2 ||
    security.filter((value) => value === 'no-new-privileges' || value === 'no-new-privileges=true')
      .length !== 1 ||
    security.filter(
      (value) =>
        value.startsWith('seccomp=') && same(parseJson(value.slice(8)), parseJson(assets.policy)),
    ).length !== 1
  )
    fail('corrupt-committed-seccomp');
  observations(saved.evidence.observations, manifest, assets, intent.request);
  if (
    behavioral &&
    (integer(p.finishedAt) > intent.deadline ||
      !same(classify(intent.request, saved.evidence.observations), saved.outcome))
  )
    fail('corrupt-committed-outcome');
}
export function parseRun(value: unknown, meta: Meta, assets: Assets): Run {
  return parseRunWithAllowance(value, meta, assets);
}
export function parseRunWithAllowance(
  value: unknown,
  meta: Meta,
  assets: Assets,
  allowanceMs?: number,
): Run {
  const r = exact(value, ['intent', 'ledger', 'result']);
  const i = exact(r.intent, [
    'runId',
    'request',
    'requestDigest',
    'configurationDigest',
    'nonce',
    'owner',
    'imageTag',
    'containerName',
    'admittedAt',
    'deadline',
    'reservation',
  ]);
  const runId = id(i.runId);
  const request = frozenBrowserRequest(i.request);
  const intent: Intent = {
    runId,
    request,
    requestDigest: sha256(i.requestDigest),
    configurationDigest: sha256(i.configurationDigest),
    nonce: sha256(i.nonce),
    owner: id(i.owner),
    imageTag: string(i.imageTag),
    containerName: string(i.containerName),
    admittedAt: integer(i.admittedAt),
    deadline: integer(i.deadline),
    reservation: integer(i.reservation),
  };
  if (
    intent.requestDigest !== digest(request) ||
    intent.configurationDigest !== meta.configurationDigest ||
    intent.owner !== meta.owner ||
    intent.imageTag !== `eitri-frozen-browser:${runId}` ||
    intent.containerName !== `eitri-frozen-browser-${runId}` ||
    intent.reservation !== limits.context ||
    !Number.isSafeInteger(intent.admittedAt + (allowanceMs ?? request.allowanceMs)) ||
    intent.deadline !== intent.admittedAt + (allowanceMs ?? request.allowanceMs)
  )
    fail('corrupt-validator-intent');
  const l = exact(r.ledger, ['build', 'image', 'container']);
  if (l.build !== 'not-started' && l.build !== 'unknown' && l.build !== 'completed')
    return fail('corrupt-validator-ledger');
  const ledger: Ledger = {
    build: l.build,
    image: resource(l.image, 'image'),
    container: resource(l.container, 'container'),
  };
  if (
    (ledger.build === 'not-started') !== (ledger.image.kind === 'none') ||
    (ledger.container.kind !== 'none' && ledger.image.kind !== 'acquired')
  )
    fail('corrupt-validator-ledger');
  const s = object(r.result);
  let result: Result;
  if (s.kind === 'pending') {
    exact(s, ['kind']);
    result = { kind: 'pending' };
  } else if (s.kind === 'recorded') {
    exact(s, ['kind', 'outcome', 'evidence']);
    result = { kind: 'recorded', outcome: outcome(s.outcome), evidence: evidence(s.evidence) };
  } else {
    exact(s, ['kind', 'report']);
    if (s.kind !== 'settled') return fail('corrupt-validator-result');
    const p = exact(s.report, ['runId', 'request', 'outcome', 'cleanup', 'evidence']);
    if (p.runId !== runId || !same(frozenBrowserRequest(p.request), request))
      fail('corrupt-validator-report');
    result = {
      kind: 'settled',
      report: {
        runId,
        request,
        outcome: outcome(p.outcome),
        cleanup: cleanup(p.cleanup),
        evidence: evidence(p.evidence),
      },
    };
  }
  if (result.kind !== 'pending') {
    const saved = result.kind === 'recorded' ? result : result.report;
    if (
      saved.evidence &&
      (ledger.image.kind !== 'acquired' ||
        ledger.container.kind !== 'acquired' ||
        saved.evidence.provenance.imageId !== ledger.image.id ||
        saved.evidence.provenance.containerId !== ledger.container.id)
    )
      fail('corrupt-committed-resource-identity');
    validateRecorded(result, intent, assets);
  }
  return { intent, ledger, result };
}

export function parseAcceptance(
  value: unknown,
  meta: Meta,
): Extract<JournalRecord, { kind: 'offline-acceptance' }> {
  const r = exact(value, [
    'kind',
    'acceptanceId',
    'request',
    'requestDigest',
    'configurationDigest',
    'ownerId',
    'acceptedAt',
    'deadline',
  ]);
  const request = frozenBrowserRequest(r.request);
  const record = {
    kind: 'offline-acceptance' as const,
    acceptanceId: id(r.acceptanceId),
    request,
    requestDigest: sha256(r.requestDigest),
    configurationDigest: sha256(r.configurationDigest),
    ownerId: id(r.ownerId),
    acceptedAt: integer(r.acceptedAt),
    deadline: integer(r.deadline),
  };
  if (
    r.kind !== 'offline-acceptance' ||
    record.requestDigest !== digest(request) ||
    record.configurationDigest !== meta.configurationDigest ||
    record.ownerId !== meta.owner ||
    !Number.isSafeInteger(record.acceptedAt + request.allowanceMs) ||
    record.deadline !== record.acceptedAt + request.allowanceMs
  )
    fail('corrupt-validator-acceptance');
  return record;
}
export function parseConsumedAcceptance(
  value: unknown,
  meta: Meta,
  assets: Assets,
): ConsumedAcceptanceRecord {
  const r = exact(value, ['kind', 'acceptance', 'execution']);
  if (r.kind !== 'consumed-acceptance' || meta.version !== 3) fail('corrupt-validator-consumption');
  const acceptance = parseAcceptance(r.acceptance, meta);
  const e = exact(r.execution, ['admission', 'run']);
  const a = exact(e.admission, ['kind', 'translatedAt', 'translatedAllowanceMs']);
  const translatedAt = integer(a.translatedAt);
  const translatedAllowanceMs = integer(a.translatedAllowanceMs, 1, acceptance.request.allowanceMs);
  const run = parseRunWithAllowance(e.run, meta, assets, translatedAllowanceMs);
  if (
    a.kind !== 'current-action-allowance' ||
    translatedAt !== run.intent.admittedAt ||
    !same(run.intent.request, acceptance.request)
  )
    fail('corrupt-validator-consumption');
  return {
    kind: 'consumed-acceptance',
    acceptance,
    execution: {
      admission: { kind: 'current-action-allowance', translatedAt, translatedAllowanceMs },
      run,
    },
  };
}
export function recordRun(record: JournalRecord): Run | undefined {
  return record.kind === 'execution'
    ? record.run
    : record.kind === 'consumed-acceptance'
      ? record.execution.run
      : undefined;
}
export function recordAcceptance(record: JournalRecord): AcceptanceRecord | undefined {
  return record.kind === 'offline-acceptance'
    ? record
    : record.kind === 'consumed-acceptance'
      ? record.acceptance
      : undefined;
}
export function recordRequest(record: JournalRecord): FrozenBrowserRequest {
  return record.kind === 'execution'
    ? record.run.intent.request
    : recordAcceptance(record)!.request;
}
export function acknowledgment(record: AcceptanceRecord): FrozenBrowserAcceptance {
  const { kind: _kind, ...accepted } = record;
  return structuredClone(accepted);
}
export function consumedHistory(record: ConsumedAcceptanceRecord): FrozenBrowserConsumedReport {
  const { intent, result } = record.execution.run;
  return {
    consumedRun: {
      acceptanceId: record.acceptance.acceptanceId,
      runId: intent.runId,
      requestDigest: sha256(intent.requestDigest),
    },
    admittedAt: intent.admittedAt,
    deadline: intent.deadline,
    ...(result.kind === 'settled'
      ? { state: 'settled' as const, report: result.report }
      : { state: result.kind }),
  };
}
export function recoveryRun(run: Run): PendingFrozenBrowserConsumption | RecoveryRun {
  const { intent, ledger, result } = run;
  return structuredClone({
    runId: intent.runId,
    request: intent.request,
    requestDigest: sha256(intent.requestDigest),
    configurationDigest: sha256(intent.configurationDigest),
    admittedAt: intent.admittedAt,
    deadline: intent.deadline,
    ...ledger,
    ...(result.kind === 'pending'
      ? { state: 'pending' as const }
      : result.kind === 'recorded'
        ? { state: 'recorded' as const, outcome: result.outcome, cleanup: 'unresolved' as const }
        : {
            state: 'settled' as const,
            outcome: result.report.outcome,
            cleanup: result.report.cleanup,
          }),
  });
}
/** A writable journal: SQLite reopened for FULL-sync writes, with its guarded file identities. */
export type WritableJournal = {
  db: DatabaseSync;
  meta: Meta;
  records: JournalRecord[];
  assets: Assets;
  marker: Buffer;
  identities: JournalIdentities;
  /** Created by this call: the caller persists the initial meta row. */
  fresh: boolean;
};
/**
 * Acquires process-local ownership of a journal directory and validates its root, owner marker,
 * reviewed policy, assets, configuration digest, SQLite schema and records. A historical journal
 * is read-only inside one transaction; otherwise the database is reopened for writing. Ownership
 * is released on failure, by the historical handle's close, and by the writer's owner.
 */
export function openJournal(options: {
  directory: string;
  expectedIdentity: FrozenBrowserJournalIdentity;
  storage: 'existing-only';
  historical: true;
}): Promise<HistoricalJournal>;
export function openJournal(options: {
  directory: string;
  expectedIdentity?: FrozenBrowserJournalIdentity;
  storage: 'create-or-open' | 'existing-only';
}): Promise<WritableJournal>;
export async function openJournal(options: {
  directory: string;
  expectedIdentity?: FrozenBrowserJournalIdentity;
  storage: 'create-or-open' | 'existing-only';
  historical?: true;
}): Promise<WritableJournal | HistoricalJournal> {
  const { directory, expectedIdentity, storage, historical } = options;
  if (owners.has(directory)) fail('validator-already-open');
  owners.add(directory);
  let db: DatabaseSync | undefined;
  try {
    const root = await lstat(directory);
    if (
      !root.isDirectory() ||
      root.uid !== process.getuid?.() ||
      (root.mode & 0o7777) !== 0o700 ||
      (await realpath(directory)) !== directory ||
      /\p{C}/u.test(directory)
    )
      fail('unsafe-validator-root');
    const load = (name: string, max: number) =>
      readRegular(
        fileURLToPath(new URL(`../../../worker/frozen-browser/${name}`, import.meta.url)),
        max,
        false,
      );
    const names = await readdir(directory),
      fresh = names.length === 0;
    const policyPath = join(directory, 'seccomp.json');
    if (
      (storage === 'existing-only' || !fresh) &&
      (!names.includes('owner.json') ||
        !names.includes('journal.sqlite') ||
        !names.includes('seccomp.json'))
    )
      fail('unowned-validator-directory');
    if (
      names.some(
        (name) =>
          !['owner.json', 'journal.sqlite', 'journal.sqlite-journal', 'seccomp.json'].includes(
            name,
          ),
      )
    )
      fail('unexpected-validator-file');
    const policy = fresh
      ? reviewedPolicies[1]
      : reviewedPolicy(await readRegular(policyPath, limits.control));
    const { engineCommit, baselineSha256 } = policy;
    const applicationFiles = await Promise.all(
      [
        'run.mjs',
        'scenarios.mjs',
        'application.mjs',
        'installed-inputs.json',
        'unit-witness.mjs',
        'playwright.config.mjs',
        'built-assets.spec.js',
        ...['profile-name', 'cart-total'].flatMap((target) =>
          ['test.js', 'test.jsx', 'spec.js'].map(
            (extension) => `regressions/${target}.${extension}`,
          ),
        ),
      ].map(async (path) => ({
        path,
        base64: (
          await readRegular(
            fileURLToPath(
              new URL(`../../../scripts/profile-reconciliation/${path}`, import.meta.url),
            ),
            32768,
            false,
          )
        ).toString('base64'),
      })),
    );
    for (const path of ['application-driver.mjs', 'application-supervisor.py'])
      applicationFiles.push({ path, base64: (await load(path, 8192)).toString('base64') });
    const assets: Assets = {
      dockerfile: await load('Dockerfile', 2048),
      driver: await load('driver.mjs', 32768),
      watchdog: await load('watchdog.mjs', 8192),
      scenario: await load('scenario.json', 1024),
      application: Buffer.from(JSON.stringify(applicationFiles)),
      policy: Buffer.from(
        namespaceChrootPolicy(
          await readRegular(
            fileURLToPath(new URL(policy.baseline, import.meta.url)),
            limits.control,
            false,
          ),
        ),
      ),
    };
    if (
      checksum(assets.policy) !== policy.sha256 ||
      !same(parseJson(assets.scenario), {
        id: 'synthetic-click-v1',
        entry: 'src/index.html',
        button: '#run',
        output: '#result',
        initial: '',
        baseline: 'A',
        candidate: 'B',
      })
    )
      fail('unreviewed-worker-configuration');
    assets.scenario = Buffer.from(
      JSON.stringify({
        ...object(parseJson(assets.scenario)),
        profile: profileNameDefinition,
      }),
    );
    const configurationDigest = digest({
      version: 1,
      assets: Object.fromEntries(Object.entries(assets).map(([k, v]) => [k, checksum(v)])),
      limits,
      baseId,
      baseTag,
      applicationDependencies,
      entrypoint,
      engineCommit,
      baselineSha256,
    });
    const journalPath = join(directory, 'journal.sqlite'),
      markerPath = join(directory, 'owner.json');
    if (fresh) {
      await writePrivate(journalPath, Buffer.alloc(0));
      await writePrivate(policyPath, assets.policy);
    }
    const rootIdentity = await identity(directory),
      journalIdentity = await identity(journalPath);
    if (!same(await readRegular(policyPath, limits.control), assets.policy))
      fail('validator-policy-changed');
    let owner: string;
    let marker: Buffer;
    if (fresh) {
      owner = randomUUID();
      marker = Buffer.from(
        JSON.stringify({ version: 1, owner, root: directory, rootIdentity, journalIdentity }),
      );
      await writePrivate(markerPath, marker);
      const fd = await open(
        directory,
        constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
      );
      try {
        await fd.sync();
      } finally {
        await fd.close();
      }
    } else {
      marker = await readRegular(markerPath, 8192);
      const m = exact(parseJson(marker), [
        'version',
        'owner',
        'root',
        'rootIdentity',
        'journalIdentity',
      ]);
      owner = id(m.owner);
      if (
        m.version !== 1 ||
        m.root !== directory ||
        !same(m.rootIdentity, rootIdentity) ||
        !same(m.journalIdentity, journalIdentity)
      )
        fail('validator-owner-mismatch');
    }
    await readRegular(journalPath, limits.journal);
    const hot = names.includes('journal.sqlite-journal');
    if (historical && hot) fail('validator-rollback-sidecar');
    if (hot) await readRegular(join(directory, 'journal.sqlite-journal'), limits.journal * 2);
    db = new DatabaseSync(journalPath, { readOnly: !fresh && !hot });
    db.exec('PRAGMA trusted_schema=OFF;');
    if (historical) db.exec('BEGIN');
    if (
      Object.values(db.prepare('PRAGMA integrity_check').get() ?? {})[0] !== 'ok' ||
      Object.values(db.prepare('PRAGMA page_size').get() ?? {})[0] !== 4096
    )
      fail('corrupt-validator-journal');
    if (fresh) db.exec(`${metaSchema}; ${runSchema};`);
    const schema = db.prepare('SELECT name, type, sql FROM sqlite_master ORDER BY name').all();
    if (
      !same(schema, [
        { name: 'meta', type: 'table', sql: metaSchema },
        { name: 'runs', type: 'table', sql: runSchema },
      ])
    )
      fail('corrupt-validator-schema');
    const decode = (row: Record<string, unknown>) => {
      const body = string(row.body, limits.journal);
      const value: unknown = parseJson(body);
      if (digest(value) !== row.digest) fail('corrupt-validator-journal');
      return value;
    };
    let meta: Meta;
    let records: JournalRecord[] = [];
    if (fresh) meta = { version: 1, owner, configurationDigest, attempts: 0, contribution: 0 };
    else {
      const metaRows = db.prepare('SELECT body, digest FROM meta').all();
      if (metaRows.length !== 1) fail('missing-validator-accounting');
      const m = exact(decode(metaRows[0]), [
        'version',
        'owner',
        'configurationDigest',
        'attempts',
        'contribution',
      ]);
      meta = {
        version: m.version === 3 ? 3 : m.version === 2 ? 2 : 1,
        owner: id(m.owner),
        configurationDigest: sha256(m.configurationDigest),
        attempts: integer(m.attempts, 0, limits.attempts),
        contribution: integer(m.contribution, 0, limits.contribution),
      };
      if (
        (m.version !== 1 && m.version !== 2 && m.version !== 3) ||
        meta.owner !== owner ||
        meta.configurationDigest !== configurationDigest ||
        meta.contribution !== meta.attempts * limits.context
      )
        fail('corrupt-validator-accounting');
      const rows = db.prepare('SELECT id, body, digest FROM runs ORDER BY id').all();
      if (rows.length > limits.attempts + acceptanceCapacity) fail('corrupt-validator-accounting');
      if (meta.version === 1 && rows.length !== meta.attempts) fail('missing-validator-accounting');
      const parsed: JournalRecord[] = rows.map((row, index) => {
        if (row.id !== index + 1) fail('corrupt-validator-accounting');
        const value = decode(row);
        if (meta.version === 1) return { kind: 'execution', run: parseRun(value, meta, assets) };
        const record = object(value);
        if (record.kind === 'execution') {
          exact(record, ['kind', 'run']);
          return { kind: 'execution', run: parseRun(record.run, meta, assets) };
        }
        if (record.kind === 'consumed-acceptance')
          return parseConsumedAcceptance(record, meta, assets);
        return parseAcceptance(record, meta);
      });
      if (
        parsed.filter((r) => recordRun(r)).length !== meta.attempts ||
        parsed.filter((r) => recordAcceptance(r)).length > acceptanceCapacity
      )
        fail('missing-validator-accounting');
      if (
        new Set(parsed.map((r) => key(recordRequest(r)))).size !== parsed.length ||
        new Set(
          parsed.flatMap((r) => {
            const acceptance = recordAcceptance(r),
              run = recordRun(r);
            return [
              ...(acceptance ? [acceptance.acceptanceId] : []),
              ...(run ? [run.intent.runId] : []),
            ];
          }),
        ).size !==
          parsed.length + parsed.filter((r) => r.kind === 'consumed-acceptance').length
      )
        fail('corrupt-validator-identities');
      records = parsed;
    }
    if (
      expectedIdentity &&
      (meta.owner !== expectedIdentity.ownerId ||
        meta.configurationDigest !== expectedIdentity.configurationDigest)
    )
      fail('worker-journal-identity-mismatch');
    if (!same(journalIdentity, await identity(journalPath))) fail('validator-journal-replaced');
    if (historical) {
      const identities: JournalIdentities = {
        root: rootIdentity,
        journal: journalIdentity,
        marker: await identity(markerPath),
        policy: await identity(policyPath),
      };
      const database = db;
      return {
        records,
        guard: () => guardJournalFiles(directory, identities, marker, assets.policy, true),
        close: () => {
          try {
            database.close();
          } finally {
            owners.delete(directory);
          }
        },
      };
    }
    if (!fresh) {
      db.close();
      db = new DatabaseSync(journalPath);
    }
    db.exec(
      'PRAGMA trusted_schema=OFF; PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL; PRAGMA max_page_count=40960;',
    );
    return {
      db,
      meta,
      records,
      assets,
      marker,
      fresh,
      identities: {
        root: rootIdentity,
        journal: journalIdentity,
        marker: await identity(markerPath),
        policy: await identity(policyPath),
      },
    };
  } catch (error) {
    try {
      db?.close();
    } finally {
      owners.delete(directory);
    }
    throw error;
  }
}

/** Writes the meta row and, if given, one run's record in one immediate transaction. The caller
 * rolls back and marks the journal broken on failure. */
export function writeJournal(db: DatabaseSync, meta: Meta, records: JournalRecord[], run?: Run) {
  const body = JSON.stringify(meta);
  db.exec('BEGIN IMMEDIATE');
  db.prepare(
    'INSERT INTO meta VALUES(1,?,?) ON CONFLICT(id) DO UPDATE SET body=excluded.body,digest=excluded.digest',
  ).run(body, digest(meta));
  if (run) {
    const record = records.find((r) => recordRun(r) === run) ?? fail('missing-validator-run');
    const saved = meta.version === 1 ? run : record;
    const value = JSON.stringify(saved);
    if (Buffer.byteLength(value) > limits.evidence + limits.control) fail('validator-record-limit');
    db.prepare(
      'INSERT INTO runs VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET body=excluded.body,digest=excluded.digest',
    ).run(records.indexOf(record) + 1, value, digest(saved));
  }
  db.exec('COMMIT');
}
