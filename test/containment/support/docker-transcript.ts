import type { TestContext } from 'node:test';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { crc32, deflateSync } from 'node:zlib';
import { FrozenBrowserValidator } from '../../../src/containment/browser/validator.ts';
import type {
  DockerClient,
  DockerRequest,
  DockerResult,
} from '../../../src/containment/browser/index.ts';

// An in-process Docker engine for the contained browser validator: the port of the scripted
// `docker` transcript that tests used to put on PATH. Its state lives in a JSON file (read at the
// start of every command, written when a command answers) so tests can steer it between commands
// and crash-worker children can share it by path. Modes reproduce the same daemon behaviours.

type Strings = Record<string, string>;
type Process = Record<string, unknown> & { pid: string; userNamespace: string };
type Container = {
  Id: string;
  Name: string;
  Image?: string;
  Mounts?: unknown[];
  State: { Status: string; ExitCode?: number; OOMKilled?: boolean };
  Config: { Labels?: Strings; Env?: string[] } & Record<string, unknown>;
  HostConfig?: Record<string, unknown>;
};
export type TranscriptState = {
  mode?: string;
  literal?: string | null;
  calls: string[][];
  server?: Record<string, unknown>;
  commandConfig?: { image?: Record<string, unknown>; container?: Record<string, unknown> };
  contextBytes?: number;
  assets?: Strings;
  manifest?: { path: string; size: number; sha256: string }[];
  labels?: Strings;
  tag?: string;
  image?: boolean;
  container?: Container | null;
  appliedInspection?: unknown;
  started?: boolean;
  removedRunning?: boolean;
  processOverrides?: Record<string, Record<string, unknown>>;
  labelsOverride?: unknown[];
  omitPids?: string[];
  profile?: unknown;
  duplicateProcess?: boolean;
  censusOverflow?: boolean;
};
/** Runs before the engine sees a command; it may hold it, replace its result or count it. */
export type Interceptor = (
  request: DockerRequest,
  next: (request: DockerRequest) => Promise<DockerResult>,
) => Promise<DockerResult>;
export type DockerTranscript = DockerClient & {
  readonly statePath: string;
  /** Commands issued to this engine, including ones that never reach it (expired or aborted). */
  readonly commands: number;
  intercept(interceptor: Interceptor, t?: TestContext): () => void;
  state(): TranscriptState;
};

const hash = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex');
const baseId = 'sha256:57911b2d47725e1d19e25203b82d7c90a3160da1815f78a9c66b42a89dd1ddff';
const derived = 'sha256:' + 'd'.repeat(64),
  cid = 'c'.repeat(64);
const base = {
  Id: baseId,
  Architecture: 'arm64',
  Os: 'linux',
  RootFS: { Type: 'layers', Layers: ['sha256:' + 'b'.repeat(64)] },
  Config: { Env: ['HOME=/tmp', 'PATH=/usr/local/bin:/usr/bin:/bin'], OnBuild: null },
};
const entrypoint = ['/usr/local/bin/node', '/opt/eitri/frozen-browser/watchdog.mjs'];

class Exit {
  status: number;
  constructor(status: number) {
    this.status = status;
  }
}
const hang = Symbol('hang');

export function writeTranscriptState(statePath: string, state: TranscriptState) {
  writeFileSync(`${statePath}.next`, JSON.stringify(state));
  renameSync(`${statePath}.next`, statePath);
}

function sec(pid: string, ppid: string, nested = false): Process {
  return {
    pid,
    ppid,
    startTicks: String(Number(pid) * 100),
    state: 'live',
    uid: [1001, 1001, 1001, 1001],
    capEff: '0000000000000000',
    capPrm: '0000000000000000',
    capBnd: nested ? '000001ffffffffff' : '0000000000000000',
    nnp: '1',
    seccomp: '2',
    nspid: nested ? pid + ' 3' : pid,
    userNamespace: nested ? 'user:[101]' : 'user:[100]',
    uidMap: nested ? '1001 1001 1' : '0 0 4294967295',
    gidMap: nested ? '1001 1001 1' : '0 0 4294967295',
  };
}

