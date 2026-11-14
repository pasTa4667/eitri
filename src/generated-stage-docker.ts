import { spawn } from 'node:child_process';
import { digest, fail as controlFail } from './domain.ts';
import type { GeneratedStageJournal } from './generated-stage-journal.ts';

const fail: (code: string) => never = controlFail;
type Kind = 'image' | 'container';
type Client = (args: string[], deadline: number) => Promise<Buffer>;
const active = new WeakSet<GeneratedStageJournal>();
const outputLimit = 192 * 1024;

// Private transport: fixed OrbStack context, no shell or inherited credentials, bounded/reaped CLI.
function docker(args: string[], deadline: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const child = spawn('docker', ['--context', 'orbstack', ...args], {
      env: { PATH: process.env.PATH, HOME: process.env.HOME },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let error: string | undefined;
    let outBytes = 0,
      errBytes = 0;
    const chunks: Buffer[] = [];
    const stop = (code: string) => {
      error ??= code;
      child.kill('SIGKILL');
    };
    const remaining = deadline - Date.now();
    const timer =
      remaining > 0 ? setTimeout(() => stop('stage-docker-deadline'), remaining) : undefined;
    if (remaining <= 0) stop('stage-docker-deadline');
    child.stdout.on('data', (bytes: Buffer) => {
      outBytes += bytes.length;
      if (outBytes > outputLimit) stop('stage-docker-overflow');
      else chunks.push(bytes);
    });
    child.stderr.on('data', (bytes: Buffer) => {
      errBytes += bytes.length;
      if (errBytes > outputLimit) stop('stage-docker-overflow');
    });
    child.once('error', () => {
      error ??= 'stage-docker-operation';
    });
    child.once('close', (code, signal) => {
      clearTimeout(timer);
      if (error || code !== 0 || signal) reject(new Error(error ?? 'stage-docker-operation'));
      else resolve(Buffer.concat(chunks));
    });
  });
}
function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail('stage-docker-inspection');
  return value as Record<string, unknown>;
}
function id(kind: Kind, value: unknown): string {
  if (
    typeof value !== 'string' ||
    !(kind === 'image' ? /^sha256:[a-f0-9]{64}$/ : /^[a-f0-9]{64}$/).test(value)
  )
    fail('stage-docker-identity');
  return value;
}

/** Existing-only recovery/cleanup, NOT launch permission, containment verification or evidence.
 * Use the guarded private-file journal; the caller excludes all other orchestration of this action.
 * Pending acquisitions absent from Docker remain uncertain (a daemon build/create may finish later).
 * The optional client/clock are trusted offline-test seams, never candidate/model configuration.
 */
