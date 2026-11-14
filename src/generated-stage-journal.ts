import { DatabaseSync } from 'node:sqlite';
import { types } from 'node:util';
import { digest, fail as controlFail, uuid } from './domain.ts';
import { caseId, gitRevision, sha256 } from './workspace.ts';

export type GeneratedStageName = 'build' | 'observer';
type ResourceKind = 'image' | 'container';
export type GeneratedStageBinding = {
  ownerId: string;
  runId: string;
  caseId: string;
  actionId: string;
  epoch: number;
  revision: string;
  manifestDigest: string;
  configurationDigest: string;
  admittedAt: number;
  deadline: number;
};
type JournalOptions = { now?: () => number; guard?: () => void };
type Exit = { exitCode: number; oomKilled: boolean };
type Resource =
  | { state: 'none' | 'intent'; id: null }
  | { state: 'acquired' | 'removed'; id: string };
type Stage = {
  name: GeneratedStageName;
  image: Resource;
  container: Resource;
  exit: Exit | null;
  drained: boolean;
};
type Event =
  | { type: 'recover' }
  | { type: 'begin'; stage: GeneratedStageName }
  | { type: 'drained'; stage: GeneratedStageName }
  | { type: 'intent'; stage: GeneratedStageName; resource: ResourceKind }
  | { type: 'acquired' | 'removed'; stage: GeneratedStageName; resource: ResourceKind; id: string }
  | { type: 'exit'; stage: GeneratedStageName; exit: Exit };
type History = { version: 1; binding: GeneratedStageBinding; events: Event[] };
const schema =
  'CREATE TABLE generated_stage_journal (id INTEGER PRIMARY KEY CHECK(id=1), body TEXT NOT NULL CHECK(length(CAST(body AS BLOB))<=32768), digest TEXT NOT NULL) STRICT';