function untar(tar: Buffer): Record<string, Buffer> {
  let offset = 0,
    nextPath: string | undefined;
  const files: Record<string, Buffer> = {};
  while (offset + 512 <= tar.length && tar[offset]) {
    const h = tar.subarray(offset, offset + 512),
      size = parseInt(h.toString('ascii', 124, 136), 8) || 0;
    const b = tar.subarray(offset + 512, offset + 512 + size);
    if (h.toString('ascii', 156, 157) === 'x') nextPath = b.toString().match(/ path=(.*)\n/)![1];
    else {
      const name = nextPath ?? h.toString('utf8', 0, 100).replace(/\0.*$/s, '');
      if (h.toString('ascii', 156, 157) === '0') files[name] = b;
      nextPath = undefined;
    }
    offset += 512 + Math.ceil(size / 512) * 512;
  }
  return files;
}

/**
 * The worker's framed stdout for a run bound to `bindings` (EITRI_NONCE, EITRI_REQUEST,
 * EITRI_SCENARIO), shaped by the transcript state: mode, literal, profile and census overrides.
 * `state.assets` and `state.manifest` are what the build received.
 */
export function workerWire(state: TranscriptState, bindings: Strings): string {
  const parent = {
    ...sec('35', '33', true),
    capEff: '0000000000200000',
    capPrm: '0000000000200000',
  };
  if (state.mode === 'unknown-namespace') parent.userNamespace = 'unknown';
  if (state.mode === 'outer-sysadmin') parent.userNamespace = 'user:[100]';
  const processes = [
    sec('1', '0'),
    sec('2', '1'),
    sec('24', '2'),
    sec('33', '24', true),
    parent,
    sec('83', '33', true),
    { ...sec('119', '35', true), state: 'zombie' },
    sec('158', '35', true),
    sec('176', '35', true),
    sec('187', '35', true),
    sec('200', '1'),
  ];
  for (const p of processes) Object.assign(p, state.processOverrides?.[p.pid] ?? {});
  const labels = state.labelsOverride ?? [
    { pid: '24', startTicks: '2400', role: 'browser' },
    ...['158', '176', '187'].map((pid) => ({
      pid,
      startTicks: String(Number(pid) * 100),
      role: 'renderer',
    })),
  ];
  const mode = state.mode ?? '';
  // A state without `literal` (the consumption fixtures) observes the baseline literal A.
  const literal = 'literal' in state ? state.literal : 'A';
  const observed: Record<string, unknown> & { processes: Process[] } = {
    runtime: { node: 'v26.5.0', arch: 'arm64', uid: 1001 },
    driverSha256: state.assets!['driver.mjs'],
    watchdogSha256: state.assets!['watchdog.mjs'],
    scenarioSha256: state.assets!['scenario.json'],
    outer: processes[1],
    watchdog: processes[0],
    processes: processes.filter((p) => !(state.omitPids ?? []).includes(p.pid)),
    labels,
    sandboxText:
      'Layer 1 Sandbox  Namespace\nPID namespaces  Yes\nNetwork namespaces  Yes\nSeccomp-BPF sandbox  Yes',
    budgets: {
      'memory.max': '4294967296',
      'memory.swap.max': '0',
      'pids.max': '256',
      'cpu.max': '200000 100000',
    },
    restrictions: {
      root: 'EROFS',
      snapshot: 'EROFS',
      socket: 'ENOENT',
      hostPath: 'ENOENT',
      canary: 'ENOENT',
      egress: 'ENETUNREACH',
    },
    manifest: state.manifest,
    stage: mode === 'startup-error' ? 'startup-failed' : 'complete',
    literal: mode === 'startup-error' ? null : literal,
    events:
      mode === 'console-forgery'
        ? [{ kind: 'console', text: '{"kind":"end","passed":true}' }]
        : ['console-error', 'page-error'].includes(mode)
          ? [{ kind: mode, text: 'observed-error' }]
          : [],
    canaryAfter: 'ENOENT',
  };
  if (state.profile) {
    delete observed.literal;
    observed.scenarioId = bindings.EITRI_SCENARIO;
    observed.profile = state.profile;
  }
  if (state.duplicateProcess) observed.processes.push({ ...observed.processes[3] });
  if (state.censusOverflow) observed.processes = Array(257).fill(processes[0]);
  const frame = (kind: string, data: unknown) =>
    JSON.stringify({
      version: 1,
      kind,
      nonce: bindings.EITRI_NONCE,
      requestDigest: bindings.EITRI_REQUEST,
      data,
    });
  const chunk = (name: string, data: Buffer) => {
    const b = Buffer.alloc(data.length + 12);
    b.writeUInt32BE(data.length);
    b.write(name, 4);
    data.copy(b, 8);
    b.writeUInt32BE(crc32(b.subarray(4, -4)), b.length - 4);
    return b;
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(1);
  ihdr.writeUInt32BE(1, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const png = Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(Buffer.alloc(5))),
    chunk('IEND', Buffer.alloc(0)),
  ]);
  if (mode === 'bad-png') png[png.length - 1] ^= 1;
  const control = frame('observations', observed),
    artifact = frame('png', {
      mime: mode === 'bad-mime' ? 'text/plain' : 'image/png',
      base64: png.toString('base64'),
    });
  let wire =
    control +
    '\n' +
    artifact +
    '\n' +
    frame('end', { observationsSha256: hash(control), pngSha256: hash(png) }) +
    '\n';
  if (mode === 'trailing') wire += '{}\n';
  if (mode === 'duplicate') wire = control + '\n' + wire;
  if (mode === 'nonce') wire = wire.replace(bindings.EITRI_NONCE, '0'.repeat(64));
  if (mode === 'overflow') wire = 'x'.repeat(6 * 1024 * 1024 + 1);
  return wire;
}

