# Implementation Plan: Deepen the controller (A → B → C)

Source: architecture review of 2026-11-28 (candidates A, B, C). Task details, acceptance criteria and verification live in [todo.md](todo.md).

## Overview

`src/` is a flat folder in which four files hold 75% of the code. This plan carries out three refactors, in this order. None of them changes behaviour.

- **A: Validation module.** Gather the path from "check requested for an action" to "admitted validation evidence or stop reason" into `src/validation/`. Today it spans seven files and sits mostly inside `Controller`: `dispatchCheck`, source authority, worker journal access, and `native-*`/`testing-gate`/`worker-execution-scope`.
- **B: Active-work budget module.** Move action admission, allowance, deadline, completion and receipt into `src/budget/`. NativeCase and the Validation module then hold an *action lease* instead of calling back into Controller through the 17-member `RuntimeHost`.
- **C: Contained browser validator.** Make Docker an explicit seam with two adapters (CLI and in-memory). Pull the observation protocol and the run journal out of `frozen-browser.ts` (3,660 lines), and narrow its interface (four `open` modes, three static readers, 27 exported types) to the run lifecycle.

Every task moves code first and redesigns second. Each one leaves `npm run verify` green.

## Baseline (2026-11-28, `main` @ 23f6c86)

| Measure | Value |
|---|---|
| `npm test` | 2,550 tests, 2,549 pass, **1 cancelled** (load timeout, see below), 8m28s |
| Known flake | `test/pi-native-repair-diagnostics.test.mjs:65` times out at 30 s under full-suite load; the file passes alone (9/9, 50 s). This is the file that patches `Controller.prototype.dispatchCheck`, and Task A7 replaces that patch. |
| `src/controller.ts` | 2,855 lines. Of these, about 1,400 belong to the validation path. |
| `src/frozen-browser.ts` | 3,660 lines, 27 exported types |
| `src/native.ts` | 1,033 lines; `RuntimeHost` has 17 members |
| Tests reaching past interfaces | 28 files read `catalogue.sqlite` directly; 16 files patch class prototypes (1× `Controller.prototype.dispatchCheck`, 12× `NativeCase.prototype`, 15 files Reflect-patch `FrozenBrowserValidator` privates); 3 files mutate `process.env.PATH` to fake Docker |

## Goals / non-goals

**Goals**
- `controller.ts` ends up at ≤ ~1,100 lines and owns orchestration only: open, schedule/tick/execute, recover, poll, expire, snapshot/watch. At Checkpoint B, the operator accepts 1,136 lines; remaining assessment policy and case-transition extraction is tracked under the catalogue (D) follow-up in [todo.md](todo.md).
- Each new module is reached through one entry file, and an architecture test enforces that.
- Each new module gets tests at its own interface. Tests that reach past an interface (prototype patches, raw SQL reads) are replaced, never silently dropped.

**Non-goals (explicitly out of scope)**
- No behaviour change, new capability, live integration, inference, publication or Docker policy change. ADR-0006's retained boundaries apply unchanged.
- **No persisted-format change.** Table names (`workspace_bindings`, `action_sources`, `actions`), metadata keys (`offline_workspace`, `offline_worker_journal`), case/source/action JSON, the Pi Durable Evidence document and the worker journal on disk all stay byte-compatible. Many tests read these directly, and existing data directories must keep opening.
- Not candidates D–G: catalogue module, contained-run substrate, values module, prototype/policy direction. Where A or B need catalogue behaviour, they get a narrow port from Controller, which D can absorb later.
- No change to the Rust operator or the HTTP protocol.

## Architecture decisions

The task marked in brackets confirms each decision. Items marked *hypothesis* are starting points for the design tasks, not commitments.