const fail: (code: string) => never = controlFail;
function exact(value: unknown, keys: string[]): Record<string, unknown> {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    digest(Object.keys(value).sort()) !== digest([...keys].sort())
  )
    fail('stage-corrupt');
  return value as Record<string, unknown>;
}
function integer(value: unknown, min: number, max = Number.MAX_SAFE_INTEGER): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max)
    fail('stage-corrupt');
  return value;
}
function identifier(value: unknown): string {
  if (!uuid(value) || value !== value.toLowerCase()) fail('stage-binding');
  return value;
}
function binding(value: unknown): GeneratedStageBinding {
  const b = exact(value, [
    'ownerId',
    'runId',
    'caseId',
    'actionId',
    'epoch',
    'revision',
    'manifestDigest',
    'configurationDigest',
    'admittedAt',
    'deadline',
  ]);
  const admittedAt = integer(b.admittedAt, 0);
  return {
    ownerId: identifier(b.ownerId),
    runId: identifier(b.runId),
    caseId: caseId(b.caseId),
    actionId: identifier(b.actionId),
    epoch: integer(b.epoch, 0),
    revision: gitRevision(b.revision),
    manifestDigest: sha256(b.manifestDigest),
    configurationDigest: sha256(b.configurationDigest),
    admittedAt,
    deadline: integer(
      b.deadline,
      admittedAt + 1,
      Math.min(Number.MAX_SAFE_INTEGER, admittedAt + 55000),
    ),
  };
}
function event(value: unknown): Event {
  const r = value as Record<string, unknown> | null;
  if (!r || typeof r !== 'object') return fail('stage-corrupt');
  if (r.type === 'recover') {
    exact(r, ['type']);
    return { type: 'recover' };
  }
  if (r.stage !== 'build' && r.stage !== 'observer') return fail('stage-corrupt');
  const stage = r.stage;
  if (r.type === 'begin' || r.type === 'drained') {
    exact(r, ['type', 'stage']);
    return { type: r.type, stage };
  }
  if (r.type === 'exit') {
    exact(r, ['type', 'stage', 'exit']);
    const e = exact(r.exit, ['exitCode', 'oomKilled']);
    if (typeof e.oomKilled !== 'boolean') return fail('stage-corrupt');
    return {
      type: 'exit',
      stage,
      exit: { exitCode: integer(e.exitCode, 0, 255), oomKilled: e.oomKilled },
    };
  }
  if (r.resource !== 'image' && r.resource !== 'container') return fail('stage-corrupt');
  const resource = r.resource;
  if (r.type === 'intent') {
    exact(r, ['type', 'stage', 'resource']);
    return { type: 'intent', stage, resource };
  }
  if (r.type !== 'acquired' && r.type !== 'removed') return fail('stage-corrupt');
  exact(r, ['type', 'stage', 'resource', 'id']);
  if (
    typeof r.id !== 'string' ||
    !(resource === 'image' ? /^sha256:[a-f0-9]{64}$/ : /^[a-f0-9]{64}$/).test(r.id)
  )
    return fail('stage-resource-id');
  return { type: r.type, stage, resource, id: r.id };
}
function replay(history: History) {
  const state = {
    kind: 'generated-stage-bookkeeping-only' as const,
    binding: structuredClone(history.binding),
    recovering: false,
    stages: [] as Stage[],
  };
  for (const e of history.events) {
    if (e.type === 'recover') {
      if (state.recovering) fail('stage-corrupt');
      state.recovering = true;
      continue;
    }
    if (state.recovering && (e.type === 'begin' || e.type === 'intent'))
      fail('stage-recovery-only');
    const last = state.stages.at(-1);
    if (e.type === 'begin') {
      if (
        (e.stage === 'build' && last) ||
        (e.stage === 'observer' &&
          (!last ||
            last.name !== 'build' ||
            !last.drained ||
            last.exit?.exitCode !== 0 ||
            last.exit.oomKilled))
      )
        fail('stage-order');
      state.stages.push({
        name: e.stage,
        image: { state: 'none', id: null },
        container: { state: 'none', id: null },
        exit: null,
        drained: false,
      });
      continue;
    }
    if (!last || last.name !== e.stage || last.drained) fail('stage-current');
    if (e.type === 'exit') {
      if (last.container.state !== 'acquired') fail('stage-container-required');
      if (last.exit) fail('stage-exit-recorded');
      last.exit = e.exit;
    } else if (e.type === 'drained') {
      if (!last.exit || last.image.state !== 'removed' || last.container.state !== 'removed')
        fail('stage-not-drained');
      last.drained = true;
    } else {
      const resource = last[e.resource];
      if (e.type === 'intent') {
        if (resource.state !== 'none') fail('stage-resource-transition');
        if (e.resource === 'container' && last.image.state !== 'acquired')
          fail('stage-image-required');
        last[e.resource] = { state: 'intent', id: null };
      } else if (e.type === 'acquired') {
        if (
          resource.state !== 'intent' ||
          state.stages.some((s) => s.image.id === e.id || s.container.id === e.id)
        )
          fail('stage-resource-transition');
        last[e.resource] = { state: 'acquired', id: e.id };
      } else {
        if (resource.state !== 'acquired' || resource.id !== e.id)
          fail('stage-resource-transition');
        if (e.resource === 'image' && !['none', 'removed'].includes(last.container.state))
          fail('stage-container-not-removed');
        last[e.resource] = { state: 'removed', id: e.id };
      }
    }
  }
  return state;
}

/** Host-only bookkeeping, NOT dispatch, inspected Docker facts, cleanup proof or evidence admission.
 * The caller owns a dedicated private SQLite handle and its filesystem/ownership guards.
 * A returned intent must commit before acquisition; only a trusted adapter may record facts.
 */
