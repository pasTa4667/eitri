# Task list: Deepen the controller (A → B → C)

Plan and decisions: [plan.md](plan.md). Line numbers refer to `main` @ 23f6c86 and will drift as tasks land.

**Definition of done (every task)**
- `npm run verify` is green. The one known load-flake (`pi-native-repair-diagnostics`) is acceptable only if the file passes when rerun alone.
- Node test count equals the previous task's count, or the difference is fully explained by rows in the `docs/testing.md` removal table.
- No persisted-format change: SQL rows, the Evidence document and the worker journal stay byte-compatible.
- No new `src → prototypes/ | scripts/` import (enforced by the architecture test).
- One commit with a `refactor:` / `test:` / `docs:` prefix.

---

## Phase 0: Safety net

### T0: Baseline, module test layout, architecture test

**Description:** Create the phase branch. Make `npm test` pick up tests in module subfolders without pulling in `test/integration/`. Add an architecture test that turns the planned seams into enforced rules before any code moves.

**Acceptance criteria:**
- [ ] `npm test` runs `test/*.test.{ts,mjs}` plus `test/{validation,budget,containment}/**/*.test.ts`, and still excludes `test/integration/`. Node's own glob already tolerates patterns that match nothing (checked on 26.5.0), so no placeholder tests are needed.
- [ ] `test/architecture.test.ts` asserts two things. First, for each folder in `src/validation`, `src/budget` and `src/containment/browser`, no file outside it imports anything other than its `index.ts` (rule inactive while the folder is absent). Second, the set of `src → ../prototypes|../scripts` imports equals today's allowlist: `frozen-browser.ts` ×3 plus the seccomp paths, `fixture-profile-name.ts` and `generated-candidate-policy.ts`.
- [ ] The baseline is recorded in `docs/work-log.md`: test count, duration, the known flake, and line counts for `controller.ts`, `native.ts` and `frozen-browser.ts`.

**Verification:**
- [ ] `node --test test/architecture.test.ts` passes. It fails when a temporary `import '../prototypes/x.mjs'` is added to a src file (check manually, then revert).
- [ ] `npm run verify` is green with 2,550 tests plus the new ones.

**Dependencies:** None
**Files:** `package.json`, `test/architecture.test.ts`, `docs/work-log.md`
**Scope:** S

---

## Phase A: Validation module (branch `refactor/validation-module`)

### A1: Design the Validation interface

**Description:** Before moving code, decide the module's interface. Use the design-it-twice pattern (`codebase-design` skill, DESIGN-IT-TWICE.md): produce 2–3 radically different interfaces, compare them on depth, locality and seam placement, and get your pick. The design must cover:
- What Controller gives the module: the catalogue `DatabaseSync` and `transaction` runner, an authority port (today's `checkAllowance`), park/stop ports (today's `parkWorkspace` and `stopCheck` case transitions), the `fault` hook, and a `caseChanged` hook (today `Controller.save` revokes stale worker scopes).
- What NativeCase calls: run a check for an action and receive either admitted evidence to persist (stored check, outputs, guard) or a stop/unavailable result. Plus re-admission of stored checks for `metadata()` and `testingSuite()`.
- Plan.md "Decisions taken" 1–4 are fixed inputs.

**Acceptance criteria:**
- [ ] You approve the chosen interface, recorded in `docs/adr/0007-validation-module.md`: module scope, the ports, and the "no persisted-format change" constraint.
- [ ] `CONTEXT.md` gains any domain term the interface relies on that is missing today. Likely candidates: **Action** (a bounded model/tool execution charged to the active-work budget) and **Check** (a trusted validation recipe run against a candidate revision).

**Verification:**
- [ ] ADR reviewed by you. No code changes in this task.

**Dependencies:** T0
**Files:** `docs/adr/0007-validation-module.md`, `CONTEXT.md`
**Scope:** XS

### A2: Move evidence admission, the worker scope and pure helpers into `src/validation/`

**Description:** This is a mechanical move with no logic changes.
- `git mv` four files into `src/validation/`: `native-browser-check.ts`, `native-checkpoint.ts`, `testing-gate.ts` and `worker-execution-scope.ts`.
- Move the validation types from `controller.ts` (79–218) into internal files under `src/validation/`.
- Move the pure helpers from `controller.ts` (2575–2855) the same way: `consumedAdmissionObservation`, `consumedExpectation`, `sourceAuthorityValue`, `captureWorkerExecutionAnchor`, `validateLive/RetainedWorkerExecutionFacts`, `workerIdentifier`, `offlineSourceDigest`, `hasFields`, `sameAction`, `validateSourceAction` and `parseCheckExecution`.
- Expose everything through `src/validation/index.ts`.
- `git mv` the matching tests into `test/validation/`.

**Acceptance criteria:**
- [ ] `controller.ts` shrinks by roughly 450 lines. Logic is byte-identical apart from import lines.
- [ ] `OfflineActionWorkspace`, `OfflineWorkspaceOptions` and `WorkerExecutionFactsObservation` are still importable from where the 11 test files and the prototypes expect them (re-export from `controller.ts` if needed).
- [ ] The architecture test's single-entry rule is active for `src/validation/`.

