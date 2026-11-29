// Drives the Validation module through src/validation/index.ts only: a temp catalogue
// SQLite with the controller schema, the real WorkspaceStore Validation opens itself, and
// fake Controller ports that record what the module asked of them.
import type { TestContext } from 'node:test';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { Validation, normalizeValidationOptions } from '../../../src/validation/index.ts';
import type { OfflineActionWorkspace, ValidationOptions } from '../../../src/validation/index.ts';
import { ControlError, actionDeadlineAt, fail } from '../../../src/domain.ts';
import type {
  Action,
  AdmittedCheckRequest,
  Case,
  CheckCallbackResult,
} from '../../../src/domain.ts';
import { FrozenBrowserValidator } from '../../../src/frozen-browser.ts';
import {
  forbiddenWorkspace,
  journalRows,
  offline,
} from '../../controller-worker-association-fixture.ts';
import { transcript } from '../../frozen-browser-consumption-fixture.ts';

export type CheckAdapter = (
  request: AdmittedCheckRequest,
  source?: OfflineActionWorkspace,
) => Promise<CheckCallbackResult>;

type Setup = {
  check?: CheckAdapter;
  workspace?: boolean;
  // A worker journal with acceptance and consumption, driven by the scripted Docker transcript.
  worker?: boolean;
  fault?: (point: string, caseId: string) => void;
};

// The controller catalogue schema (Controller.open).
const schema = `PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON;
  CREATE TABLE IF NOT EXISTS metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  INSERT OR IGNORE INTO metadata VALUES ('schema', '1');
  CREATE TABLE IF NOT EXISTS cases (id TEXT PRIMARY KEY, issue_key TEXT NOT NULL, value TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS guards (issue_key TEXT PRIMARY KEY, owner TEXT NOT NULL REFERENCES cases(id));
  CREATE TABLE IF NOT EXISTS receipts (id TEXT PRIMARY KEY, digest TEXT NOT NULL, value TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS deliveries (id TEXT PRIMARY KEY, case_id TEXT NOT NULL REFERENCES cases(id), text TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS actions (id TEXT PRIMARY KEY, case_id TEXT NOT NULL UNIQUE REFERENCES cases(id), value TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS workspace_bindings (case_id TEXT PRIMARY KEY REFERENCES cases(id), value TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS action_sources (action_id TEXT PRIMARY KEY, case_id TEXT NOT NULL REFERENCES cases(id), value TEXT NOT NULL);
  CREATE INDEX IF NOT EXISTS action_sources_case ON action_sources(case_id);`;

