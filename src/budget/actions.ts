import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { isDeepStrictEqual } from 'node:util';
import { actionDeadlineAt, fail, uuid } from '../domain.ts';
import type { Action, Case, CheckExecution } from '../domain.ts';
import { abortable, actionLifetime } from './lease.ts';
import type { ActionLease, Wakeup } from './lease.ts';

// Controller-owned case store and lifecycle (ADR-0008). Every call runs on Controller
// state; the budget never begins a SQLite transaction except through transaction().
export type BudgetPorts = Readonly<{
  transaction<T>(work: () => T): T;
  getCase(id: string): Case;
  // Controller.save: persists the case and lets Validation revoke stale worker scopes.
  save(c: Case): void;
  // Controller's needs-attention transition; it charges through this budget.
  attention(c: Case, reason: string): void;
  // The case's native store and Validation workspace are ready.
  ready(c: Case): boolean;
  closing(): boolean;
  starting(): boolean;
  // WorkflowGate.admit: throws while the workflow is stopped.
  admitWorkflow(): void;
  // Validation.actionFinished: settles the action's source inside finish's transaction.
  retired(action: Action, c: Case, uncertain: boolean, failed: boolean | 'sign-in-required'): void;
  changed(): void;
  fault(point: string, caseId: string): void;
}>;

export type BudgetOptions = Readonly<{
  // The controller clock: validated, monotonic, safe-integer milliseconds.
  clock(): number;
  // Arms a one-shot deadline wakeup; returns its cancel function.
  wakeup: Wakeup;
}>;

export type ActionAllowance = Readonly<{ c: Case; deadlineAt: number; remainingMs: number }>;