export class GeneratedStageJournal {
  private db: DatabaseSync;
  private expected: GeneratedStageBinding;
  private now: () => number;
  private guard: () => void;
  private constructor(db: DatabaseSync, expected: GeneratedStageBinding, options?: JournalOptions) {
    this.db = db;
    this.expected = binding(expected);
    this.now = options?.now ?? Date.now;
    this.guard = options?.guard ?? (() => {});
    this.guard();
  }
  static create(db: DatabaseSync, expected: GeneratedStageBinding, options?: JournalOptions) {
    const journal = new GeneratedStageJournal(db, expected, options);
    db.exec('PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL; BEGIN IMMEDIATE');
    try {
      db.exec(schema);
      const history: History = { version: 1, binding: journal.expected, events: [] };
      db.prepare('INSERT INTO generated_stage_journal VALUES (1,?,?)').run(
        JSON.stringify(history),
        digest(history),
      );
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
    return journal;
  }
  static reopen(db: DatabaseSync, expected: GeneratedStageBinding, options?: JournalOptions) {
    const journal = new GeneratedStageJournal(db, expected, options);
    db.exec('PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL');
    journal.append({ type: 'recover' });
    return journal;
  }
  private load(): History {
    this.guard();
    const definition = this.db
      .prepare("SELECT sql FROM sqlite_schema WHERE name='generated_stage_journal'")
      .get();
    if (definition?.sql !== schema) fail('stage-corrupt');
    const rows = this.db
      .prepare(
        'SELECT body, digest FROM generated_stage_journal WHERE length(CAST(body AS BLOB))<=32768',
      )
      .all();
    if (rows.length !== 1 || typeof rows[0].body !== 'string') fail('stage-corrupt');
    const raw = exact(JSON.parse(rows[0].body), ['version', 'binding', 'events']);
    if (raw.version !== 1 || !Array.isArray(raw.events) || raw.events.length > 19)
      fail('stage-corrupt');
    const history: History = {
      version: 1,
      binding: binding(raw.binding),
      events: raw.events.map(event),
    };
    if (digest(history) !== rows[0].digest) fail('stage-corrupt');
    if (digest(history.binding) !== digest(this.expected)) fail('stage-binding');
    replay(history);
    return history;
  }
  private append(value: Event, authority?: () => number) {
    this.guard();
    const next = event(value);
    if ((next.type === 'begin' || next.type === 'intent') && typeof authority !== 'function')
      fail('stage-authority-required');
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const history = this.load();
      if (next.type === 'recover' && replay(history).recovering) {
        this.db.exec('COMMIT');
        return;
      }
      history.events.push(next);
      if (history.events.length > 19) fail('stage-history-full');
      replay(history);
      if (authority) {
        const allowance: unknown = authority();
        if (types.isPromise(allowance))
          void Promise.prototype.then.call(allowance, undefined, () => {});
        if (typeof allowance !== 'number' || !Number.isSafeInteger(allowance) || allowance <= 0)
          fail('stage-allowance');
        const now = this.now();
        if (!Number.isSafeInteger(now) || now < history.binding.admittedAt) fail('stage-clock');
        if (now >= history.binding.deadline) fail('stage-deadline');
      }
      this.guard();
      this.db
        .prepare('UPDATE generated_stage_journal SET body=?, digest=? WHERE id=1')
        .run(JSON.stringify(history), digest(history));
      this.db.exec('COMMIT');
    } catch (error) {
      this.db.exec('ROLLBACK');
      throw error;
    }
  }
  snapshot() {
    return replay(this.load());
  }
  begin(stage: GeneratedStageName, authority: () => number) {
    this.append({ type: 'begin', stage }, authority);
  }
  intent(stage: GeneratedStageName, resource: ResourceKind, authority: () => number) {
    this.append({ type: 'intent', stage, resource }, authority);
    return {
      name: `eitri-generated-${this.expected.runId}-${stage}${resource === 'image' ? ':v1' : ''}`,
      labels: {
        'eitri.generated.owner': this.expected.ownerId,
        'eitri.generated.run': this.expected.runId,
        'eitri.generated.stage': stage,
        'eitri.generated.binding': digest(this.expected),
        'eitri.generated.configuration': this.expected.configurationDigest,
      },
    };
  }
  acquired(stage: GeneratedStageName, resource: ResourceKind, id: string) {
    this.append({ type: 'acquired', stage, resource, id });
  }
  exited(stage: GeneratedStageName, exit: Exit) {
    this.append({ type: 'exit', stage, exit });
  }
  removed(stage: GeneratedStageName, resource: ResourceKind, id: string) {
    this.append({ type: 'removed', stage, resource, id });
  }
  drained(stage: GeneratedStageName) {
    this.append({ type: 'drained', stage });
  }
}
