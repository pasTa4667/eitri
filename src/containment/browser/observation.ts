// The observation protocol: the worker's framed stdout, its containment census and scenario
// observations, the outcome they classify to, and the container inspection checks (applied
// configuration and ownership labels). Pure: bytes and inspection JSON in, verdicts out.
import { checksum, validateOutput } from '../../artifacts.ts';
import { digest, fail } from '../../domain.ts';
import { profileNameDefinition } from '../../profile-name-definition.ts';
import type { ProfileNameActual } from '../../profile-name-definition.ts';
import type { FrozenBrowserOutcome, FrozenBrowserRequest } from './types.ts';
import type { Run } from './journal.ts';
import {
  applicationVariant,
  admitApplicationResult,
} from '../../../scripts/profile-reconciliation/application.mjs';
import { isSandboxStatusVerified } from '../../../prototypes/chromium/sandbox-status.mjs';
import { baseId, entrypoint, labelOwner, labelRun, limits } from './configuration.ts';
import { array, exact, imageId, object, parseJson, same, string } from './values.ts';
import type { Json, ObjectValue } from './values.ts';

// Re-exported so the validator reaches the application scenario policy only through this module.
export { applicationVariant };
export type Manifest = { path: string; size: number; sha256: string }[];
/** The run identity every wire frame must carry. */
export type WireBinding = Readonly<{
  nonce: string;
  requestDigest: string;
  request: FrozenBrowserRequest;
}>;
/** The worker assets whose digests the observations must report. */
export type WorkerAssets = Readonly<{ driver: Buffer; watchdog: Buffer; scenario: Buffer }>;
export const isApplication = (request: FrozenBrowserRequest) =>
  request.scenarioId === 'fixture-profile-v1' || request.scenarioId === 'fixture-cart-v1';
