import type { DatabaseSync } from 'node:sqlite';
import { isDeepStrictEqual } from 'node:util';
import { digest, fail, text, uuid } from '../domain.ts';
import type { Action, Case } from '../domain.ts';
import { frozenBrowserRequest } from '../containment/browser/index.ts';
import { gitRevision, repositoryId, sha256, workspaceLimits } from '../workspace.ts';
import { hasFields, validateSourceAction } from './action-source.ts';
import type {
  ActionSource,
  OfflineWorkerJournalOptions,
  OfflineWorkspaceOptions,
  WorkerJournalBinding,
  WorkspaceBinding,
} from './types.ts';
import { validateRetainedWorkerExecutionFacts } from './worker-facts.ts';

type RecordOptions = Readonly<{
  offlineWorkspace?: OfflineWorkspaceOptions;
  offlineWorkerJournal?: OfflineWorkerJournalOptions;
}>;

// Validation rows in the shared catalogue: workspace_bindings, action_sources and the
// offline_worker_journal binding. Never begins a transaction; callers run it inside theirs.
export class ValidationRecords {
  sourceDigest?: string;
  private db: DatabaseSync;
  private options: RecordOptions;
  private getCase: (id: string) => Case;
  constructor(db: DatabaseSync, options: RecordOptions, getCase: (id: string) => Case) {
    this.db = db;
    this.options = options;
    this.getCase = getCase;
  }
  workerJournalBinding(): WorkerJournalBinding {
    const row = this.db
      .prepare("SELECT value FROM metadata WHERE key='offline_worker_journal'")
      .get();
    const configured = this.options.offlineWorkerJournal ?? fail('offline-worker-journal-required');
    const binding = row ? JSON.parse(String(row.value)) : fail('invalid-worker-journal-binding');
    if (
      !binding ||
      !hasFields(binding, ['version', 'directory', 'ownerId', 'configurationDigest']) ||
      !isDeepStrictEqual(binding, { version: 1, ...configured })
    )
      fail('invalid-worker-journal-binding');
    return binding;
  }
  saveBinding(binding: WorkspaceBinding) {
    this.db
      .prepare(
        'INSERT INTO workspace_bindings VALUES (?,?) ON CONFLICT(case_id) DO UPDATE SET value=excluded.value',
      )
      .run(binding.caseId, JSON.stringify(binding));
  }
  binding(id: string): WorkspaceBinding {
    const row = this.db.prepare('SELECT value FROM workspace_bindings WHERE case_id=?').get(id);
    const b: WorkspaceBinding = row
      ? JSON.parse(String(row.value))
      : fail('workspace-binding-missing');
    if (
      !b ||
      b.caseId !== id ||
      !uuid(b.caseId) ||
      b.repositoryId !== this.options.offlineWorkspace?.repositoryId ||
      b.sourceDigest !== this.sourceDigest ||
      !['planned', 'provisioning', 'ready', 'uncertain'].includes(b.state)
    )
      fail('invalid-workspace-binding');
    repositoryId(b.repositoryId);
    if (
      !hasFields(b, [
        'caseId',
        'repositoryId',
        'sourceDigest',
        'state',
        ...(b.state === 'ready' ? ['baseRevision'] : b.state === 'uncertain' ? ['reason'] : []),
      ])
    )
      fail('invalid-workspace-binding');
    if (b.state === 'ready') gitRevision(b.baseRevision);
    if (b.state === 'uncertain' && !text(b.reason, 512)) fail('invalid-workspace-binding');
    return b;
  }
  saveSource(source: ActionSource) {
    this.db
      .prepare(
        'INSERT INTO action_sources VALUES (?,?,?) ON CONFLICT(action_id) DO UPDATE SET value=excluded.value',
      )
      .run(source.action.id, source.action.caseId, JSON.stringify(source));
  }
  source(id: string, actionId: string): ActionSource {
    const row = this.db
      .prepare('SELECT case_id,value FROM action_sources WHERE action_id=?')
      .get(actionId);
    const s: ActionSource = row ? JSON.parse(String(row.value)) : fail('action-source-missing');
    if (
      !s ||
      row!.case_id !== id ||
      s.action?.caseId !== id ||
      s.action.id !== actionId ||
      !['baseline', 'checkpoint', 'unit', 'regression', 'build', 'browser'].includes(s.kind) ||
      !['selecting', 'selected', 'settled', 'interrupted'].includes(s.state)
    )
      fail('invalid-action-source');
    if (
      !hasFields(s, [
        'action',
        'kind',
        'state',
        ...(s.workerIntent === undefined ? [] : ['workerIntent']),
        ...(Object.hasOwn(s, 'workerExecutionFacts') ? ['workerExecutionFacts'] : []),
        ...(s.state === 'selecting'
          ? ['expected']
          : s.state === 'interrupted'
            ? ['reason', 'frozen']
            : ['frozen']),
      ])
    )
      fail('invalid-action-source');
    validateSourceAction(s.action, this.getCase(id));
    if (s.state === 'selecting') {
      const e = s.expected;
      if (
        !e ||
        !hasFields(e, ['revision', 'tree', 'manifestDigest', 'sequence']) ||
        !Number.isSafeInteger(e.sequence) ||
        e.sequence < 0 ||
        e.sequence > workspaceLimits.receipts
      )
        fail('invalid-action-source');
      gitRevision(e.revision);
      gitRevision(e.tree);
      sha256(e.manifestDigest);
    } else if (s.frozen !== null) {
      if (s.frozen?.caseId !== id || !hasFields(s.frozen, ['caseId', 'revision', 'manifestDigest']))
        fail('foreign-action-source');
      gitRevision(s.frozen.revision);
      sha256(s.frozen.manifestDigest);
    } else if (s.state !== 'interrupted') fail('invalid-action-source');
    if (s.state === 'interrupted' && !text(s.reason, 512)) fail('invalid-action-source');
    if (s.workerIntent !== undefined) {
      const intent = s.workerIntent;
      if (
        !this.options.offlineWorkerJournal ||
        !intent ||
        !hasFields(intent, ['request', 'requestDigest']) ||
        s.state === 'selecting' ||
        !s.frozen ||
        (s.kind !== 'baseline' && s.kind !== 'browser')
      )
        return fail('invalid-worker-intent');
      const request = frozenBrowserRequest(intent.request);
      if (
        digest(request) !== intent.requestDigest ||
        digest(request.frozen) !== digest(s.frozen) ||
        request.action.caseId !== s.action.caseId ||
        request.action.actionId !== s.action.id ||
        request.action.epoch !== s.action.epoch ||
        request.role !== (s.kind === 'baseline' ? 'baseline' : 'candidate') ||
        request.allowanceMs > s.action.limitMs
      )
        fail('invalid-worker-intent');
    }
    if (Object.hasOwn(s, 'workerExecutionFacts')) {
      if (!s.workerIntent) return fail('invalid-worker-execution-facts');
      validateRetainedWorkerExecutionFacts(s.workerExecutionFacts, s.workerIntent);
    }
    return s;
  }
  hasSource(actionId: string): boolean {
    return !!this.db
      .prepare('SELECT action_id FROM action_sources WHERE action_id=?')
      .get(actionId);
  }
  sourceIds(caseId: string): string[] {
    return this.db
      .prepare('SELECT action_id FROM action_sources WHERE case_id=?')
      .all(caseId)
      .map((row) => String(row.action_id));
  }
  replaceSource(actionId: string, source: ActionSource) {
    this.db
      .prepare('UPDATE action_sources SET value=? WHERE action_id=?')
      .run(JSON.stringify(source), actionId);
  }
  // Runs inside the caller's finishAction transaction.
  finishSource(action: Action, c: Case, uncertain: boolean, failed: boolean | 'sign-in-required') {
    if (this.options.offlineWorkspace && this.hasSource(action.id)) {
      const s = this.source(action.caseId, action.id);
      if (s.state === 'selecting' || s.state === 'selected') {
        if (
          !uncertain &&
          !failed &&
          c.epoch === action.epoch &&
          ['running', 'pause-requested'].includes(c.status) &&
          s.state === 'selected'
        )
          this.saveSource({ ...s, state: 'settled' });
        else
          this.saveSource({
            action: s.action,
            kind: s.kind,
            ...(s.workerIntent ? { workerIntent: s.workerIntent } : {}),
            ...(s.workerExecutionFacts ? { workerExecutionFacts: s.workerExecutionFacts } : {}),
            state: 'interrupted',
            reason: 'source-action-interrupted',
            frozen: s.state === 'selected' ? s.frozen : null,
          });
      }
    }
  }
}
