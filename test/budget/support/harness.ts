// Drives the active-work budget through src/budget/index.ts only: a temp catalogue SQLite
// with the controller schema, a fake clock, scripted wakeups, and fake Controller ports
// that mirror the Controller transitions the budget asks for.
import type { TestContext } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { ActiveWorkBudget } from '../../../src/budget/index.ts';
import { fail, issueKey } from '../../../src/domain.ts';
import type { Action, Case } from '../../../src/domain.ts';

const schema = `PRAGMA foreign_keys=ON;
  CREATE TABLE cases (id TEXT PRIMARY KEY, issue_key TEXT NOT NULL, value TEXT NOT NULL);
  CREATE TABLE actions (id TEXT PRIMARY KEY, case_id TEXT NOT NULL UNIQUE REFERENCES cases(id), value TEXT NOT NULL);`;

const issue = {
  project: 'demo',
  environment: 'demo',
  repository: 'eitri-test-web-app',
  id: 'budget',
  title: 'Budget',
  priority: 'high',
  status: 'unresolved',
  regressed: false,
  escalating: false,
} as const;

export async function harness(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'eitri-budget-'));
  const db = new DatabaseSync(join(root, 'catalogue.sqlite'));
  db.exec(schema);
  const state = {
    now: 1000,
    // Every clock sample advances the clock by 1 ms.
    advancing: false,
    closing: false,
    starting: false,
    workflow: true,
    ready: true,
  };
  const retired: { actionId: string; uncertain: boolean; failed: unknown }[] = [];
  const faults: string[] = [];
  // Scripted wakeups: nothing fires unless the test delivers it.
  const wakes: { delay: number; callback: () => void; cancelled: boolean }[] = [];
  let changes = 0;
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
  const save = (c: Case) => {
    db.prepare(
      'INSERT INTO cases VALUES (?,?,?) ON CONFLICT(id) DO UPDATE SET value=excluded.value',
    ).run(c.id, c.issueKey, JSON.stringify(c));
  };
  const budget: ActiveWorkBudget = new ActiveWorkBudget(
    db,
    {
      clock: () => (state.advancing ? state.now++ : state.now),
      wakeup: (delay, callback) => {
        const wake = { delay, callback, cancelled: false };
        wakes.push(wake);
        return () => {
          wake.cancelled = true;
        };
      },
    },
    {
      transaction,
      getCase,
      save,
      // Controller.attention.
      attention: (c, reason) => {
        budget.charge(c);
        c.accountedAt = null;
        c.status = 'needs-attention';
        c.reason = reason;
        c.epoch++;
        c.version++;
      },
      ready: (c) => c.native === 'ready' && state.ready,
      closing: () => state.closing,
      starting: () => state.starting,
      admitWorkflow: () => {
        if (!state.workflow) fail('workflow-stopped');
      },
      retired: (action, _c, uncertain, failed) => {
        retired.push({ actionId: action.id, uncertain, failed });
      },
      changed: () => {
        changes++;
      },
      fault: (point) => {
        faults.push(point);
      },
    },
  );
  t.after(async () => {
    db.close();
    await rm(root, { recursive: true, force: true });
  });
  return {
    budget,
    db,
    state,
    retired,
    faults,
    wakes,
    get changes() {
      return changes;
    },
    get: getCase,
    save,
    // A running case whose accounting started at the current clock.
    running(fields: Partial<Case> = {}): Case {
      const c: Case = {
        id: randomUUID(),
        issueKey: issueKey(issue),
        issue,
        previousId: null,
        phase: 'triage',
        status: 'running',
        version: 3,
        epoch: 1,
        native: 'ready',
        remainingMs: 600_000,
        usedMs: 0,
        attempt: 1,
        repairs: 0,
        accountedAt: state.now,
        terminalAt: null,
        outcome: null,
        reason: '',
        base: null,
        candidate: null,
        failedCandidate: null,
        simulated: true,
        ...fields,
      };
      save(c);
      return c;
    },
    // Simulates tampering with (value), or restoring, the persisted row of an action.
    write(action: Action, value: unknown = action) {
      db.prepare(
        'INSERT INTO actions VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET value=excluded.value',
      ).run(action.id, action.caseId, JSON.stringify(value));
    },
    // A crash left this action recorded.
    orphan(c: Case, action: Partial<Action> & Pick<Action, 'kind'>): Action {
      const value: Action = {
        id: randomUUID(),
        caseId: c.id,
        epoch: c.epoch,
        startedAt: 1000,
        limitMs: action.kind === 'model' ? 120_000 : 60_000,
        usedAtStart: c.usedMs,
        ...action,
      };
      db.prepare('INSERT INTO actions VALUES (?,?,?)').run(value.id, c.id, JSON.stringify(value));
      return value;
    },
    recover(id: string): Case {
      return transaction(() => {
        const c = getCase(id);
        budget.recover(c);
        save(c);
        return c;
      });
    },
  };
}