export function envSet(value: unknown): string[] {
  const bindings = array(value, 64).map((v) => string(v, 4096));
  const keys = bindings.map((v) => {
    if (!/^[A-Za-z_][A-Za-z0-9_]*=/.test(v)) fail('invalid-environment');
    return v.slice(0, v.indexOf('='));
  });
  if (new Set(keys).size !== keys.length) fail('duplicate-environment');
  return bindings.sort();
}
export function single(value: unknown): ObjectValue {
  const rows = array(value, 1);
  if (rows.length !== 1) return fail('invalid-docker-inspection');
  return object(rows[0]);
}
export function verifyImage(value: unknown, base = false): ObjectValue {
  const image = object(value);
  imageId(image.Id);
  if (base && image.Id !== baseId) fail('base-image-changed');
  if (image.Architecture !== 'arm64' || image.Os !== 'linux') fail('image-platform');
  const config = object(image.Config),
    root = object(image.RootFS);
  if (
    (config.OnBuild !== null && config.OnBuild !== undefined && array(config.OnBuild, 0).length) ||
    root.Type !== 'layers' ||
    !array(root.Layers, 256).length
  )
    fail('image-ancestry');
  for (const layer of array(root.Layers, 256)) imageId(layer);
  envSet(config.Env);
  if (config.Healthcheck || config.Volumes || config.ExposedPorts || config.Shell)
    fail('image-executable-configuration');
  if (
    envSet(config.Env).some((v) =>
      /^(NODE_OPTIONS|NODE_PATH|NODE_INSPECT_RESUME_ON_START|LD_PRELOAD|LD_LIBRARY_PATH|DEBUG)=/.test(
        v,
      ),
    )
  )
    fail('image-environment');
  return image;
}
function verifyWitness(value: unknown, initial: string): ObjectValue {
  const r = exact(value, [
    'pid',
    'startTicks',
    'ppid',
    'state',
    'uid',
    'capEff',
    'capPrm',
    'capBnd',
    'nnp',
    'seccomp',
    'nspid',
    'userNamespace',
    'uidMap',
    'gidMap',
  ]);
  const pid = string(r.pid, 10),
    ns = string(r.userNamespace, 64);
  if (
    !/^[1-9]\d*$/.test(pid) ||
    !/^[1-9]\d{0,19}$/.test(string(r.startTicks, 20)) ||
    !/^(0|[1-9]\d*)$/.test(string(r.ppid, 10)) ||
    !['live', 'zombie'].includes(string(r.state, 6)) ||
    !/^user:\[[1-9]\d*\]$/.test(ns) ||
    !same(r.uid, [1001, 1001, 1001, 1001]) ||
    r.nnp !== '1' ||
    r.seccomp !== '2'
  )
    fail('process-security');
  for (const cap of [r.capEff, r.capPrm, r.capBnd])
    if (!/^[0-9a-f]{16}$/.test(string(cap, 16))) fail('process-capability');
  for (const map of [r.uidMap, r.gidMap]) {
    const text = string(map, 256);
    if (!/^[0-9 \t\n]+$/.test(text) || !text.trim()) fail('namespace-map');
  }
  const nspid = string(r.nspid, 64);
  if (!/^[1-9]\d*(?:[ \t]+[1-9]\d*)*$/.test(nspid) || nspid.split(/[ \t]+/)[0] !== pid)
    fail('namespace-pid');
  if (ns === initial) {
    if ([r.capEff, r.capPrm, r.capBnd].some((c) => c !== '0000000000000000'))
      fail('initial-capability');
  } else {
    if (
      ![r.uidMap, r.gidMap].every((m) => /^1001[ \t]+1001[ \t]+1$/.test(string(m).trim())) ||
      !/^[1-9]\d*(?:[ \t]+[1-9]\d*)+$/.test(nspid)
    )
      fail('nested-namespace');
    if (!['0000000000000000', '000001ffffffffff'].includes(string(r.capBnd)))
      fail('process-bounding-capability');
  }
  return r;
}
function verifyCensus(r: ObjectValue) {
  const initial = string(object(r.outer).userNamespace, 64);
  const outer = verifyWitness(r.outer, initial),
    watchdog = verifyWitness(r.watchdog, initial);
  if (
    watchdog.pid !== '1' ||
    watchdog.ppid !== '0' ||
    watchdog.userNamespace !== initial ||
    outer.pid === '1' ||
    outer.state !== 'live' ||
    watchdog.state !== 'live'
  )
    fail('outer-identity');
  const processes = array(r.processes, 256).map((p) => verifyWitness(p, initial));
  const byPid = new Map<string, ObjectValue>();
  for (const p of processes) {
    const pid = string(p.pid);
    if (byPid.has(pid)) fail('duplicate-process-witness');
    byPid.set(pid, p);
  }
  if (!same(byPid.get(string(outer.pid)), outer) || !same(byPid.get('1'), watchdog))
    fail('missing-outer');
  for (const p of processes) {
    const seen = new Set<string>();
    let current = p;
    while (current.pid !== '1') {
      const pid = string(current.pid);
      if (seen.has(pid)) fail('process-ancestry-cycle');
      seen.add(pid);
      const parent = byPid.get(string(current.ppid));
      if (!parent || BigInt(string(parent.startTicks)) > BigInt(string(current.startTicks)))
        return fail('process-parent');
      current = parent;
    }
  }
  const labels = array(r.labels, 256).map((raw) => {
    const label = exact(raw, ['pid', 'startTicks', 'role']);
    const p = byPid.get(string(label.pid, 10));
    if (
      !p ||
      p.startTicks !== label.startTicks ||
      p.state !== 'live' ||
      !['browser', 'renderer'].includes(string(label.role, 8)) ||
      p.pid === outer.pid ||
      p.pid === '1'
    )
      return fail('invalid-cdp-label');
    return { p, role: label.role };
  });
  if (new Set(labels.map((l) => l.p.pid)).size !== labels.length) fail('duplicate-cdp-label');
  const browsers = labels.filter((l) => l.role === 'browser');
  const renderers = labels.filter((l) => l.role === 'renderer').map((l) => l.p);
  if (browsers.length !== 1 || !renderers.length) fail('missing-browser-witnesses');
  const browser = browsers[0]!.p;
  if (browser.ppid !== outer.pid || browser.userNamespace !== initial) fail('browser-identity');
  for (const renderer of renderers) {
    if (
      renderer.userNamespace === initial ||
      renderer.capEff !== '0000000000000000' ||
      renderer.capPrm !== '0000000000000000'
    )
      fail('renderer-security');
    let current = renderer;
    while (current.pid !== browser.pid) {
      if (current.pid === '1') fail('renderer-ancestry');
      current = byPid.get(string(current.ppid))!;
    }
  }
  for (const p of processes) {
    if (p.capEff === '0000000000000000' && p.capPrm === '0000000000000000') continue;
    if (
      p.userNamespace === initial ||
      p.state !== 'live' ||
      p.capEff !== '0000000000200000' ||
      p.capPrm !== '0000000000200000' ||
      labels.some((l) => l.p === p) ||
      !renderers.some((child) => child.ppid === p.pid && child.userNamespace === p.userNamespace)
    )
      fail('unwitnessed-renderer-parent-capability');
  }
}
export function observations(
  value: unknown,
  manifest: Manifest,
  assets: WorkerAssets,
  request: FrozenBrowserRequest,
): ObjectValue {
  const r = exact(value, [
    'runtime',
    'driverSha256',
    'watchdogSha256',
    'scenarioSha256',
    'outer',
    'watchdog',
    'processes',
    'labels',
    'sandboxText',
    'budgets',
    'restrictions',
    'manifest',
    'stage',
    ...(isApplication(request)
      ? ['scenarioId', 'application']
      : request.scenarioId === 'profile-name-v1'
        ? ['scenarioId', 'profile']
        : ['literal']),
    'events',
    'canaryAfter',
  ]);
  if (
    !same(r.runtime, { node: 'v26.5.0', arch: 'arm64', uid: 1001 }) ||
    r.driverSha256 !== checksum(assets.driver) ||
    r.watchdogSha256 !== checksum(assets.watchdog) ||
    r.scenarioSha256 !== checksum(assets.scenario) ||
    !same(r.manifest, manifest)
  )
    fail('worker-provenance');
  verifyCensus(r);
  if (!isSandboxStatusVerified(string(r.sandboxText, 16384))) fail('sandbox-status');
  const b = exact(r.budgets, ['memory.max', 'memory.swap.max', 'pids.max', 'cpu.max']);
  const cpu = string(b['cpu.max'], 128).split(/\s+/);
  if (
    b['memory.max'] !== '4294967296' ||
    b['memory.swap.max'] !== '0' ||
    b['pids.max'] !== '256' ||
    cpu.length !== 2 ||
    !cpu.every((n) => /^[1-9]\d*$/.test(n)) ||
    Number(cpu[0]) / Number(cpu[1]) !== 2
  )
    fail('runtime-budgets');
  const restrictions = exact(r.restrictions, [
    'root',
    'snapshot',
    'socket',
    'hostPath',
    'canary',
    'egress',
  ]);
  if (
    restrictions.root !== 'EROFS' ||
    !['EROFS', 'EACCES'].includes(string(restrictions.snapshot)) ||
    restrictions.socket !== 'ENOENT' ||
    restrictions.hostPath !== 'ENOENT' ||
    restrictions.canary !== 'ENOENT' ||
    !['ENETUNREACH', 'EHOSTUNREACH', 'EACCES', 'EPERM'].includes(string(restrictions.egress)) ||
    r.canaryAfter !== 'ENOENT'
  )
    fail('runtime-restrictions');
  scenarioObservations(r, request, manifest);
  return r;
}
const profileDefinitionSha256 = checksum(Buffer.from(JSON.stringify(profileNameDefinition)));
function profileActuals(value: unknown): ProfileNameActual[] {
  const values = array(value, profileNameDefinition.cases.length);
  return values.map((value, index) => {
    const r = object(value);
    if (r.caseId !== profileNameDefinition.cases[index].id) fail('profile-case-order');
    if (r.kind === 'returned') {
      exact(r, ['caseId', 'kind', 'value']);
      return {
        caseId: profileNameDefinition.cases[index].id,
        kind: r.kind,
        value: string(r.value, 4096),
      };
    }
    exact(r, ['caseId', 'kind']);
    if (r.kind !== 'threw' && r.kind !== 'invalid-return') return fail('profile-actual');
    return { caseId: profileNameDefinition.cases[index].id, kind: r.kind };
  });
}
function reviewedProfileHelper(manifest: Json): boolean {
  const source = profileNameDefinition.reviewedCapture.source;
  return array(manifest, 1024).some((entry) =>
    same(entry, {
      path: source.virtualPath,
      size: source.size,
      sha256: source.sha256,
    }),
  );
}
export function scenarioObservations(
  r: ObjectValue,
  request: FrozenBrowserRequest,
  manifest: Manifest,
) {
  if (!['startup-failed', 'action-failed', 'complete'].includes(string(r.stage)))
    fail('scenario-stage');
  if (isApplication(request)) {
    if (
      r.stage !== 'complete' ||
      r.scenarioId !== request.scenarioId ||
      Object.hasOwn(r, 'literal') ||
      Object.hasOwn(r, 'profile')
    )
      fail('application-scenario');
    admitApplicationResult(request.scenarioId, manifest, r.application);
  } else if (request.scenarioId === 'profile-name-v1') {
    if (Object.hasOwn(r, 'literal') || r.scenarioId !== request.scenarioId)
      fail('profile-scenario');
    const p = exact(r.profile, ['definitionSha256', 'actuals', 'diagnostic']);
    if (p.definitionSha256 !== profileDefinitionSha256) fail('profile-definition');
    const actuals = profileActuals(p.actuals);
    if (r.stage === 'complete') {
      if (actuals.length !== profileNameDefinition.cases.length) fail('profile-incomplete');
      if (!manifest.some((entry) => entry.path === profileNameDefinition.helper))
        fail('profile-helper');
    }
    if (p.diagnostic !== null) {
      exact(p.diagnostic, ['caseId', 'nativeTypeError', 'name', 'message', 'firstFrame']);
      if (
        !reviewedProfileHelper(r.manifest) ||
        actuals[0]?.kind !== 'threw' ||
        !same(p.diagnostic, profileNameDefinition.diagnostic)
      )
        fail('profile-diagnostic');
    }
  } else {
    if (
      Object.hasOwn(r, 'profile') ||
      Object.hasOwn(r, 'scenarioId') ||
      (r.stage === 'complete' ? typeof r.literal !== 'string' : r.literal !== null)
    )
      fail('scenario-stage');
    if (r.literal !== null) string(r.literal, 1024);
  }
  let eventBytes = 0;
  for (const value of array(r.events, 32)) {
    const event = exact(value, ['kind', 'text']);
    if (!['console', 'console-error', 'page-error'].includes(string(event.kind)))
      fail('invalid-page-event');
    eventBytes += Buffer.byteLength(string(event.text, 1024));
  }
  if (eventBytes > 8192) fail('page-event-overflow');
}
export function protocol(
  bytes: Buffer,
  intent: WireBinding,
  manifest: Manifest,
  assets: WorkerAssets,
) {
  if (bytes.length > limits.stdout) fail('wire-overflow');
  const lines = new TextDecoder('utf-8', { fatal: true }).decode(bytes).split('\n');
  if (
    lines.length !== 4 ||
    lines[3] !== '' ||
    Buffer.byteLength(lines[0]) > limits.control ||
    Buffer.byteLength(lines[2]) > limits.control
  )
    fail('invalid-wire-framing');
  const frame = (line: string, kind: string) => {
    const parsed = parseJson(line);
    if (JSON.stringify(parsed) !== line) fail('noncanonical-wire-record');
    const r = exact(parsed, ['version', 'kind', 'nonce', 'requestDigest', 'data']);
    if (
      r.version !== 1 ||
      r.kind !== kind ||
      r.nonce !== intent.nonce ||
      r.requestDigest !== intent.requestDigest
    )
      fail('invalid-wire-binding');
    return r.data;
  };
  const observed = observations(frame(lines[0], 'observations'), manifest, assets, intent.request);
  const p = exact(frame(lines[1], 'png'), ['mime', 'base64']);
  const end = exact(frame(lines[2], 'end'), ['observationsSha256', 'pngSha256']);
  const base64 = string(p.base64, Math.ceil((4 * 1024 ** 2) / 3) * 4);
  if (p.mime !== 'image/png') fail('invalid-png-mime');
  const png = validateOutput({
    label: 'Browser screenshot',
    mime: 'image/png',
    bytes: Buffer.from(base64, 'base64'),
  });
  if (
    png.toString('base64') !== base64 ||
    end.pngSha256 !== checksum(png) ||
    end.observationsSha256 !== checksum(Buffer.from(lines[0]))
  )
    fail('wire-integrity');
  return {
    observed,
    png: { mime: 'image/png' as const, size: png.length, sha256: checksum(png), base64 },
  };
}
export function classify(
  request: FrozenBrowserRequest,
  observed: ObjectValue,
): FrozenBrowserOutcome {
  if (
    observed.stage !== 'complete' ||
    array(observed.events, 32).some((e) => object(e).kind !== 'console')
  )
    return { kind: 'unrelated-failure' };
  if (isApplication(request)) {
    const { red } = admitApplicationResult(
      request.scenarioId,
      observed.manifest,
      observed.application,
    );
    return {
      kind:
        request.role === 'baseline'
          ? red
            ? 'baseline-reproduced'
            : 'baseline-not-reproduced'
          : red
            ? 'candidate-failed'
            : 'candidate-passed',
    };
  }
  if (request.scenarioId === 'profile-name-v1') {
    const p = object(observed.profile);
    const actuals = profileActuals(p.actuals);
    if (request.role === 'baseline')
      return {
        kind: !reviewedProfileHelper(observed.manifest)
          ? 'unrelated-failure'
          : same(p.diagnostic, profileNameDefinition.diagnostic)
            ? 'baseline-reproduced'
            : 'baseline-not-reproduced',
      };
    return {
      kind: actuals.every(
        (actual, index) =>
          actual.kind === 'returned' &&
          actual.value === profileNameDefinition.cases[index].expected,
      )
        ? 'candidate-passed'
        : 'candidate-failed',
    };
  }
  if (observed.literal !== 'A' && observed.literal !== 'B') return { kind: 'unrelated-failure' };
  return {
    kind:
      request.role === 'baseline'
        ? observed.literal === 'A'
          ? 'baseline-reproduced'
          : 'baseline-not-reproduced'
        : observed.literal === 'B'
          ? 'candidate-passed'
          : 'candidate-failed',
  };
}