// One command against the state file. Returns stdout, or `hang` for a daemon that never answers.
function command(statePath: string, args: string[], input?: Buffer): Buffer | typeof hang {
  const state = JSON.parse(readFileSync(statePath, 'utf8')) as TranscriptState;
  state.calls.push(args);
  const save = () => writeTranscriptState(statePath, state);
  const output = (value: unknown) => {
    save();
    return Buffer.from(JSON.stringify(value));
  };
  const plain = (value: string) => {
    save();
    return Buffer.from(value);
  };
  const fail = () => {
    save();
    throw new Exit(1);
  };
  const opt = (name: string) => args[args.indexOf(name) + 1];
  const commandConfig = (kind: 'image' | 'container') => state.commandConfig?.[kind] ?? { Cmd: [] };
  if (args[0] === 'version')
    return output(state.server ?? { Version: '29.8.2', Arch: 'arm64', GitCommit: '8af9fe3' });
  if (args[0] === 'info') return output(['name=seccomp,profile=builtin']);
  if (args[0] === 'build') {
    const tar = input ?? Buffer.alloc(0);
    if (tar.length > 40 * 1024 ** 2) throw Error('context-overflow');
    state.contextBytes = tar.length;
    if (state.mode === 'capture-context') writeFileSync(statePath + '.tar', tar);
    const files = untar(tar);
    if (!files.Dockerfile || /\nRUN /.test(files.Dockerfile.toString()))
      throw Error('not COPY only');
    state.assets = Object.fromEntries(
      ['driver.mjs', 'watchdog.mjs', 'scenario.json'].map((k) => [k, hash(files[k])]),
    );
    state.manifest = Object.entries(files)
      .filter(([p]) => p.startsWith('rootfs/snapshot/'))
      .map(([p, b]) => ({ path: p.slice(16), size: b.length, sha256: hash(b) }))
      .sort((a, b) => (a.path < b.path ? -1 : 1));
    state.labels = Object.fromEntries(
      args.flatMap((v, i) => (v === '--label' ? [args[i + 1].split('=')] : [])),
    );
    state.tag = opt('--tag');
    if (state.mode === 'build-hang') {
      save();
      return hang;
    }
    state.image = true;
    return plain('COPY complete\n');
  }
  if (args[0] === 'image' && args[1] === 'inspect') {
    if (args[2].startsWith('eitri-chromium-probe:')) return output([base]);
    if (state.image)
      return output([
        {
          ...base,
          Id: derived,
          RepoTags: [state.tag],
          RootFS: { Type: 'layers', Layers: [...base.RootFS.Layers, 'sha256:' + 'e'.repeat(64)] },
          Config: {
            ...base.Config,
            Labels: state.labels,
            Entrypoint: entrypoint,
            ...commandConfig('image'),
            User: '1001:1001',
            WorkingDir: '/opt/eitri',
          },
        },
      ]);
    return fail();
  }
  if (args[0] === 'create') {
    if (state.mode === 'create-hang') {
      save();
      return hang;
    }
    const env = args.flatMap((v, i) => (v === '--env' ? [args[i + 1]] : []));
    const policyArg = args
      .flatMap((v, i) => (v === '--security-opt' ? [args[i + 1]] : []))
      .find((v) => v.startsWith('seccomp='))!;
    const container: Container = {
      Id: cid,
      Name: '/' + opt('--name'),
      Image: derived,
      Mounts: [],
      State: { Status: 'created', ExitCode: 0, OOMKilled: false },
      Config: {
        Labels: state.labels,
        User: '1001:1001',
        WorkingDir: '/opt/eitri',
        Entrypoint: entrypoint,
        ...commandConfig('container'),
        StopTimeout: 2,
        OpenStdin: false,
        Tty: false,
        Env: [...base.Config.Env, ...env].reverse(),
      },
      HostConfig: {
        NetworkMode: 'none',
        ReadonlyRootfs: true,
        Privileged: false,
        CapDrop: ['ALL'],
        CapAdd: null,
        Memory: 4294967296,
        MemorySwap: 4294967296,
        NanoCpus: 2e9,
        PidsLimit: 256,
        IpcMode: 'private',
        ShmSize: 268435456,
        PublishAllPorts: false,
        AutoRemove: false,
        Runtime: 'runc',
        CgroupnsMode: 'private',
        RestartPolicy: { Name: 'no', MaximumRetryCount: 0 },
        Tmpfs: { '/tmp': 'rw,exec,nosuid,size=256m,uid=1001,gid=1001' },
        Ulimits: [{ Name: 'core', Hard: 0, Soft: 0 }],
        SecurityOpt: ['no-new-privileges', 'seccomp=' + readFileSync(policyArg.slice(8), 'utf8')],
      },
    };
    state.container = container;
    if (state.mode === 'bad-env') container.Config.Env!.push('HOME=/forged');
    if (state.mode === 'bad-mount')
      container.Mounts!.push({ Source: '/host', Destination: '/snapshot' });
    return plain(cid + '\n');
  }
  if (args[0] === 'container' && args[1] === 'inspect') {
    if (!state.container) return fail();
    if (state.container.State.Status === 'created')
      state.appliedInspection = {
        config: state.container.Config,
        hostConfig: state.container.HostConfig,
        mounts: state.container.Mounts,
      };
    return output([state.container]);
  }
  if (args[0] === 'start') {
    const container = state.container!;
    state.started = true;
    container.State.Status = 'exited';
    if (state.mode === 'execution-hang') {
      container.State.Status = 'running';
      save();
      return hang;
    }
    const bindings = Object.fromEntries(
      container.Config.Env!.map((v) => [v.slice(0, v.indexOf('=')), v.slice(v.indexOf('=') + 1)]),
    );
    return plain(workerWire(state, bindings));
  }
  if ((args[0] === 'image' || args[0] === 'container') && args[1] === 'ls')
    return plain(
      args[0] === 'image' ? (state.image ? derived + '\n' : '') : state.container ? cid + '\n' : '',
    );
  if (args[0] === 'container' && args[1] === 'rm') {
    if (state.mode === 'cleanup-fail') return fail();
    state.removedRunning = state.container!.State.Status === 'running';
    state.container = null;
    return plain(cid + '\n');
  }
  if (args[0] === 'image' && args[1] === 'rm') {
    state.image = false;
    return plain('removed\n');
  }
  throw Error('Unrecorded transcript command ' + JSON.stringify(args));
}

