import { ControlError } from '../domain.ts';
import type { Action } from '../domain.ts';

// What holding one admitted action means (ADR-0008). The holder keeps its own ordering;
// the lease only answers for the budget.
export type ActionLease = Readonly<{
  // The admitted, persisted action. It identifies the action; it grants nothing by itself.
  action: Action;
  // Aborts when the deadline or the case allowance runs out, or authority is revoked.
  signal: AbortSignal;
  // Re-samples the allowance and re-arms the wakeup; throws when the action may not go on.
  check(): void;
  // Settles with the promise, or rejects once the signal aborts.
  abortable<T>(promise: Promise<T>): Promise<T>;
  // Provider permission for one model request.
  permit(): void;
  // The case is still exactly where this action's own confirmed transition left it.
  confirmed(): boolean;
  // Retires and charges the action, settling its action source in the same transaction.
  finish(uncertain: boolean, failed?: boolean | 'sign-in-required'): void;
  // Disposes the lifetime, then emits the action receipt.
  release(): void;
}>;

export type Wakeup = (delayMs: number, callback: () => void) => () => void;

export type LifetimeAuthority = Readonly<{
  // Remaining allowance for the action; throws when its authority is gone.
  remaining(): number;
  confirmed(): boolean;
  wakeup: Wakeup;
}>;

export function actionLifetime(host: LifetimeAuthority) {
  const abort = new AbortController();
  let cancel: (() => void) | undefined;
  let disposed = false;
  let generation = 0;
  const clear = () => {
    generation++;
    cancel?.();
    cancel = undefined;
  };
  const remaining = () => {
    abort.signal.throwIfAborted();
    try {
      const value = host.remaining();
      if (value <= 0) throw new ControlError('action-timed-out');
      return value;
    } catch (error) {
      clear();
      abort.abort(error);
      throw error;
    }
  };
  const arm = (delay: number) => {
    clear();
    const expected = generation;
    cancel = host.wakeup(delay, () => {
      if (disposed || expected !== generation || abort.signal.aborted) return;
      try {
        if (host.confirmed()) {
          clear();
          return;
        }
        arm(remaining());
      } catch (error) {
        clear();
        abort.abort(error);
      }
    });
  };
  return {
    signal: abort.signal,
    check() {
      const allowance = remaining();
      arm(allowance);
      const fresh = remaining();
      if (fresh < allowance) arm(fresh);
      remaining();
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      clear();
    },
  };
}

export function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new Error('Action timed out'));
      return;
    }
    const abort = () => reject(new Error('Action timed out'));
    signal.addEventListener('abort', abort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}