**Verification:**
- [ ] Focused: `node --test test/validation/*.test.ts test/check-dispatch.test.ts test/controller-workspace.test.ts`
- [ ] `npm run verify` is green with the test count unchanged.
- [ ] `npm run check` passes (`prototypes/pi-native-repair-policy.mjs` imports `native-checkpoint`).

**Dependencies:** A1
**Files:** `src/controller.ts`, `src/native.ts`, `src/validation/*` (4 moved, 2–3 new), `test/validation/*` (5 moved), `prototypes/pi-native-repair-policy.mjs`
**Scope:** M (many files, but only paths change)

### A3: Extract validation records

**Description:** Create an internal records module in `src/validation/` that owns all validation persistence on the shared catalogue:
- the `workspace_bindings` and `action_sources` tables;
- the metadata keys `offline_workspace` and `offline_worker_journal`;
- the functions `saveBinding`/`binding`, `saveSource`/`source`, `workerJournalBinding`, the facts write in `retainWorkerExecutionFacts`, the settle/interrupt rewrite inside `finishAction` (1958–1981), and the interrupt rewrite in `recoverSources`.

It is constructed with the `DatabaseSync` and a case lookup, and never begins its own transaction.

**Acceptance criteria:**
- [ ] `controller.ts` contains no SQL that mentions `workspace_bindings`, `action_sources`, `offline_workspace` or `offline_worker_journal`, except in the schema and in `openWorkspaces`/`openWorkerJournalBinding`, which move whole in A4/A5a.
- [ ] Rows written are byte-identical, as shown by the existing raw-SQL tests (`controller-workspace`, `controller-worker-*`, `check-dispatch`) passing unmodified.
- [ ] `finishAction` still settles the action source in the *same* transaction as the case update.

**Verification:**
- [ ] Focused: `node --test test/controller-workspace.test.ts test/check-dispatch.test.ts test/controller-worker-*.test.ts test/recovery.test.ts`
- [ ] `npm run verify` is green.

**Dependencies:** A2
**Files:** `src/controller.ts`, `src/validation/records.ts` (new), `src/validation/index.ts`
**Scope:** M

### A4: Extract the remediation workspace lifecycle and option validation

**Description:**
- Move `openWorkspaces`, `ensureWorkspace`, `parkWorkspace` (its case transition becomes the park port), `workspaceReady`, `workspaceSerial` and `recoverSources` into the Validation module, together with the `offline*` option validation from `Controller.open` (271–341).
- Controller calls the module at startup and from `provision`, `recover` and every gate that used `workspaceReady`: `admitAction`, `actionAllowance`, `continue`, `retry`, `tick` and `execute`.
- `admit()` records the planned binding through the module, inside the same transaction as case and guard (ADR-0004 atomic admission).

**Acceptance criteria:**
- [ ] `Controller` no longer references `WorkspaceStore`, `workspaceLimits` or the `offline*` option *contents*. It passes them through untouched.
- [ ] Workspace fault points (`after-workspace-provision-intent`/`-effect`, `workspace-*`) fire in the same order, as shown by the SIGKILL crash-worker suites passing unmodified.
- [ ] Option-validation error codes are unchanged: `invalid-offline-worker-*`, `offline-*-configuration-required`, `workspace-size-limit`.

**Verification:**
- [ ] Focused: `node --test test/controller-workspace.test.ts test/workspace*.test.ts test/recovery.test.ts test/controller-worker-scenario.test.ts`
- [ ] `npm run verify` is green.

**Dependencies:** A3
**Files:** `src/controller.ts`, `src/validation/workspace-binding.ts` (new), `src/validation/index.ts`
**Scope:** M

### A5a: Extract worker journal access and inspections

**Description:**
- Move the worker journal pieces into the Validation module: `workerInventory`, `openWorkerJournalBinding`, `readWorkerAssociation`, `readWorkerConsumedHistory`, `workerExecutionFactsObservation`, and the `workerScopes`/`workerDrains`/`workerInspections`/`workerDrainFailed` state with `revokeWorkerScope`.
- Controller keeps one-line `inspectWorker*` delegates, or follows A1's decision instead.
- `settleWorkflow` reads a `busy`/`drainFailed` view from the module. `close()` drains the module.

**Acceptance criteria:**
- [ ] `controller.ts` has no `FrozenBrowserValidator.open`, `readHistoricalSelection` or `WorkerExecutionScope` reference outside `dispatchCheck`, which moves in A5b.
- [ ] Workflow Stop still waits for worker drains, and a failed drain still blocks settle and fails close (`worker-close-failed`).

**Verification:**
- [ ] Focused: `node --test test/controller-worker-*.test.ts test/workflow.test.ts`
- [ ] `npm run verify` is green.

**Dependencies:** A4
**Files:** `src/controller.ts`, `src/validation/worker-journal.ts` (new), `src/validation/index.ts`
**Scope:** M

### A5b: Extract check dispatch and candidate revision selection

