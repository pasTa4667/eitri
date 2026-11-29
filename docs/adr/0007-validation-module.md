---
status: accepted
---

# Gather check dispatch and validation evidence into one Validation module

The path from "a check is requested for an admitted tool action" to "admitted validation evidence or a stop reason" moves into `src/validation/`, reachable only through `src/validation/index.ts`. Today this path is spread across Controller and NativeCase:

- **Controller:** remediation workspace binding, action sources, worker journal access, `dispatchCheck`, and its helpers and types.
- **NativeCase:** the run_check conversion, check recording, and re-admission.
- **Separate modules:** `native-browser-check`, `native-checkpoint`, `testing-gate` and `worker-execution-scope`.

The move is behaviour-preserving. See [ARCHITECTURE.md](../../ARCHITECTURE.md); the refactor plan is in git history at `d924d98`.

## Interface

The design-stage shorthand `openValidation({ db, options, ports })` is implemented as `normalizeValidationOptions(options)` before storage is touched, followed by `new Validation(directory, db, options, ports)` and `await validation.open()`. This keeps option-error ordering and Controller's ownership of storage opening unchanged.

- **`db`** is the shared catalogue connection. The module never begins its own transaction, so admission stays atomic (ADR-0004).
- **`options`** passes through the existing `offlineWorkspace`, `offlineWorkerJournal`, `offlineWorkerAcceptance`, `offlineWorkerConsumption`, `check` and `fault` unchanged. Their validation moves into the module.
- **`ports`** are the narrow, Controller-owned capabilities:
  - `transaction`: Controller's runner.
  - `authorize(caseId, action, signal)`: today's `checkAllowance`. It returns the case, deadline and remaining allowance. Phase B replaces it with an action lease.
  - `stop(caseId, action, reason)`: the check-stop session transition.
  - `park(caseId, reason)`: the workspace-park session transition.
  - `closing()`, `getCase(id)`, `hasCases()` and `actionRecord(caseId, actionId)`: read-only access to Controller lifecycle and catalogue state; no separate catalogue connection.
  - `workerDrained()`: asks Controller to re-evaluate workflow settlement after a worker scope drains.

Controller uses:

- `planWorkspace(caseId)`, inside the admission transaction;
- `provision(caseId)`, `ready(caseId)` and `recover(caseId)`;
- `actionFinished(action, c, uncertain, failed)`, inside `finishAction`'s transaction;
- `caseChanged(c)`, which revokes stale worker scopes;
- `drainState()`, and the ordered shutdown steps `revokeWorkers()`, `drain()` and `close()`;
- the four worker-journal inspections, which Controller keeps as one-line delegates.

NativeCase calls a case-bound `runCheck(action, kind, signal)` adapter, which delegates to `Validation.runCheck(caseId, action, kind, signal)`. The result is one of:

- evidence already admitted and ready to persist: the stored check, its outputs, and a `guard()` that re-checks authority before each persistence step;
- a stopped execution;
- an unavailable reason.

NativeCase persists the evidence into its Pi Durable document, then calls `host.checkpoint`. Reading evidence back uses the pure functions `readmitStoredCheck` and `protectedTestingSuite`.

The workspace serial queue, worker scopes, candidate revision selection and conversion into stored checks belong to Validation. An unset `check` retains the existing dispatch branch that stops with `validation-not-configured`; no separate not-configured adapter was needed.

## Constraints

- No persisted-format change. These stay byte-identical: `workspace_bindings`, `action_sources`, the metadata keys `offline_workspace` and `offline_worker_journal`, the Pi Durable Evidence document, and the worker journal.
- Every authority recheck, fault point and ControlError code is kept at its current position. ADR-0006's retained boundaries apply unchanged.
- Out of scope: assessment evidence sufficiency in `Controller.assess`, session transitions beyond the two ports, and evidence persistence. Persistence stays in NativeCase.

## Considered alternatives

We compared four designs: minimal entry points, maximal flexibility, a one-call common case, and ports for every dependency. We rejected these elements:

- Grouping methods into sub-objects only to reduce the entry-point count, because it is cosmetic.
- Speculative inspection methods.
- Leaving the conversion into stored checks in NativeCase, because that would keep `check`, `validateCheckAction` and `captureConsumedCheckAuthority` in `RuntimeHost`.
- Ports for the workspace serial queue, the WorkspaceStore and the worker journal. Each would have only one adapter, and the queue is used only by validation code.