// The active-work budget (ADR-0008): owns the `actions` table, action admission,
// allowance, deadline, completion confirmation, retirement and orphan recovery.
export class ActiveWorkBudget {
  private db: DatabaseSync;
  private clock: () => number;
  private wakeup: Wakeup;
  private ports: BudgetPorts;
  private completions = new WeakMap<
    Action,
    Pick<Case, 'epoch' | 'attempt' | 'status' | 'version'>
  >();
  constructor(db: DatabaseSync, options: BudgetOptions, ports: BudgetPorts) {
    this.db = db;
    this.clock = () => options.clock();
    this.wakeup = (delay, callback) => options.wakeup(delay, callback);
    this.ports = ports;
  }
  // The only allowance arithmetic: charge time since accounting started.
  charge(c: Case, now = this.clock()) {
    if (c.accountedAt !== null) {
      const elapsed = Math.max(0, now - c.accountedAt);
      const cost = Math.min(c.remainingMs, elapsed);
      c.remainingMs -= cost;
      c.usedMs += cost;
      c.accountedAt = now;
    }
  }
  // Any live action, in any case.
  busy(): boolean {
    return !!this.db.prepare('SELECT id FROM actions LIMIT 1').get();
  }
  // Raw catalogue value of the case's live action, if any.
  record(caseId: string, actionId: string): string | undefined {
    const row = this.db
      .prepare('SELECT value FROM actions WHERE id=? AND case_id=?')
      .get(actionId, caseId);
    return row ? String(row.value) : undefined;
  }
  // Admits one action for the case and returns the lease that holds it.
  lease(id: string, kind: 'model' | 'tool', maxMs: number): ActionLease {
    const action = this.admit(id, kind, maxMs);
    const lifetime = actionLifetime({
      remaining: () => this.allowance(id, action).remainingMs,
      confirmed: () => this.confirmed(action),
      wakeup: this.wakeup,
    });
    return {
      action,
      signal: lifetime.signal,
      check: () => lifetime.check(),
      abortable: (promise) => abortable(promise, lifetime.signal),
      permit: () => this.permit(id, action),
      confirmed: () => this.confirmed(action),
      finish: (uncertain, failed) => this.finish(action, uncertain, failed),
      release: () => {
        lifetime.dispose();
        this.receipt(action);
      },
    };
  }
  private admit(id: string, kind: 'model' | 'tool', maxMs: number): Action {
    if (this.ports.closing() || this.ports.starting()) fail('dispatch-disabled');
    this.ports.admitWorkflow();
    return this.ports.transaction(() => {
      const c = this.ports.getCase(id);
      const now = this.clock();
      this.charge(c, now);
      if (c.status !== 'running' || !this.ports.ready(c) || c.remainingMs <= 0)
        fail('dispatch-denied');
      if (this.db.prepare('SELECT id FROM actions WHERE case_id=?').get(id))
        fail('action-already-running');
      const action: Action = {
        id: randomUUID(),
        caseId: id,
        epoch: c.epoch,
        kind,
        startedAt: now,
        limitMs: Math.min(maxMs, c.remainingMs),
        usedAtStart: c.usedMs,
      };
      if (
        !Number.isSafeInteger(maxMs) ||
        maxMs < 1 ||
        maxMs > (kind === 'model' ? 120_000 : 60_000)
      )
        fail('invalid-action-state');
      actionDeadlineAt(action);
      this.ports.save(c);
      this.db
        .prepare('INSERT INTO actions VALUES (?,?,?)')
        .run(action.id, id, JSON.stringify(action));
      return action;
    });
  }
  private authenticated(id: string, action: Action): Case | undefined {
    const c = this.ports.getCase(id);
    const row = this.db
      .prepare('SELECT value FROM actions WHERE id=? AND case_id=?')
      .get(action.id, id);
    if (action.caseId !== id || !row || !isDeepStrictEqual(action, JSON.parse(String(row.value))))
      return undefined;
    return c;
  }
  private allowance(id: string, action: Action): ActionAllowance {
    if (this.ports.closing() || this.ports.starting()) fail('check-dispatch-denied');
    const c = this.authenticated(id, action);
    if (
      !c ||
      c.epoch !== action.epoch ||
      !['running', 'pause-requested'].includes(c.status) ||
      !this.ports.ready(c)
    )
      return fail('check-dispatch-denied');
    const deadlineAt = actionDeadlineAt(action);
    const now = this.clock();
    this.charge(c, now);
    this.ports.save(c);
    return { c, deadlineAt, remainingMs: Math.max(0, Math.min(c.remainingMs, deadlineAt - now)) };
  }
  private permit(id: string, action: Action) {
    const { c, remainingMs } = this.allowance(id, action);
    if (c.status !== 'running' || remainingMs <= 0) fail('dispatch-denied');
  }
  // A live tool action's remaining check allowance (Validation's authority port).
  authorize(id: string, action: Action, signal?: AbortSignal): ActionAllowance {
    if (action.kind !== 'tool') fail('check-dispatch-denied');
    const allowance = this.allowance(id, action);
    if (allowance.remainingMs <= 0) fail('check-allowance-exhausted');
    if (signal?.aborted) fail('check-cancelled');
    return allowance;
  }
  // Commits a case transition under the action's current authority, then confirms the
  // action's completion if the transition moved the case to another epoch.
  transition(id: string, action: Action, change: (c: Case) => void): Case {
    const committed = this.ports.transaction(() => {
      const { c } = this.authorize(id, action);
      change(c);
      this.ports.save(c);
      return c;
    });
    this.confirm(action, committed);
    return committed;
  }
  private confirm(action: Action, c: Case) {
    if (c.epoch !== action.epoch)
      this.completions.set(action, {
        epoch: c.epoch,
        attempt: c.attempt,
        status: c.status,
        version: c.version,
      });
  }
  // The case is still exactly where this action's own confirmed transition left it.
  private confirmed(action: Action): boolean {
    const completion = this.completions.get(action);
    if (!completion || this.ports.closing()) return false;
    const c = this.authenticated(action.caseId, action);
    return (
      !!c &&
      c.epoch === completion.epoch &&
      c.attempt === completion.attempt &&
      c.status === completion.status &&
      c.version === completion.version
    );
  }
  // The check-stop transition (Validation's stop port); always an uncertain execution.
  stop(id: string, action: Action, reason: string): CheckExecution {
    if (this.ports.closing()) return { type: 'uncertain' };
    const stopped = this.ports.transaction(() => {
      const c = this.authenticated(id, action);
      if (!c || c.epoch !== action.epoch || !['running', 'pause-requested'].includes(c.status))
        return;
      if (c.status === 'pause-requested') {
        this.charge(c);
        c.reason = reason;
        c.version++;
      } else this.ports.attention(c, reason);
      this.ports.save(c);
      return c;
    });
    if (stopped) {
      this.confirm(action, stopped);
      this.ports.changed();
      this.ports.fault('after-check-stop', id);
    }
    return { type: 'uncertain' };
  }
  private finish(action: Action, uncertain: boolean, failed: boolean | 'sign-in-required' = false) {
    const expired = this.ports.transaction(() => {
      const c = this.authenticated(action.caseId, action);
      if (!c) return;
      const current = c.epoch === action.epoch;
      let expired = false;
      if (current) {
        const now = this.clock();
        this.charge(c, now);
        expired = c.remainingMs <= 0 || now >= actionDeadlineAt(action);
      }
      if ((uncertain || expired) && c.status === 'running' && current)
        this.ports.attention(c, `${action.kind}-action-timed-out`);
      else if (failed && c.status === 'running' && c.epoch === action.epoch)
        this.ports.attention(
          c,
          failed === 'sign-in-required' ? failed : `${action.kind}-action-failed`,
        );
      if (current) this.ports.save(c);
      this.ports.retired(action, c, uncertain, failed);
      this.db.prepare('DELETE FROM actions WHERE id=?').run(action.id);
      return expired;
    });
    this.completions.delete(action);
    if (expired && !uncertain && !failed) fail('action-timed-out');
  }
  private receipt(action: Action) {
    this.ports.changed();
    this.ports.fault(`after-${action.kind}-action-receipt`, action.caseId);
  }
  // Inside Controller's recovery transaction: an action still recorded was interrupted by a
  // controller stop. Charge its unspent limit in full and delete it; without one, charge
  // the open accounting of a running session.
  recover(c: Case) {
    const row = this.db.prepare('SELECT value FROM actions WHERE case_id=?').get(c.id);
    if (row) {
      const action: Action = JSON.parse(String(row.value));
      if (
        !action ||
        !uuid(action.id) ||
        action.caseId !== c.id ||
        !['model', 'tool'].includes(action.kind) ||
        ![action.limitMs, action.startedAt, action.epoch, action.usedAtStart].every(
          (n) => Number.isSafeInteger(n) && n >= 0,
        ) ||
        action.limitMs < 1 ||
        action.limitMs > (action.kind === 'model' ? 120_000 : 60_000) ||
        action.epoch > c.epoch ||
        action.usedAtStart > c.usedMs
      )
        fail('invalid-action-state');
      actionDeadlineAt(action);
      const cost = Math.min(
        c.remainingMs,
        Math.max(0, action.limitMs - (c.usedMs - action.usedAtStart)),
      );
      c.remainingMs -= cost;
      c.usedMs += cost;
      c.accountedAt = null;
      if (action.kind === 'tool' && c.status === 'running')
        this.ports.attention(c, 'interrupted-tool-effect-uncertain');
      this.db.prepare('DELETE FROM actions WHERE case_id=?').run(c.id);
    } else if (c.status === 'running' || c.status === 'pause-requested') this.charge(c);
  }
}