export async function reconcileGeneratedStageDocker(
  journal: GeneratedStageJournal,
  options?: { client?: Client; now?: () => number },
) {
  if (active.has(journal)) fail('stage-docker-busy');
  active.add(journal);
  try {
    const snapshot = journal.snapshot();
    if (!snapshot.recovering) fail('stage-recovery-required');
    const now = options?.now ?? Date.now;
    const started = now();
    if (!Number.isSafeInteger(started) || started < 0 || !Number.isSafeInteger(started + 10000))
      fail('stage-docker-clock');
    const deadline = started + 10000;
    const client = options?.client ?? docker;
    const checked = async (args: string[]) => {
      journal.snapshot(); // Recheck the private-file guard at every external-effect boundary.
      const checkTime = () => {
        const time = now();
        if (!Number.isSafeInteger(time) || time < started) fail('stage-docker-clock');
        if (time >= deadline) fail('stage-docker-deadline');
      };
      checkTime();
      const bytes = await client(args, deadline);
      journal.snapshot();
      checkTime();
      if (!Buffer.isBuffer(bytes) || bytes.length > outputLimit) fail('stage-docker-overflow');
      return bytes;
    };
    const stage = snapshot.stages.at(-1);
    const result = (removed: boolean) => ({
      kind: 'generated-stage-cleanup-only' as const,
      resources: removed ? ('removed' as const) : ('unresolved' as const),
      cache: 'retained' as const,
    });
    if (!stage) return result(true);
    const binding = snapshot.binding;
    const name = `eitri-generated-${binding.runId}-${stage.name}`;
    const labels = {
      'eitri.generated.owner': binding.ownerId,
      'eitri.generated.run': binding.runId,
      'eitri.generated.stage': stage.name,
      'eitri.generated.binding': digest(binding),
      'eitri.generated.configuration': binding.configurationDigest,
    };
    const list = async (kind: Kind, filters: string[]) => {
      const bytes = await checked([
        kind,
        'ls',
        '--all',
        '--no-trunc',
        '--quiet',
        ...filters.flatMap((filter) => ['--filter', filter]),
      ]);
      const text = bytes.toString('utf8').trim();
      return [...new Set(text ? text.split('\n').map((value) => id(kind, value)) : [])];
    };
    const find = async (kind: Kind) => {
      const resource = journal.snapshot().stages.at(-1)![kind];
      const byLabels = await list(
        kind,
        Object.entries(labels).map(([key, value]) => `label=${key}=${value}`),
      );
      const byName = await list(kind, [
        kind === 'image' ? `reference=${name}:v1` : `name=^/${name}$`,
      ]);
      // Query known IDs independently: changed/missing labels must not masquerade as absence.
      const byId =
        resource.id === null
          ? []
          : (await list(kind, kind === 'container' ? [`id=${resource.id}`] : [])).filter(
              (value) => value === resource.id,
            );
      const found = [...new Set([...byLabels, ...byName, ...byId])];
      if (
        found.length > 1 ||
        (resource.id !== null && found.some((value) => value !== resource.id))
      )
        fail('stage-docker-identity');
      return found;
    };
    const remove = async (kind: Kind): Promise<boolean> => {
      const resource = journal.snapshot().stages.at(-1)![kind];
      const ids = await find(kind);
      if (resource.state === 'none' || resource.state === 'removed') {
        if (ids.length) fail('stage-docker-unexpected-resource');
        return true;
      }
      if (!ids.length) {
        if (resource.state === 'intent') return false;
        journal.removed(stage.name, kind, resource.id!);
        return true;
      }
      const values: unknown = JSON.parse(
        (await checked([kind, 'inspect', ids[0]])).toString('utf8'),
      );
      if (!Array.isArray(values) || values.length !== 1) fail('stage-docker-inspection');
      const inspected = record(values[0]);
      if (id(kind, inspected.Id) !== ids[0]) fail('stage-docker-identity');
      const actualLabels = record(record(inspected.Config).Labels);
      if (Object.entries(labels).some(([key, value]) => actualLabels[key] !== value))
        fail('stage-docker-ownership');
      if (kind === 'image') {
        if (digest(inspected.RepoTags) !== digest([`${name}:v1`])) fail('stage-docker-ownership');
      } else if (inspected.Name !== `/${name}` || inspected.Image !== stage.image.id) {
        fail('stage-docker-ownership');
      }
      let exit: { exitCode: number; oomKilled: boolean } | undefined;
      if (kind === 'container') {
        const state = record(inspected.State);
        if (state.Status === 'exited') {
          if (
            state.Running !== false ||
            state.Paused !== false ||
            state.Restarting !== false ||
            state.Dead !== false ||
            state.Error !== '' ||
            typeof state.ExitCode !== 'number' ||
            !Number.isSafeInteger(state.ExitCode) ||
            state.ExitCode < 0 ||
            state.ExitCode > 255 ||
            typeof state.OOMKilled !== 'boolean'
          )
            fail('stage-docker-inspection');
          exit = { exitCode: state.ExitCode, oomKilled: state.OOMKilled };
          if (stage.exit && digest(exit) !== digest(stage.exit)) fail('stage-docker-exit-mismatch');
        } else if (stage.exit) fail('stage-docker-exit-mismatch');
      }
      if (resource.state === 'intent') journal.acquired(stage.name, kind, ids[0]);
      if (exit && !stage.exit) journal.exited(stage.name, exit);
      // Do not force-delete images or remove a mutable tag; shared/retagged images are refused.
      await checked(
        kind === 'image' ? ['image', 'rm', ids[0]] : ['container', 'rm', '--force', ids[0]],
      );
      if ((await find(kind)).length) fail('stage-docker-removal-unconfirmed');
      journal.removed(stage.name, kind, ids[0]);
      return true;
    };
    if (!(await remove('container'))) return result(false);
    if (!(await remove('image'))) return result(false);
    const final = journal.snapshot().stages.at(-1)!;
    // Force removal/absence alone cannot manufacture an exit or a successful stage.
    if (
      !final.drained &&
      final.exit &&
      final.container.state === 'removed' &&
      final.image.state === 'removed'
    )
      journal.drained(stage.name);
    return result(true);
  } finally {
    active.delete(journal);
  }
}
