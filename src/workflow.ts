import type { DatabaseSync } from 'node:sqlite';
import { fail } from './domain.ts';
import type { Workflow } from './domain.ts';

// Persist versions/receipts, never activation: every controller boot starts off.
export class WorkflowGate {
  private db: DatabaseSync;
  constructor(db: DatabaseSync) {
    this.db = db;
    const previous = db.prepare("SELECT value FROM metadata WHERE key='workflow'").get();
    this.save({
      state: 'stopped',
      version: previous ? this.snapshot().version + 1 : 1,
      remoteStatusStale: true,
    });
  }
  snapshot(): Workflow {
    const row = this.db.prepare("SELECT value FROM metadata WHERE key='workflow'").get();
    const value: Workflow = JSON.parse(String(row?.value));
    if (
      !value ||
      !['stopped', 'running', 'stopping'].includes(value.state) ||
      !Number.isSafeInteger(value.version) ||
      value.version < 1 ||
      typeof value.remoteStatusStale !== 'boolean'
    )
      fail('invalid-workflow-state');
    return value;
  }
  get running() {
    return this.snapshot().state === 'running';
  }
  admit() {
    if (!this.running) fail('workflow-stopped');
  }
  command(type: 'start-workflow' | 'stop-workflow', expectedVersion?: number) {
    const current = this.snapshot();
    if (expectedVersion !== current.version) fail('stale-control-version');
    if (type === 'start-workflow') {
      if (current.state === 'stopping') fail('workflow-stopping');
      if (current.state === 'stopped')
        this.save({ ...current, state: 'running', version: current.version + 1 });
    } else if (current.state === 'running') {
      this.save({ state: 'stopping', version: current.version + 1, remoteStatusStale: true });
    }
    return this.snapshot().version;
  }
  settle(drained: boolean): boolean {
    const current = this.snapshot();
    if (!drained || current.state !== 'stopping') return false;
    this.save({ ...current, state: 'stopped', version: current.version + 1 });
    return true;
  }
  refreshed() {
    const current = this.snapshot();
    if (current.state === 'running') this.save({ ...current, remoteStatusStale: false });
  }
  private save(value: Workflow) {
    if (!Number.isSafeInteger(value.version)) fail('invalid-workflow-state');
    this.db
      .prepare(
        "INSERT INTO metadata VALUES ('workflow', ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
      )
      .run(JSON.stringify(value));
  }
}
