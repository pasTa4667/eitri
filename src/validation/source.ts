import { randomUUID } from 'node:crypto';
import { ControlError, fail } from '../domain.ts';
import type { Action, Case, Check } from '../domain.ts';
import { caseId, requestId, workspaceLimits } from '../workspace.ts';
import type {
  BaselineFile,
  BrokerEdit,
  GitRevision,
  SavedReceipt,
  WorkspaceStore,
} from '../workspace.ts';
import { hasFields, sameAction } from './action-source.ts';
import type { ValidationRecords } from './records.ts';
import type { OfflineActionWorkspace } from './types.ts';

export type ActionSourcesPorts = Readonly<{
  closing(): boolean;
  serial<T>(work: () => Promise<T>): Promise<T>;
  workspaces(): WorkspaceStore;
  // Session transition after the workspace binding becomes uncertain.
  park(id: string, error: unknown): void;
  // Today's Controller.checkAllowance (ADR-0007 authority port).
  authorize(id: string, action: Action, signal?: AbortSignal): Readonly<{ c: Case }>;
  fault(point: string, id: string): void;
}>;

// Candidate revision selection: the per-action frozen source a check runs against, and the
// broker reads and edits made through it. Every step rechecks authority on the workspace queue.
export class ActionSources {
  private records: ValidationRecords;
  private ports: ActionSourcesPorts;
  constructor(records: ValidationRecords, ports: ActionSourcesPorts) {
    this.records = records;
    this.ports = ports;
  }
  authority(id: string, action: Action, signal: AbortSignal, live: () => boolean) {
    if (!live()) fail('action-source-revoked');
    const { c } = this.ports.authorize(id, action, signal);
    if (c.status !== 'running') fail('check-dispatch-denied');
    return c;
  }
  async select(
    id: string,
    action: Action,
    kind: Check['kind'],
    signal: AbortSignal,
    live: () => boolean,
  ): Promise<OfflineActionWorkspace> {
    return this.ports.serial(async () => {
      this.authority(id, action, signal, live);
      if (this.records.hasSource(action.id)) fail('action-source-already-selected');
      const workspace = await this.ports
        .workspaces()
        .inspect(caseId(id))
        .catch((error) => {
          this.ports.park(id, error);
          throw error;
        });
      this.authority(id, action, signal, live);
      const binding = this.records.binding(id);
      if (
        binding.state !== 'ready' ||
        workspace.state !== 'ready' ||
        workspace.repositoryId !== binding.repositoryId ||
        workspace.baseRevision !== binding.baseRevision
      ) {
        this.ports.park(id, new ControlError('workspace-binding-not-ready'));
        return fail('workspace-binding-not-ready');
      }
      this.records.saveSource({
        action: { ...action },
        kind,
        state: 'selecting',
        expected: workspace.checkpoint,
      });
      this.ports.fault('after-source-selection-intent', id);
      const frozen = await this.ports
        .workspaces()
        .freeze(caseId(id), workspace.checkpoint.revision)
        .catch((error) => {
          this.ports.park(id, error);
          throw error;
        });
      this.ports.fault('after-source-freeze', id);
      this.authority(id, action, signal, live);
      this.records.saveSource({
        action: { ...action },
        kind,
        state: 'selected',
        frozen,
      });
      this.ports.fault('after-source-selection-receipt', id);
      return Object.freeze({
        selection: Object.freeze({ ...frozen }),
        readSelected: () => this.readSelected(id, action, kind, signal, live),
        edit: (expected: GitRevision, input: Omit<BrokerEdit, 'requestId'>) =>
          this.edit(id, action, kind, expected, input, signal, live),
      });
    });
  }
  selected(id: string, action: Action, kind: Check['kind']) {
    const source = this.records.source(id, action.id);
    if (source.state !== 'selected' || source.kind !== kind || !sameAction(source.action, action))
      return fail('action-source-not-selected');
    return source.frozen;
  }
  private async readSelected(
    id: string,
    action: Action,
    kind: Check['kind'],
    signal: AbortSignal,
    live: () => boolean,
  ): Promise<readonly BaselineFile[]> {
    return this.ports.serial(async () => {
      this.authority(id, action, signal, live);
      let files: readonly BaselineFile[];
      try {
        files = await this.ports.workspaces().readFrozen(this.selected(id, action, kind), signal);
      } catch (error) {
        if (!signal.aborted && !this.ports.closing()) this.ports.park(id, error);
        throw error;
      }
      this.authority(id, action, signal, live);
      return files;
    });
  }
  private async edit(
    id: string,
    action: Action,
    kind: Check['kind'],
    expected: GitRevision,
    input: Omit<BrokerEdit, 'requestId'>,
    signal: AbortSignal,
    live: () => boolean,
  ): Promise<SavedReceipt> {
    if (
      !input ||
      !hasFields(input, ['virtualPath', 'expectedHash', 'bytes']) ||
      !(input.bytes instanceof Uint8Array) ||
      input.bytes.byteLength > workspaceLimits.fileBytes
    )
      return fail('workspace-file-size-limit');
    const copied: BrokerEdit = {
      virtualPath: input.virtualPath,
      expectedHash: input.expectedHash,
      bytes: Buffer.from(input.bytes),
      requestId: requestId(randomUUID()),
    };
    return this.ports.serial(async () => {
      if (this.authority(id, action, signal, live).phase !== 'implementation')
        fail('workspace-edit-phase-denied');
      this.selected(id, action, kind);
      let receipt: SavedReceipt;
      try {
        receipt = await this.ports.workspaces().edit(caseId(id), expected, copied);
      } catch (error) {
        const workspace = await this.ports
          .workspaces()
          .inspect(caseId(id))
          .catch(() => null);
        if (!workspace || workspace.state !== 'ready') this.ports.park(id, error);
        throw error;
      }
      this.ports.fault('after-source-edit-effect', id);
      this.authority(id, action, signal, live);
      return receipt;
    });
  }
}