1. **Folders follow seams** [T0]. New code goes in `src/validation/`, `src/budget/` and `src/containment/browser/`, each with an `index.ts` as the only file importable from outside its folder. Tests mirror this as `test/validation/`, `test/budget/` and `test/containment/`. The rest of `src/` stays flat until its own refactor.
2. **Architecture test** [T0]. `test/architecture.test.ts` scans `src/**` imports. It enforces the single-entry rule per module folder and freezes the current `src → prototypes/ | scripts/` imports as an allowlist, so no new ones appear.
3. **Move verbatim, then reshape** [all]. Extraction tasks copy code without rewriting logic. Transaction boundaries and the two serial queues (`queue`, `workspaceQueue`) keep their current order. Reshaping only happens in tasks that say so.
4. **The catalogue stays one SQLite connection** [A1]. Per ADR-0004, admission must be atomic. The Validation and budget modules operate on the shared `DatabaseSync` and run *inside* Controller's `transaction()`; they never open their own `BEGIN`.
5. **Ports instead of D** [A1, B1]. Where a module needs to change the case record, Controller provides a narrow port: park a session, stop a check, a case-store for budget fields. These ports are deliberately small so the catalogue refactor (D) can replace them later.
6. *Hypothesis for the interface; scope decided* [A1]. The Validation module owns the remediation workspace binding (provision, ready, park, recover) as well as candidate revision selection, check dispatch, the worker journal, and admission/re-admission of evidence. The `RuntimeHost` members `check`, `validateCheckAction` and `captureConsumedCheckAuthority` disappear; NativeCase receives the module directly and persists what it returns.
7. *Decided*. `Controller.open` keeps its `offline*` / `check` option names during A, but passes them through untouched to the Validation module, which takes over their validation (now `controller.ts` 271–341). Renaming them into one `validation` option is a separate, optional follow-up, because 27 test files and 3 prototypes use the current names.
8. *Hypothesis* [B1]. An **action lease** (admit → signal/check/finish/receipt) replaces seven `RuntimeHost` members, and `actionLifetime` moves into the budget module. `RuntimeHost` ends with seven members: `current`, `assess`, `checkpoint`, `probe`, `readFixture`, `fault`, `changed`.
9. *Hypothesis* [C4]. Docker becomes an injectable trusted client on the validator, like `generated-stage-docker.ts`'s `client`. It is set only by trusted code, never by configuration or by the model.
10. **One commit per task, one branch per phase.** Branches are `refactor/validation-module`, `refactor/active-work-budget` and `refactor/contained-browser-validator`, each merged after its checkpoint. Commits use `refactor:` / `test:` / `docs:` prefixes, matching existing history.

## Dependency graph

```
T0 baseline + test layout + architecture test
 │
 ├─ A1 design ─ A2 move pure parts ─ A3 records ─ A4 workspace lifecycle ─ A5a worker journal access ─ A5b check dispatch ─ A6 NativeCase uses Validation ─ A7 interface tests
 │                                                                                                                                                                │
 │                                                                                                                                                       ◆ Checkpoint A
 │                                                                                                                                                                │
 │                                                                                         B1 design ─ B2 budget (catalogue side) ─ B3 action lease in NativeCase ─ B4 deadline tests
 │                                                                                                                                                                │
 │                                                                                                                                                       ◆ Checkpoint B
 │                                                                                                                                                                │
 └─ (C1a ─ C1b ─ C2 ─ C3 need only T0) ───────────────────────────────────────── C4 design (needs A5b: one caller) ─ C5a new interface ─ C5b migrate tests
                                                                                                                                                                  │
                                                                                                                                                         ◆ Checkpoint C
```

**Parallelisation (optional).** C1a–C3 touch only `frozen-browser.ts` and its tests, so they could run in a separate worktree alongside B once Checkpoint A is merged. The requested order is sequential A → B → C, so todo.md lists them sequentially.

## Task index

### Phase 0: Safety net
- [x] T0: Baseline, module test layout, architecture test

### Phase A: Validation module
- [x] A1: Design the Validation interface (design-it-twice, user review, ADR-0007)
- [x] A2: Move evidence admission, the worker scope and pure helpers into `src/validation/`
- [x] A3: Extract validation records (bindings, action sources, journal binding)
- [x] A4: Extract the remediation workspace lifecycle and option validation
- [x] A5a: Extract worker journal access and inspections
- [x] A5b: Extract check dispatch and candidate revision selection
- [x] A6: NativeCase uses the Validation module; `RuntimeHost` loses 3 members
- [x] A7: Tests at the Validation interface; replace past-interface tests
- [x] **Checkpoint A** (signed off and merged 2026-11-28, `8d091f3`; native click-through still outstanding)

### Phase B: Active-work budget
- [x] B1: Design the action lease (design-it-twice, user review, ADR-0008)
- [x] B2: Extract the budget module (catalogue side) with interface tests
- [x] B3: Action lease in NativeCase and Validation; `RuntimeHost` down to 7 members
- [x] B4: Move deadline tests to the budget interface
- [x] **Checkpoint B** (signed off and merged 2026-11-28, `0cea91e`; native click-through still outstanding)

### Phase C: Contained browser validator
- [x] C1a: Docker client seam and CLI adapter, with adapter tests
- [x] C1b: Migrate test fakes from `PATH`/`Reflect` patches to the in-memory adapter
- [x] C2: Extract the observation protocol as a pure module
- [x] C3: Extract the run journal
- [x] C4: Design the narrowed validator interface (design-it-twice, ADR-0009)
- [x] C5a: Implement the interface; migrate the Validation module and prototypes
- [x] C5b: Migrate tests; delete the old entry points
- [x] **Checkpoint C** (ADR-0009 and I2 accepted, merged 2026-11-28, `fd795ab`)