// The engine behind the same bounds the CLI adapter enforces: expiry, abort and output limits.
function engine(statePath: string): DockerClient {
  return ({ args, deadline, signal, input, stdoutLimit, stderrLimit }) => {
    if (signal?.aborted) return Promise.resolve({ kind: 'lost', code: 'client-aborted' });
    if (deadline <= Date.now()) return Promise.resolve({ kind: 'lost', code: 'client-timeout' });
    let stdout: Buffer | typeof hang;
    let status = 0,
      stderr = Buffer.alloc(0);
    try {
      stdout = command(statePath, [...args], input);
    } catch (error) {
      stdout = Buffer.alloc(0);
      if (error instanceof Exit) status = error.status;
      else {
        status = 1;
        stderr = Buffer.from(String(error));
      }
    }
    if (stdout === hang)
      return new Promise((resolve) => {
        const timer = setTimeout(stop, deadline - Date.now(), 'client-timeout' as const);
        const abort = () => stop('client-aborted');
        signal?.addEventListener('abort', abort, { once: true });
        function stop(code: 'client-timeout' | 'client-aborted') {
          clearTimeout(timer);
          signal?.removeEventListener('abort', abort);
          resolve({ kind: 'lost', code });
        }
      });
    if (stdout.length > stdoutLimit || stderr.length > stderrLimit)
      return Promise.resolve({ kind: 'lost', code: 'client-overflow' });
    return Promise.resolve({ kind: 'exited', status, stdout, stderr });
  };
}

