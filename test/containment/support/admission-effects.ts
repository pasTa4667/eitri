import type { TestContext } from 'node:test';
import { AsyncLocalStorage } from 'node:async_hooks';
import { FrozenBrowserValidator } from '../../../src/containment/browser/validator.ts';
import { WorkspaceStore } from '../../../src/workspace.ts';
import { interceptEvery } from './docker-transcript.ts';

/**
 * Counts what a consumption does after admission. No public seam sits between a committed admission
 * and the first execution effect, or counts journal writes and cleanup, so this patches the internal
 * validator's `executeAdmitted`, `save` and `finalize` (test/containment support may use internals;
 * controller-level tests reach it only through this helper).
 */
export function traceAdmissionEffects(
  t: TestContext,
  beforeExecution?: () => Promise<void> | void,
) {
  const counts = { executions: 0, reads: 0, commands: 0, saves: 0, cleanups: 0 };
  const execution = new AsyncLocalStorage<boolean>();
  const prototype = FrozenBrowserValidator.prototype;
  interceptEvery((request, next) => {
    counts.commands++;
    return next(request);
  }, t);
  for (const [method, counter] of [
    ['executeAdmitted', 'executions'],
    ['save', 'saves'],
    ['finalize', 'cleanups'],
  ] as const) {
    const original = Reflect.get(prototype, method);
    Reflect.set(
      prototype,
      method,
      async function (this: FrozenBrowserValidator, ...args: unknown[]) {
        counts[counter]++;
        if (method === 'executeAdmitted') {
          await beforeExecution?.();
          return execution.run(true, () => Reflect.apply(original, this, args));
        }
        return Reflect.apply(original, this, args);
      },
    );
    t.after(() => Reflect.set(prototype, method, original));
  }
  const read = WorkspaceStore.prototype.readFrozen;
  t.mock.method(
    WorkspaceStore.prototype,
    'readFrozen',
    function (this: WorkspaceStore, ...args: Parameters<typeof read>) {
      if (execution.getStore()) counts.reads++;
      return Reflect.apply(read, this, args);
    },
  );
  return { counts };
}
