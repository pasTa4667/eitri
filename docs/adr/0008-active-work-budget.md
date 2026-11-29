---
status: accepted
---

# Hold actions through an action lease from one active-work budget module

Action admission, allowance, deadline, completion confirmation, retirement and receipt move out of Controller into `src/budget/`, reachable only through `src/budget/index.ts`. NativeCase and the Validation module hold an **action lease** instead of calling back into Controller through seven `RuntimeHost` members (`admit`, `permit`, `remaining`, `mayRecordCompletion`, `wakeup`, `finish`, `receipt`). `actionLifetime` and its wakeup arming move with them.

The move is behaviour-preserving. See [ARCHITECTURE.md](../../ARCHITECTURE.md); the refactor plan (Phase B) is in git history at `d924d98`.

## Interface

`new ActiveWorkBudget(db, { clock, wakeup }, ports)` operates on the shared catalogue connection and never begins its own transaction outside `ports.transaction` (ADR-0004). It owns the `actions` table, which is unchanged.

**The action lease** (NativeCase, and the Validation module through `runCheck`):

- `budget.lease(caseId, kind, maxMs): ActionLease` admits one action (today's `admitAction`, error codes unchanged).
- `lease.action`: the admitted, persisted action. It identifies the action to `host.assess`, `host.checkpoint` and evidence; it grants nothing by itself.
- `lease.signal`: aborts when the action's deadline or the case allowance runs out, or its authority is revoked.
- `lease.check()`: re-samples the allowance and re-arms the wakeup; throws `action-timed-out` or the revocation code (today's `lifetime.check`).
- `lease.permit()`: provider permission for a model request (today's `permitAction`).
- `lease.confirmed()`: true while the case is still exactly in the state that this action's own committed transition produced (today's `mayRecordCompletion`).
- `lease.finish(uncertain, failed?)`: retires the action and charges it, settling the Validation module's action source in the same transaction (today's `finishAction`).
- `lease.release()`: disposes the lifetime and emits the receipt (`changed`, fault `after-<kind>-action-receipt`).

NativeCase keeps its ordering decisions (model drain → `check` → `finish` → publish → `release`; tool result commit guarded by `confirmed() || check()`). The lease only replaces the host calls; no callback protocol is imposed.

**Controller side:**

- `charge(c, now?)`: the only allowance arithmetic. Controller's `attention`, `execute` and recovery call it.
- `authorize(caseId, action, signal?)`: today's `checkAllowance`. It is Validation's authority port.
- `transition(caseId, action, change)`: commits a case transition under the action's current authority (`authorize` → `change(c)` → save) and confirms the action's completion if the transition moved the case on. `checkpoint` and `assess` use it, so `confirmCompletion` is no longer called by anyone outside the module.
- `stop(caseId, action, reason)`: the check-stop transition (today's `stopCheck`); Validation's stop port.
- `recover(c)`: inside Controller's recovery transaction, charges an orphan action's unspent limit (`interrupted-tool-effect-uncertain` for a running tool action) and deletes it, or charges open accounting when no action was live.
- `busy()` (any live action, for workflow settle) and `record(caseId, actionId)` (Validation's `actionRecord` port).

**Case-store port** (Controller-owned, narrow so the catalogue refactor (D) can absorb it):

- `transaction`, `getCase(id)`, `save(c)` (Controller.save, so Validation still sees `caseChanged`);
- `attention(c, reason)`: Controller's needs-attention transition;
- `ready(c)`: native ready and Validation workspace ready;
- `closing()`, `starting()` and `admitWorkflow()` (WorkflowGate.admit);
- `retired(action, c, uncertain, failed)`: Validation's `actionFinished`, inside `finish`'s transaction;
- `changed()` and `fault(point, caseId)`.

## Decisions

1. **Completion confirmation across epochs.** The `completions` WeakMap moves into the budget unchanged, keyed by the admitted action object. Only `transition` and `stop` record a confirmation, and only `lease.confirmed()` reads it. `finish` clears it. Semantics are unchanged: a later Retry, Continue or any other version bump revokes the confirmation.
2. **Retiring settles the action source atomically.** `lease.finish` runs one transaction: authenticate, charge, attention on timeout or failure, save, `ports.retired` (Validation's source settlement), delete the action row. The same ordering as `finishAction`.
3. **Ports instead of a catalogue module.** The budget never reads or writes `cases` itself; it goes through `getCase`/`save`/`attention`. `ready` folds native and workspace readiness into one predicate so the budget does not learn about Validation.
4. **Validation receives the lease.** `Validation.runCheck(caseId, lease, kind)` replaces `(action, signal)`. Its internals keep authenticating by `(caseId, action)` through the authority port, because the persisted action row, not the lease object, is the authority; that row check also covers recovery, where no lease exists.
5. **Allowance policy stays in Controller.** The configured `allowanceMs` (new case, Retry reset) and the clock's monotonic validation are Controller concerns; the budget receives the validated `clock`.
6. **No persisted-format change.** The `actions` table, case JSON and all fault points and error codes (`dispatch-disabled`, `dispatch-denied`, `action-already-running`, `check-dispatch-denied`, `check-allowance-exhausted`, `check-cancelled`, `action-timed-out`, `invalid-action-state`) are unchanged.

## Considered alternatives

- **Ledger and meter as two modules** (maximal flexibility): a catalogue-only `ActionLedger` plus a timer-only `ActionMeter` that NativeCase composes. Rejected: NativeCase and Validation would still each perform the admit → meter → check → finish → receipt dance, and the meter's interface is as large as its implementation.
- **Scoped run** (`budget.run(kind, body)`, optimised for the common caller): collapses the tool wrapper to one call, but the model guard needs drain → check → finish → publish → receipt with failure classification in between. Expressing that needs before/after hooks, turning the interface into a callback protocol. Leverage is high for tools and thin for models.
- **Lease-only Validation authority** (`lease.authorize()`, `lease.stop()` inside dispatch): would remove two Validation ports, but recovery and evidence re-admission have no lease, and it would rewrite every dispatch/source call site inside a move task. Possible later.