function register(interceptors: Interceptor[], interceptor: Interceptor, t?: TestContext) {
  interceptors.push(interceptor);
  const remove = () => {
    const index = interceptors.indexOf(interceptor);
    if (index >= 0) interceptors.splice(index, 1);
  };
  t?.after(remove);
  return remove;
}
// Interceptors for every transcript engine in this process, consulted before the engine's own.
const everywhere: Interceptor[] = [];
/** Intercepts commands to every transcript engine in this process (also ones created later). */
export function interceptEvery(interceptor: Interceptor, t?: TestContext) {
  return register(everywhere, interceptor, t);
}

/** The transcript engine as a trusted Docker client. The state file must already exist. */
export function dockerTranscript(statePath: string): DockerTranscript {
  const run = engine(statePath);
  const interceptors: Interceptor[] = [];
  let commands = 0;
  const client = (request: DockerRequest): Promise<DockerResult> => {
    commands++;
    const chain = [...everywhere, ...interceptors].reduceRight<
      (request: DockerRequest) => Promise<DockerResult>
    >((next, interceptor) => (request) => interceptor(request, next), run);
    return chain(request);
  };
  // defineProperty, not Object.assign: assign would copy the getter's value once.
  Object.defineProperty(client, 'commands', { get: () => commands });
  return Object.assign(client as typeof client & { readonly commands: number }, {
    statePath,
    intercept: (interceptor: Interceptor, t?: TestContext) =>
      register(interceptors, interceptor, t),
    state: () => JSON.parse(readFileSync(statePath, 'utf8')) as TranscriptState,
  });
}

/** A Docker client that must never be reached: it records each command and exits 97. */
export function forbiddenDocker() {
  const calls: (readonly string[])[] = [];
  const client = (request: DockerRequest): Promise<DockerResult> => {
    calls.push(request.args);
    return Promise.resolve({
      kind: 'exited',
      status: 97,
      stdout: Buffer.alloc(0),
      stderr: Buffer.alloc(0),
    });
  };
  return Object.assign(client, { calls });
}

// Default Docker clients for validators opened without one, innermost last. The wrappers below are
// installed once, when this module loads, and never removed, so tests that save and restore
// `acquireJournal` themselves (in any order relative to `useDocker`) cannot unwind them.
const defaults: DockerClient[] = [];
// Every journal acquisition resolves its Docker client here (`docker ?? dockerCli()`), so this one
// internal static is the seam: no public entry point exposes a default client.
const acquire = FrozenBrowserValidator.acquireJournal;
const withDefault = <T extends { docker?: DockerClient }>(options: T): T =>
  defaults.length && options.docker === undefined
    ? { ...options, docker: defaults.at(-1) }
    : options;
FrozenBrowserValidator.acquireJournal = ((options: Parameters<typeof acquire>[0]) =>
  Reflect.apply(acquire, FrozenBrowserValidator, [withDefault(options)])) as typeof acquire;

/**
 * Gives every validator journal acquired in this process without a `docker` option (for instance
 * by Controller's Validation module, which never passes one) the given trusted client.
 * Returns a restore function.
 */
export function injectDocker(docker: DockerClient): () => void {
  defaults.push(docker);
  return () => {
    const index = defaults.lastIndexOf(docker);
    if (index >= 0) defaults.splice(index, 1);
  };
}
export function useDocker(t: TestContext, docker: DockerClient) {
  t.after(injectDocker(docker));
}

/**
 * Holds matching commands to any transcript engine (`cleanup` matches `container rm`) before they
 * reach it, until `release()`; the test's end releases them.
 */
export function gateCommand(t: TestContext, command = 'version') {
  let entered!: () => void, release!: () => void;
  const reached = new Promise<void>((resolve) => (entered = resolve));
  const released = new Promise<void>((resolve) => (release = resolve));
  interceptEvery(async (request, next) => {
    const [first, second] = request.args;
    if (command === 'cleanup' ? first === 'container' && second === 'rm' : first === command) {
      entered();
      await released;
    }
    return next(request);
  }, t);
  t.after(() => release());
  return { entered: reached, release: () => release() };
}