## Testing strategy

- **Regression net.** The existing controller-level suites (35 files touch the validation path, `action-deadline*` covers budget, and 35 files use the validator) keep running unchanged through every extraction. They go through `Controller.open`, which stays the public interface.
- **Replace, don't layer.** Once a module has interface tests, a past-interface test is migrated or deleted only with a row in a removal table in `docs/testing.md` that maps each assertion to its replacement. This follows the existing "Removed" table convention there.
- **Focused loop.** Each task lists focused `node --test …` files for fast iteration. The full `npm run verify` (~9 min) runs before every commit. `npm run verify:all` and the opt-in Docker integration runs happen at checkpoints.
- **Flake handling.** If `pi-native-repair-diagnostics` times out under load, rerun the file alone. Any *other* new failure blocks the task.

## Risks and mitigations

| Risk | Impact | Mitigation |
|---|---|---|
| A hidden ordering invariant in Controller breaks during extraction (transaction scope, `queue`/`workspaceQueue` serialisation, fault-point order) | High | Verbatim moves (decision 3); ports run inside the caller's transaction (decision 4); SIGKILL crash-worker suites and the 17 `fault` points stay as the net; no logic rewrites inside move tasks |
| Persisted format drifts (SQL rows, Evidence document, worker journal) | High | Explicit non-goal; the 28 raw-SQL tests and the reopen/crash suites detect drift; reviewers diff `JSON.stringify` call sites |
| A security boundary is silently weakened (ADR-0006: ownership, one-use receipts, authority rechecks) | High | Moves keep every `assertCurrent`/`checkAllowance` call site; the removal table forbids dropping assertions; checkpoint review reads the diff with ADR-0006's retained boundaries list |
| The Docker seam (C) becomes a way to fake the engine in production | Med | Client injectable only through `open()` by trusted code; the architecture test asserts the Validation module passes no client (default CLI); documented like `generated-stage-docker` |
| Prototypes break silently (`npm run check` only runs `node --check`) | Med | `test/pi-native-*.test.mjs` exercise them; A5b/A6/B3/C5a list those suites in focused verification |
| Scope creep into catalogue (D) via ports | Med | Ports limited to what is listed in A1/B1; anything bigger becomes an open question, not an inline change |
| The 8.5-min suite slows iteration | Low | Focused test lists per task; full verify once per commit |
| Docker integration needs OrbStack and opt-in env flags | Low | Run only at Checkpoints A and C, operator-run, with the exact command listed |

## Decisions taken (2026-11-28)

1. **The remediation workspace binding lives inside the Validation module.** The binding exists only so checks can select a candidate revision, and keeping it inside removes `workspaceReady` coupling from five Controller call sites.
2. **The `offline*`/`check` option names stay during A.** Controller passes them through untouched. Renaming them into one `validation` option is a separate optional task after Checkpoint A.
3. **`controller.inspectWorker*` stay as one-line delegates during A** (17 test files use them). Revisit after A7.
4. **Assessment evidence sufficiency (`Controller.assess`) stays out of A.** It is phase policy and belongs with the catalogue (D).
5. **Light evidence trail.** Each checkpoint gets a `docs/work-log.md` entry with test counts, and each task gets one commit. No per-task `docs/evidence/<slice>/` directories.
6. **Folder names:** `src/validation/`, `src/budget/` and `src/containment/browser/`.
7. **Checkpoint B review decisions (operator-approved).** Accept Controller's 1,136 lines for this checkpoint and track remaining assessment policy/case transitions under catalogue (D), without expanding Phase B. Scope B4's no-direct-`actions`-reads criterion to `action-deadline*` tests and their helper. The 13 other test files plus the shared Validation helper (14 files total) are outside B4; no repository-wide migration is claimed. Native smoke, checkpoint sign-off and merges remain separate gates.
8. **Checkpoint sign-off and merges (operator-approved, 2026-11-28).** The operator approved all three checkpoints together. That approval covers ADR-0009 and accepts Checkpoint C finding I2 (`validator.ts` at 1,244 lines) as within "~". The branches were merged into `main` in plan order with `--no-ff`. The native operator click-through was not run first and is tracked as a follow-up in todo.md.

## Open questions

None open. Question 1 (`reconcileConsumed`) was resolved by ADR-0009: it stays public as `WorkerJournal.reconcile`.