**Description:**
- Move `dispatchCheck` (1608–1935), `selectActionSource`, `readSelectedSource`, `editActionSource`, `sourceAuthority`, `selectedSource` and `captureConsumedCheckAuthority` into the Validation module.
- Controller provides the authority port (wrapping `checkAllowance`) and the stop port (wrapping `stopCheck`'s case transition).
- ~~`Controller.save` calls the module's `caseChanged(c)` hook in place of its inline worker-scope revocation loop.~~ Done in A5a, because the worker-scope state moved there.
- Carried over from A5a: Controller still has a private `retainWorkerExecutionFacts` delegate, because 4 test files patch it (`controller-consumed-report-handoff-failures` on `Controller.prototype`; `controller-worker-execution-facts`, `controller-worker-admission-retention` and `controller-worker-admission-crash-worker` on the instance). When `dispatchCheck` moves, retarget those patches to `validation.workers.retainFacts` (same assertions) and delete the delegate. The transitional public `Validation.workers` (`scopes`, `revoke`, `track`) becomes private.
- `RuntimeHost` is still unchanged here: Controller wires `check`, `validateCheckAction` and `captureConsumedCheckAuthority` to the module.
- Done: the `Controller.prototype.dispatchCheck` patch in `pi-native-repair-diagnostics` was retargeted to `Validation.prototype.dispatchCheck` to stay green; A7 still replaces it with a check-adapter fault.

**Acceptance criteria:**
- [ ] `controller.ts` imports nothing from `frozen-browser.ts`, `workspace.ts` or `src/validation/*` internals, only `src/validation/index.ts`.
- [ ] `controller.ts` is ≤ ~1,500 lines.
- [ ] All 17 `fault` points fire at the same moments. `pi-native-*` suites that drive prototypes through Controller pass.

**Verification:**
- [ ] Focused: `node --test test/check-dispatch.test.ts test/controller-consumed-report-handoff*.test.ts test/controller-worker-*.test.ts test/action-deadline*.test.ts test/pi-native-check.test.mjs test/pi-native-workflow.test.mjs test/pi-native-repair*.test.mjs`
- [ ] `npm run verify` is green. `npm run check` passes.

**Dependencies:** A5a
**Files:** `src/controller.ts`, `src/validation/dispatch.ts` (new), `src/validation/source.ts` (new), `src/validation/index.ts`
**Scope:** M

### A6: NativeCase uses the Validation module; `RuntimeHost` loses 3 members

**Description:**
- Move the conversion from dispatched execution to stored check into the Validation module:
  - the `workspace-checkpoint` branch with `validateCheckpointCheck` (`native.ts` run_check tool);
  - `recordConsumedBrowserCheck`'s authority capture, expectation and admission;
  - `recordSimulatedCheck`'s receipt validation.
- The module returns either `{ check, outputs, guard }` for `persistValidatedCheck` or a stop/unavailable result.
- `metadata()` and `testingSuite()` call the module's re-admission functions.
- NativeCase receives the module in `open()`. `RuntimeHost` drops `check`, `validateCheckAction` and `captureConsumedCheckAuthority`.

**Acceptance criteria:**
- [ ] `native.ts` imports nothing from `frozen-browser.ts` and only `index.ts` from `src/validation/`. `RuntimeHost` has 14 members.
- [ ] The Evidence document format is unchanged, as shown by the reopen and re-admission suites (`evidence`, `native-consumed-check*`, `artifact-resources`) passing.
- [ ] The `RuntimeHost` fakes in `test/action-deadline.test.ts` and `test/validation/native-consumed-check.test.ts` are updated, with no assertions removed.

**Verification:**
- [ ] Focused: `node --test test/evidence.test.ts test/artifact*.test.ts test/validation/*.test.ts test/action-deadline*.test.ts test/pi-native-*.test.mjs`
- [ ] `npm run verify` is green.

**Dependencies:** A5b
**Files:** `src/native.ts`, `src/controller.ts`, `src/validation/evidence.ts` (new), `src/validation/index.ts`, `test/action-deadline.test.ts`, `test/validation/native-consumed-check.test.ts`
**Scope:** M

### A7: Tests at the Validation interface; replace past-interface tests

**Description:**
- Add `test/validation/validation.test.ts`, driving the module only through `index.ts`. Use a temp catalogue SQLite (schema helper), a real temp `WorkspaceStore`, a fake authority/stop/park port, a scripted check adapter, and the existing Docker transcript fake for the consumed-browser path.
- Replace the `Controller.prototype.dispatchCheck` patch in `test/pi-native-repair-diagnostics.test.mjs` with a fault in the check adapter.
  - Done differently: the repair prototype keeps its check adapter private and offers no fault hook, so the fault is injected at the Validation interface (`Validation.prototype.runCheck`) instead. Recorded in `docs/testing.md`.
- Where a controller-level test only exercised validation internals, migrate it, recording a removal-table row in `docs/testing.md`.

**Acceptance criteria:**
- [ ] Interface tests cover these scenarios:
  - unconfigured → `validation-not-configured`;
  - simulated check → admitted evidence;
  - checkpoint edit → checkpoint evidence bound to its parent revision;
  - consumed-browser → admitted real check;
  - authority revoked mid-check → stop, and the scope drains;
  - recovery turns `selecting`/`selected` sources into `interrupted`;
  - a foreign or stale source is rejected.
- [ ] No test patches `Controller.prototype`. Every removed assertion maps to a replacement in the removal table.

**Verification:**
- [ ] `node --test test/validation/*.test.ts` passes, and each new test fails when its guarded line is broken (check manually on 2–3 tests, then revert).
- [ ] `npm run verify` is green.

**Dependencies:** A6
**Files:** `test/validation/validation.test.ts` (new), `test/validation/support/*.ts` (new), `test/pi-native-repair-diagnostics.test.mjs`, `docs/testing.md`
**Scope:** M

### ◆ Checkpoint A: Validation module complete
- [x] `npm run verify:all` gates verified under the documented known-flake exception: 2,559 Node tests (2,558 pass, one 30 s cancellation at `pi-native-repair-diagnostics.test.mjs:65`); that file passes 9/9 alone. The command exits 1 at that cancellation, so the remaining Rust lint/format/test commands were run separately and pass (36 tests). Count: baseline 2,550 + two architecture tests + seven Validation interface tests; no removals.
- [x] Docker integration (OrbStack), `EITRI_FROZEN_DOCKER_ACCEPTANCE=1 node --test --test-concurrency=1` against the following files: **28/28 pass**, no skips or cancellations.
  - `test/integration/frozen-browser.test.ts`
  - `test/integration/controller-consumed-report-handoff.test.ts`
  - `test/integration/pi-native-check.test.mjs`
- [ ] Manual native smoke: `EITRI_DATA_DIR=$(mktemp -d) npm start` plus `npm run operator`. Start the workflow, then Check now. The scripted sessions reach the same states as on `main`.
  - Automated HTTP smoke of the same `src/main.ts` entrypoint passes in a fresh private data directory: Start → Check now → both synthetic cases reach triage / needs-attention / assessment-required. This does not replace clicking the native operator.
- [x] `controller.ts` is 1,326 lines (≤ ~1,500), and `RuntimeHost` has 14 members.
- [x] `docs/work-log.md` entry with counts and five-axis author review. Logs: `.audit/checkpoint-a/`.
- [x] Human checkpoint sign-off and merge of `refactor/validation-module` (operator approval 2026-11-28, merged as `8d091f3`). The native operator click-through above was not run before the merge.

---

## Phase B: Active-work budget (branch `refactor/active-work-budget`)

### B1: Design the action lease

**Description:** Design-it-twice for the budget module and its action lease. The current consumers are NativeCase's model guard (`native.ts` 170–284) and tool wrapper (285–344), `actionLifetime` (965–1020), and the Validation module's authority port from A5b. The design must decide:
- how completion confirmation across epochs works, replacing the `completions` WeakMap and `mayRecordCompletion`;
- how retiring an action settles the Validation module's action source in the same transaction;
- the shape of the case-store port the module needs to charge budget fields on the case record, since catalogue (D) is out of scope.

**Acceptance criteria:**
- [ ] You approve the interface. It is recorded as ADR-0008, or as an addendum to ADR-0007.
- [ ] `CONTEXT.md` **Action** and **Active-work budget** entries match the design.

**Verification:**
- [ ] Reviewed by you. No code changes.

**Dependencies:** Checkpoint A
**Files:** `docs/adr/0008-active-work-budget.md`, `CONTEXT.md`
**Scope:** XS

### B2: Extract the budget module (catalogue side) with interface tests

**Description:** Move into `src/budget/`:
- the `actions` table;
- `charge`, `admitAction`, `authenticatedAction`, `actionAllowance`, `permitAction`, `checkAllowance`, `confirmCompletion`, `mayRecordCompletion`;
- the accounting part of `finishAction`, and `actionReceipt`;
- the orphan-action recovery from `recover()` (2265–2300).

It uses the case-store port from B1. The Validation module's authority port is now provided by the budget module instead of a Controller wrapper.

**Acceptance criteria:**
- [ ] `controller.ts` contains no SQL on `actions` and no allowance arithmetic.
- [ ] `test/budget/budget.test.ts`, using a temp SQLite and a fake clock, covers:
  - denial when not running, exhausted, or with an action already running;
  - limit = min(max, remaining);
  - charge on finish;
  - deadline expiry → attention;
  - orphan model action charges its full limit on recovery;
  - orphan tool action → `interrupted-tool-effect-uncertain`.
- [ ] Error codes are unchanged: `dispatch-denied`, `check-dispatch-denied`, `check-allowance-exhausted`, `action-timed-out`, `invalid-action-state`.

**Verification:**
- [ ] Focused: `node --test test/budget/*.test.ts test/action-deadline*.test.ts test/recovery.test.ts test/controller.test.ts`
- [ ] `npm run verify` is green.

**Dependencies:** B1
**Files:** `src/controller.ts`, `src/budget/index.ts` (new), `src/budget/actions.ts` (new), `src/validation/dispatch.ts`, `test/budget/budget.test.ts` (new)
**Scope:** M

### B3: Action lease in NativeCase and Validation; `RuntimeHost` down to 7 members

**Description:**
- Move `actionLifetime`, wakeup arming and `abortable` into the budget module.
- NativeCase's model guard and tool wrapper take a lease instead of calling `admit`/`permit`/`remaining`/`mayRecordCompletion`/`wakeup`/`finish`/`receipt` on the host.
- The Validation module receives the lease rather than a raw `Action` plus signal.

**Acceptance criteria:**
- [ ] `RuntimeHost` has exactly `current`, `assess`, `checkpoint`, `probe`, `readFixture`, `fault` and `changed`, and `actionLifetime` is no longer in `native.ts`.
- [ ] Model drain ordering is preserved (drain → finish → receipt; a failed drain is classified as `sign-in-required` or failure), as shown by the `pi-native-release`, `pi-native-boundaries` and `pi-native-codex*` suites passing.
- [ ] `action-deadline*` tests pass, with changes limited to the `RuntimeHost` fake shape.

**Verification:**
- [ ] Focused: `node --test test/action-deadline*.test.ts test/budget/*.test.ts test/pi-native-*.test.mjs test/validation/*.test.ts`
- [ ] `npm run verify` is green.

**Dependencies:** B2
**Files:** `src/native.ts`, `src/budget/lease.ts` (new), `src/budget/index.ts`, `src/controller.ts`, `src/validation/dispatch.ts`, `test/action-deadline.test.ts`
**Scope:** M

### B4: Move deadline tests to the budget interface

**Description:** Go through `test/action-deadline.test.ts` (1,248 lines) and `action-deadline-entry.test.ts`.
- Scenarios that need only time control move to `test/budget/` and use the lease with a fake clock and fake wakeup.
- Scenarios that are genuinely NativeCase↔Controller races, such as expiry during `metadata`, stay as integration tests. They use the lease seam instead of `t.mock.method(NativeCase.prototype, 'metadata')` where possible.

**Acceptance criteria:**
- [x] No `action-deadline*` test or its helper reads the `actions` table directly (scope approved by the operator for I2). `NativeCase.prototype` patches in `action-deadline*` drop from 10 to 2, each justified in a comment. The 13 other test files plus the shared Validation helper (14 files total) remain outside B4; no repository-wide migration is claimed.
- [ ] Removal-table rows exist for every moved or deleted assertion.

**Verification:**
- [ ] `node --test test/budget/*.test.ts test/action-deadline*.test.ts` passes.
- [ ] `npm run verify` is green.

**Dependencies:** B3
**Files:** `test/action-deadline.test.ts`, `test/action-deadline-entry.test.ts`, `test/budget/*.test.ts`, `test/helpers/action-deadline-invalid-clock.ts`, `docs/testing.md`
**Scope:** M

### ◆ Checkpoint B: Active-work budget complete
- [x] `npm run verify:all` exits 0: 2,594 Node tests (Checkpoint A 2,559 + 14 in B2 − 12 moved + 33 in B4; every move has a `docs/testing.md` row) and 36 Rust tests.
- [x] `RuntimeHost` has 7 members. The operator accepts `controller.ts` at **1,136** lines for this checkpoint against the ≤ ~1,100 target (I1); remaining assessment policy/case transitions are tracked under the catalogue (D) follow-up below.
- [ ] Manual smoke as in Checkpoint A, plus Pause/Continue on a scripted session across a controller restart.
  - Automated HTTP smoke of `src/main.ts` passes: queued case paused, still paused with its allowance after a restart, Continue runs it to needs-attention; Check now settles both cases. Native click-through pending.
- [x] `docs/work-log.md` entry with counts and five-axis author review. Logs: `.audit/checkpoint-b/`.
- [x] Operator approval of review decisions I1–I2: accept the controller size with a catalogue follow-up and scope the actions-read criterion to the deadline tests.
- [x] Human checkpoint sign-off, then merge `refactor/validation-module` before `refactor/active-work-budget` (operator approval 2026-11-28, merged as `0cea91e`). The native click-through above was not run before the merge.

---

## Phase C: Contained browser validator (branch `refactor/contained-browser-validator`)

### C1a: Docker client seam and CLI adapter, with adapter tests

**Description:**
- Extract `FrozenBrowserValidator.client` (`frozen-browser.ts` 2928–2990) into `src/containment/browser/docker-cli.ts` as the production adapter. The executable path defaults to `docker` and is injectable for adapter tests only.
- `FrozenBrowserValidator.open` and its static readers accept an optional trusted `docker` client, following the `reconcileGeneratedStageDocker` `client` precedent. If none is given, the CLI adapter is used.

**Acceptance criteria:**
- [x] The CLI adapter has its own tests:
  - `--context orbstack` prefix;
  - env limited to `PATH`/`HOME`;
  - deadline → `client-timeout`;
  - abort → `client-aborted`;
  - stdout/stderr overflow → `client-overflow`;
  - spawn error → `client-error`.
- [x] The architecture test asserts that `src/validation/` never passes a `docker` client.
- [x] Existing frozen-browser suites pass unmodified, still through the `PATH` fake.

**Verification:**
- [x] Focused: `node --test test/containment/browser/docker-cli.test.ts test/frozen-browser*.test.ts`
- [x] `npm run verify` is green.
- Done: the static readers `readConsumedReport` and `readHistoricalSelection` never reach Docker, so only `open` and `reconcileConsumed` take the client. The validator keeps a private `client` wrapper (forward-guard deadline narrowing) so the existing `Reflect` patches still work until C1b.

**Dependencies:** Checkpoint B (or T0 if run in parallel)
**Files:** `src/frozen-browser.ts`, `src/containment/browser/docker-cli.ts` (new), `test/containment/browser/docker-cli.test.ts` (new), `test/architecture.test.ts`
**Scope:** S

### C1b: Migrate test fakes from `PATH`/`Reflect` patches to the in-memory adapter

**Description:**
- Port the Docker transcript script (`test/frozen-browser.test.ts` ~300–400) to an in-process adapter in `test/containment/support/docker-transcript.ts`.
- Replace `process.env.PATH` mutation in `frozen-browser.test.ts`, `frozen-browser-consumption-fixture.ts` and `controller-worker-association-fixture.ts`.
- Replace the `Reflect.set(prototype, 'client')` command counters in `worker-admission-fixture.ts`, `controller-worker-consumption-fixture.ts`, `frozen-browser-acceptance-fixture.ts` and `controller-worker-consumed-history.test.ts` with adapter call counts.
- Crash-worker children build the adapter themselves.

**Acceptance criteria:**
- [x] `grep -rn "process.env.PATH =" test` matches only CLI-adapter tests, and no test Reflect-patches `client`. (In fact no default test assigns `PATH`: the CLI adapter tests pass their fake executable explicitly.)
- [x] Transcript modes (`build-hang`, `bad-env`, `cleanup-fail`, …) behave identically, so the same tests pass with the same assertions. Exceptions, each with a `docs/testing.md` row: two sentinel-argv assertions lose the `--context orbstack` prefix (now asserted by the CLI adapter test), and the clock tests observe command deadlines instead of the CLI's own timers.

**Verification:**
- [x] Focused: `node --test test/frozen-browser*.test.ts test/controller-worker-*.test.ts`
- [x] `npm run verify` is green, and `npm test` wall time is recorded (expected to drop): 297 s against 495 s at the Checkpoint B baseline run, under the known-flake exception (`pi-native-repair-diagnostics` cancelled once under load; 9/9 alone).
- Done: `useDocker`/`injectDocker` give validators opened without a client (Controller's Validation module) the in-process engine by default. Crash-worker children rebuild the engine from the shared state file. Runs were made with a sentinel `docker` first on `PATH` that logs any real CLI call; it logged none.

**Dependencies:** C1a
**Files:** `test/containment/support/docker-transcript.ts` (new), `test/frozen-browser.test.ts`, `test/frozen-browser-consumption-fixture.ts`, `test/controller-worker-association-fixture.ts`, `test/worker-admission-fixture.ts`, `test/controller-worker-consumption-fixture.ts`, `test/frozen-browser-acceptance-fixture.ts`
**Scope:** M (mechanical; more than 5 files, but one pattern)

### C2: Extract the observation protocol as a pure module

**Description:**
- Move the following from `frozen-browser.ts` into `src/containment/browser/observation.ts`, with `tar.ts` for the tar builder: `protocol`, `classify`, `observations`, `scenarioObservations`, `verifyImage`, `verifyWitness`, `verifyCensus`, `profileActuals`, `reviewedProfileHelper`, `envSet`, `single` and `tar` (roughly 1328–1814).
- Add table-driven tests that feed frames and inspection JSON in and assert outcomes and failure codes. Reuse the transcript's frame builder.

**Acceptance criteria:**
- [x] The observation module has no I/O imports (`fs`, `child_process`, `sqlite`). It imports `checksum`/`validateOutput` from `artifacts.ts`, whose other exports do file I/O; the observation code itself does none.
- [x] New pure tests cover the main failure modes: nonce mismatch, trailing/duplicate frames, overflow, bad PNG/MIME, census overflow, forged console end, unknown namespace, and the scenario outcomes `baseline-reproduced` and `candidate-passed`.
- [x] `frozen-browser.ts` shrinks by roughly 500 lines, and existing suites pass unmodified (3,660 → 3,100).

**Verification:**
- [x] Focused: `node --test test/containment/browser/observation.test.ts test/frozen-browser*.test.ts`
- [x] `npm run verify` is green (2,606 tests, all pass).
- Done: the shared bounded JSON parsers moved to `values.ts` and the run limits and pinned base image to `limits.ts` (both used by the validator and the journal as well). `observation.ts` re-exports `applicationVariant`, so the application scenario policy import moved there and the `src/` → `scripts/`/`prototypes/` allowlist stays the same size. `src/frozen-browser.ts` imports these internals through a transitional exception in the architecture test, removed in C5a when the file moves into the folder. The transcript's frame builder is exported as `workerWire` for the pure tests.

**Dependencies:** C1b
**Files:** `src/frozen-browser.ts`, `src/containment/browser/observation.ts` (new), `src/containment/browser/tar.ts` (new), `test/containment/browser/observation.test.ts` (new)
**Scope:** M

### C3: Extract the run journal

**Description:** Move the following from `frozen-browser.ts` into internal `src/containment/browser/journal.ts`:
- `acquireJournal` (2155–2450) and `guardJournalFiles` (388);
- `identity`, `readRegular` and `writePrivate` (499–546);
- the record codecs (900–1314: `validateRecorded`, `parseRun*`, `parseAcceptance`, `parseConsumedAcceptance`, `record*`, `consumedHistory`, `recoveryRun`);
- `save`/`saveNow`.

**Acceptance criteria:**
- [x] The on-disk journal is byte-compatible, as shown by the reopen, crash-worker and cleanup-reconciliation suites passing unmodified.
- [x] Private-file guard semantics are unchanged (mtime, ctime, nlink and named inode checks all retained, per ADR-0006).
- [x] What remains in `frozen-browser.ts` is the lifecycle: open/validate/accept/consume/execute/finalize/close. Also still there: the public types, report admission (`admitFrozenBrowserReport`, `admitFrozenBrowserConsumedReport`, `admissionSnapshot`) and the container inspection checks (`applied`, `labels`); 2,058 lines, so C4 must place these to reach ≤ ~1,200.

**Verification:**
- [x] Focused: `node --test test/frozen-browser*.test.ts test/controller-worker-*.test.ts`
- [x] `npm run verify` is green (2,606 tests, all pass; no test changed).
- Done: `openJournal` returns the validated parts (or the historical handle) and the validator constructs itself from them; `writeJournal` is the meta/run write transaction. The private `acquireJournal`, `guard`, `save` and `saveNow` stay on the class as thin wrappers because tests patch them (C5b). The reviewed configuration (limits, pinned images, entrypoint, labels, seccomp policies and engines) moved to `configuration.ts`, which re-exports the chromium policy helper so the `src/` → `prototypes/`/`scripts/` allowlist keeps its size; asset and policy paths are now relative to `src/containment/browser/`. Moved code is unchanged apart from those paths, `export` and formatting (checked by a whitespace-normalised comparison).

**Dependencies:** C2
**Files:** `src/frozen-browser.ts`, `src/containment/browser/journal.ts` (new)
**Scope:** M

### C4: Design the narrowed validator interface

**Description:** Design-it-twice for the contained browser validator interface. The current surface is:
- four mode-selected `open` overloads (`journal-only`, `acceptance-only`, `consumption-only`, full);
- `reconcileConsumed`, `readConsumedReport` and `readHistoricalSelection`;
- `frozenBrowserRequest`, `admitFrozenBrowserReport` and `admitFrozenBrowserConsumedReport`;
- 27 exported types.

After A, the callers are the Validation module, `prototypes/pi-native-check.mjs` and tests. Decide which capabilities callers need (inventory, accept, consume, history read, cleanup reconciliation), how ownership and exclusivity are expressed without string modes, and plan.md open question 5.

**Acceptance criteria:**
- [x] You approve the interface, recorded as ADR-0009. The target is ≤ ~10 exported types (ADR-0009 settles on twelve, plus the Docker client types).
- [x] There is a migration map from each old entry point to its new one.

**Verification:**
- [x] No code changes. Accepted on the operator's instruction to continue through Checkpoint C, with the recommended answer to open question 1 (keep `reconcile`); reviewed with the rest of Phase C.

**Dependencies:** C3, A5b
**Files:** `docs/adr/0009-contained-browser-validator.md`
**Scope:** XS

### C5a: Implement the interface; migrate the Validation module and prototypes

**Description:**
- `git mv src/frozen-browser.ts src/containment/browser/validator.ts` and add `src/containment/browser/index.ts` exporting the C4 interface.
- Migrate `src/validation/*`, `src/native*` re-admission and `prototypes/pi-native-check.mjs`.
- Old entry points stay temporarily as thin wrappers in `index.ts` so the tests keep compiling.

**Acceptance criteria:**
- [x] No `src/` file imports validator internals. The architecture test's single-entry rule is active for `src/containment/browser/` (transitional exception removed).
- [x] `src/` uses no mode strings (`'journal-only'` etc.); a new architecture test also forbids them, `FrozenBrowserValidator` and the old path in `src/`, `prototypes/` and `scripts/`.

**Verification:**
- [x] Focused: `node --test test/validation/*.test.ts test/controller-worker-*.test.ts test/pi-native-check.test.mjs test/frozen-browser*.test.ts` (plus `test/containment/**`, architecture, check-dispatch, consumed-report handoff: 1,115 pass).
- [x] `npm run verify` is green: 2,612 tests, all pass (2,606 + 5 interface tests in `test/containment/browser/index.test.ts` + 1 architecture test). `npm run check` passes.
- Done: the new entry points are facades that call the old statics at call time (ADR-0009), because controller-level tests patch those statics to observe Validation's journal access; C5b moves the logic. The old names stay exported from a marked transitional block in `index.ts`, reached by tests through a one-line `src/frozen-browser.ts` shim. C5a also moved the public types to `types.ts`, report admission to `report.ts` and the container inspection checks (`inspectApplied`, `labels`) to `observation.ts`: `validator.ts` is 1,465 lines. Non-executing roles open without a workspace. Fixed the transcript's `commands` counter, which `Object.assign` had frozen at 0.

**Dependencies:** C4
**Files:** `src/containment/browser/validator.ts` (moved), `src/containment/browser/index.ts` (new), `src/validation/worker-journal.ts`, `src/validation/dispatch.ts`, `src/validation/evidence.ts`, `prototypes/pi-native-check.mjs`
**Scope:** M

### C5b: Migrate tests; delete the old entry points

**Description:**
- Move `frozen-browser*` tests to `test/containment/browser/`.
- Migrate the 128 `FrozenBrowserValidator.open` calls and the static-reader calls to the new interface, in batches by file family: core, acceptance, consumption, cleanup, consumed-report, and admission.
- Replace the remaining private-method `Reflect` patches (`save`, `saveNow`, `finalize`, `executeAdmitted`, `validate`) where the new interface or the Docker adapter can observe the same effect. Keep a patch only if it is justified in a comment.
- Delete the temporary wrappers.

**Acceptance criteria:**
- [x] The old overloads and static readers no longer exist, and the exported type count meets the ADR-0009 target: `index.ts` exports twelve validator types (eleven from `types.ts` plus `WorkerConsumer`) besides the three Docker client types, against 27 before.
- [x] Every removed assertion has a removal-table row (`docs/testing.md`, "tests at the ADR-0009 interface").

**Verification:**
- [x] `node --test test/containment/**/*.test.ts` passes.
- [x] `npm run verify` is green: 2,597 tests (2,612 − 15 for the malformed-mode test, whose 14 cases tested the removed `mode` parameter).
- Done: split into a `test:` commit (move the validator tests to `test/containment/`, retarget controller-level patches to `WorkerJournal`) and a `refactor:` commit (logic behind the interface, old entry points, transitional block and shim deleted). Containment tests use the internal role openers (`openInventory`, `openAcceptance`, `openConsumption`, `openDirect`) and readers behind the interface. `DirectValidator.open` also takes an optional `identity` pin, used by the profile-name probe. Private journal-step patches (`guard`, `save`, `saveNow`, `finalize`, `close`, `executeAdmitted`) are kept with justifying comments; no public seam or Docker command reaches them. `validator.ts` is 1,244 lines.

**Dependencies:** C5a
**Files:** `test/frozen-browser*.test.ts` (moved, 11 files and their fixtures), `src/containment/browser/index.ts`, `docs/testing.md`
**Scope:** M–L. If it runs past one session, split it by file family.

### ◆ Checkpoint C: Contained browser validator complete
- [x] `npm run verify:all` is green, with the count explained: 2,597 Node tests and 36 Rust tests at `39ff5d5`; 2,598 after the review fix (`npm run verify`). See `docs/work-log.md`.
- [x] Docker integration (OrbStack), `EITRI_FROZEN_DOCKER_ACCEPTANCE=1 node --test --test-concurrency=1` against `test/integration/frozen-browser.test.ts`, `test/integration/controller-consumed-report-handoff.test.ts`, `test/integration/pi-native-check.test.mjs` and `test/integration/pi-native-repair.test.mjs`: **35/35 pass**, no skips. The optional `controller-profile-name-handoff` and `controller-application-check` runs (fixture-directory env vars) were not run.
- [x] No `process.env.PATH =` in any test, and the remaining validator prototype patches (in `test/containment/` only) are each justified in a comment.
- [x] `validator.ts` is ≤ ~1,200 lines: it is **1,244**. Review finding I2 was accepted as within "~" when the operator approved the merge; extracting the build-context assembly is an optional follow-up below.
- [x] `docs/work-log.md` entry with counts and five-axis author review. Logs: `.audit/checkpoint-c/`.
- [x] Operator review: ADR-0009, finding I2 and the merge after Checkpoints A and B were approved together on 2026-11-28. Merged as `fd795ab`; `npm run verify` on `main` passes 2,598/2,598.

---

## Follow-ups outside A–C

- [ ] Native operator click-through (Checkpoints A and B smoke, including Pause/Continue across a restart). Only the automated HTTP smoke ran before the merges.
- [ ] Optional: extract the pure build-context assembly in `executeAdmitted` into `tar.ts` (Checkpoint C finding I2, about 55 lines).
- [ ] Optional: the fixture-directory integration runs (`controller-profile-name-handoff`, `controller-application-check`).

### Catalogue (D)

- [ ] Move the remaining assessment policy and case transitions out of Controller when designing the catalogue module, preserving behaviour and caller-owned transactions. Owner: the catalogue refactor (D). Recorded by operator approval of Checkpoint B review finding I1; not authorization to start D or expand Phase B.