export async function harness(t: TestContext, setup: Setup = {}) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'eitri-validation-')));
  const directory = join(root, 'controller');
  await mkdir(directory, { mode: 0o700 });
  const db = new DatabaseSync(join(directory, 'catalogue.sqlite'));
  db.exec(schema);
  let restorePath = () => {};
  let options: ValidationOptions = {
    ...(setup.check ? { check: setup.check } : {}),
    ...(setup.fault ? { fault: setup.fault } : {}),
    ...(setup.workspace || setup.worker ? { offlineWorkspace: offline() } : {}),
  };
  if (setup.worker) {
    const journalDirectory = join(root, 'journal');
    await mkdir(journalDirectory, { mode: 0o700 });
    await (
      await FrozenBrowserValidator.open({
        directory: journalDirectory,
        workspace: forbiddenWorkspace,
      })
    ).close();
    const { meta } = journalRows(journalDirectory);
    options = {
      ...options,
      offlineWorkerJournal: {
        directory: journalDirectory,
        ownerId: meta.owner,
        configurationDigest: meta.configurationDigest,
      },
      offlineWorkerAcceptance: true,
      offlineWorkerConsumption: true,
    };
    const bin = join(root, 'bin');
    await mkdir(bin);
    const state = join(root, 'transcript.json');
    const script = join(root, 'transcript.mjs');
    await writeFile(state, JSON.stringify({ mode: 'normal', calls: [] }));
    await writeFile(script, transcript);
    await writeFile(
      join(bin, 'docker'),
      `#!${process.execPath}\nprocess.argv.splice(2,0,${JSON.stringify(state)});await import(${JSON.stringify(new URL(`file://${script}`).href)});\n`,
      { mode: 0o700 },
    );
    const path = process.env.PATH;
    process.env.PATH = `${bin}:${path}`;
    restorePath = () => {
      process.env.PATH = path;
    };
  }
  options = normalizeValidationOptions(options);

  let closing = false;
  let revoked = false;
  const stops: string[] = [];
  const parks: string[] = [];
  let drains = 0;
  const transaction = <T>(work: () => T): T => {
    db.exec('BEGIN IMMEDIATE');
    try {
      const value = work();
      db.exec('COMMIT');
      return value;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  };
  const getCase = (id: string): Case => {
    const row = db.prepare('SELECT value FROM cases WHERE id=?').get(id);
    return row ? JSON.parse(String(row.value)) : fail('case-not-found');
  };
  // Controller.save: persist, then let Validation revoke worker scopes the case no longer authorises.
  const save = (c: Case) => {
    db.prepare(
      'INSERT INTO cases VALUES (?,?,?) ON CONFLICT(id) DO UPDATE SET value=excluded.value',
    ).run(c.id, c.issueKey, JSON.stringify(c));
    validation.caseChanged(c);
  };
  const liveAction = (id: string, action: Action): Case => {
    const row = db.prepare('SELECT value FROM actions WHERE id=? AND case_id=?').get(action.id, id);
    const c = getCase(id);
    if (
      revoked ||
      !row ||
      String(row.value) !== JSON.stringify(action) ||
      c.epoch !== action.epoch ||
      !['running', 'pause-requested'].includes(c.status)
    )
      fail('check-dispatch-denied');
    return c;
  };
  const validation: Validation = new Validation(directory, db, options, {
    transaction,
    closing: () => closing,
    getCase,
    hasCases: () => !!db.prepare('SELECT id FROM cases LIMIT 1').get(),
    actionRecord: (caseId, actionId) => {
      const row = db
        .prepare('SELECT value FROM actions WHERE id=? AND case_id=?')
        .get(actionId, caseId);
      return row ? String(row.value) : undefined;
    },
    park: (id, reason) => {
      parks.push(reason);
      save({ ...getCase(id), status: 'needs-attention', reason });
    },
    workerDrained: () => {
      drains++;
    },
    // A simplified checkAllowance: the live action must match its catalogue row.
    authorize: (id, action, signal) => {
      if (action.kind !== 'tool') fail('check-dispatch-denied');
      const c = liveAction(id, action);
      if (signal?.aborted) fail('check-cancelled');
      return { c, deadlineAt: actionDeadlineAt(action), remainingMs: 30_000 };
    },
    stop: (id, action, reason) => {
      stops.push(reason);
      transaction(() => {
        const c = getCase(id);
        if (c.epoch === action.epoch && ['running', 'pause-requested'].includes(c.status))
          save({ ...c, status: 'needs-attention', reason, epoch: c.epoch + 1 });
      });
      return { type: 'uncertain' };
    },
  });
  await validation.open();
  t.after(async () => {
    closing = true;
    try {
      validation.revokeWorkers();
      await validation.drain();
      await validation.close();
      db.close();
    } finally {
      restorePath();
      await rm(root, { recursive: true, force: true });
    }
  });

  return {
    validation,
    db,
    stops,
    parks,
    get drains() {
      return drains;
    },
    // Admits a running case at `phase`, with its remediation workspace provisioned.
    async open(phase: Case['phase'] = 'investigation'): Promise<Case> {
      const id = randomUUID();
      const c = {
        id,
        issueKey: randomUUID(),
        phase,
        status: 'running',
        epoch: 1,
        native: 'ready',
        remainingMs: 600_000,
        base: null,
        candidate: null,
      } as unknown as Case;
      transaction(() => {
        save(c);
        validation.planWorkspace(id);
      });
      await validation.provision(id);
      return getCase(id);
    },
    // Admits a tool action for the case, as the active-work budget does.
    action(c: Case): Action {
      const action: Action = {
        id: randomUUID(),
        caseId: c.id,
        epoch: c.epoch,
        kind: 'tool',
        startedAt: Date.now(),
        limitMs: 60_000,
        usedAtStart: 0,
      };
      db.prepare('INSERT INTO actions VALUES (?,?,?)').run(action.id, c.id, JSON.stringify(action));
      return action;
    },
    case: getCase,
    save,
    sources(): Record<string, unknown>[] {
      return db
        .prepare('SELECT value FROM action_sources ORDER BY rowid')
        .all()
        .map((row) => JSON.parse(String(row.value)));
    },
    revoke() {
      revoked = true;
    },
  };
}

export const isControlError = (code: string) => (error: unknown) =>
  error instanceof ControlError && error.code === code;