/** The created container's applied configuration, checked against the reviewed contract. */
export function inspectApplied(
  run: Pick<Run, 'intent' | 'ledger'>,
  container: ObjectValue,
  derivedId: string,
  expectedEnv: string[],
  reviewedPolicy: Buffer,
): ObjectValue {
  labels(run, container.Config);
  if (
    run.ledger.container.kind !== 'acquired' ||
    container.Id !== run.ledger.container.id ||
    container.Image !== derivedId ||
    object(container.State).Status !== 'created' ||
    !same(container.Mounts, [])
  )
    fail('container-identity');
  const c = object(container.Config),
    h = object(container.HostConfig);
  if (
    c.User !== '1001:1001' ||
    c.WorkingDir !== '/opt/eitri' ||
    !same(c.Entrypoint, entrypoint) ||
    (c.Cmd !== undefined && c.Cmd !== null && !same(c.Cmd, [])) ||
    c.Healthcheck ||
    c.Volumes ||
    c.ExposedPorts ||
    c.StopTimeout !== 2 ||
    c.OpenStdin !== false ||
    c.Tty !== false ||
    !same(envSet(c.Env), expectedEnv)
  )
    fail('container-configuration');
  for (const field of [
    'Binds',
    'Mounts',
    'VolumesFrom',
    'Devices',
    'DeviceRequests',
    'Links',
    'ExtraHosts',
    'GroupAdd',
    'Dns',
    'DnsOptions',
    'DnsSearch',
    'CapAdd',
  ])
    if (h[field] !== undefined && h[field] !== null && array(h[field], 0).length)
      fail('container-host-binding');
  for (const field of ['PortBindings', 'Sysctls', 'StorageOpt', 'Annotations'])
    if (h[field] !== undefined && h[field] !== null && Object.keys(object(h[field])).length)
      fail('container-host-options');
  for (const field of [
    'PidMode',
    'UTSMode',
    'UsernsMode',
    'CgroupParent',
    'ContainerIDFile',
    'VolumeDriver',
  ])
    if (h[field] !== undefined && h[field] !== '') fail('container-host-namespace');
  if (
    h.NetworkMode !== 'none' ||
    h.ReadonlyRootfs !== true ||
    h.Privileged !== false ||
    !same(h.CapDrop, ['ALL']) ||
    h.Memory !== 4294967296 ||
    h.MemorySwap !== 4294967296 ||
    h.NanoCpus !== 2e9 ||
    h.PidsLimit !== 256 ||
    h.IpcMode !== 'private' ||
    h.ShmSize !== 256 * 1024 ** 2 ||
    h.PublishAllPorts !== false ||
    h.AutoRemove !== false ||
    (h.Runtime !== undefined && h.Runtime !== 'runc') ||
    (h.CgroupnsMode !== undefined && h.CgroupnsMode !== 'private') ||
    !same(h.Tmpfs, { '/tmp': 'rw,exec,nosuid,size=256m,uid=1001,gid=1001' }) ||
    !same(h.Ulimits, [{ Name: 'core', Hard: 0, Soft: 0 }])
  )
    fail('container-resource-contract');
  for (const field of [
    'CpuShares',
    'CpuPeriod',
    'CpuQuota',
    'CpuRealtimePeriod',
    'CpuRealtimeRuntime',
    'CpuCount',
    'CpuPercent',
    'MemoryReservation',
    'KernelMemory',
    'KernelMemoryTCP',
    'BlkioWeight',
    'IOMaximumIOps',
    'IOMaximumBandwidth',
    'OomScoreAdj',
  ])
    if (h[field] !== undefined && h[field] !== null && h[field] !== 0)
      fail('container-resource-override');
  for (const field of ['CpusetCpus', 'CpusetMems', 'Isolation'])
    if (h[field] !== undefined && h[field] !== '') fail('container-resource-override');
  for (const field of [
    'DeviceCgroupRules',
    'BlkioWeightDevice',
    'BlkioDeviceReadBps',
    'BlkioDeviceWriteBps',
    'BlkioDeviceReadIOps',
    'BlkioDeviceWriteIOps',
  ])
    if (h[field] !== undefined && h[field] !== null && array(h[field], 0).length)
      fail('container-device-override');
  if (
    (h.Init !== undefined && h.Init !== null && h.Init !== false) ||
    (h.OomKillDisable !== undefined && h.OomKillDisable !== null && h.OomKillDisable !== false) ||
    (h.MemorySwappiness !== undefined && h.MemorySwappiness !== null && h.MemorySwappiness !== -1)
  )
    fail('container-runtime-override');
  const restart = object(h.RestartPolicy);
  if (restart.Name !== 'no' || restart.MaximumRetryCount !== 0) fail('container-restart-policy');
  const opts = array(h.SecurityOpt, 2).map((s) => string(s, limits.control));
  if (
    opts.length !== 2 ||
    opts.filter((s) => s === 'no-new-privileges' || s === 'no-new-privileges=true').length !== 1 ||
    opts.filter(
      (s) => s.startsWith('seccomp=') && same(parseJson(s.slice(8)), parseJson(reviewedPolicy)),
    ).length !== 1
  )
    fail('container-security-policy');
  return {
    image: derivedId,
    inspectionSha256: digest({ config: c, hostConfig: h, mounts: container.Mounts }),
    config: {
      User: c.User,
      WorkingDir: c.WorkingDir,
      Entrypoint: c.Entrypoint,
      Cmd: [],
      StopTimeout: c.StopTimeout,
      OpenStdin: c.OpenStdin,
      Tty: c.Tty,
      Env: envSet(c.Env),
      Labels: { [labelOwner]: run.intent.owner, [labelRun]: run.intent.runId },
    },
    hostConfig: Object.fromEntries(
      [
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
      ]
        .filter((field) => field in h)
        .map((field) => [field, h[field]]),
    ),
    mounts: [],
  };
}

/** The ownership labels every derived image and container must carry. */
export function labels(run: Pick<Run, 'intent'>, value: unknown) {
  const labels = object(object(value).Labels);
  if (labels[labelOwner] !== run.intent.owner || labels[labelRun] !== run.intent.runId)
    fail('resource-ownership-mismatch');
}
