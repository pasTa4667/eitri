# Task list: Remaining pilot work (R4–R15)

Plan: [plan.md](plan.md). Scope and gates: [build plan](../docs/build-plan.md#ordered-tasks). Rules: [ARCHITECTURE.md](../ARCHITECTURE.md). **Planning only:** each task needs its own instruction to start.

**Definition of done (every task)**
- `npm run verify` is green. Opt-in Docker suites named in the task pass when run alone.
- No weakened thresholds, skipped tests or removed assertions. A moved assertion gets a row in `docs/testing.md`.
- No persisted-format change unless the task introduces a new version.
- Architecture test green. New modules are added to it and to the `npm test` glob.
- A five-axis `/skill:review`, a `docs/work-log.md` entry, and one commit per task.

---

## Phase 1: Finish generated admission

### R4e: Move generated stages into `src/containment/generated/`

**Description:**
- Move these files into `src/containment/generated/` behind an `index.ts`, unchanged except for paths and exports: `generated-candidate-policy`, `generated-artifact-transfer`, `generated-stage-journal`, `generated-stage-files` and `generated-stage-docker`.
- Move `docker-cli.ts` up to `src/containment/docker-cli.ts`, shared by both modules. The browser `index.ts` keeps re-exporting it.
- Replace `generated-stage-docker`'s private `spawn` client with a `DockerClient`, keeping the 10 s / 192 KiB bounds as request fields.

**Acceptance criteria:**
- [ ] No file outside `src/containment/generated/` imports its internals (the architecture test lists the module). The `scripts/` allowlist keeps its size.
- [ ] `generated-stage-docker` uses `DockerClient`, and the fixed OrbStack argv/env stays in the one CLI adapter.
- [ ] Journal schema, labels and names are unchanged: the existing SIGKILL/reopen tests pass unmodified apart from import paths.

**Verification:**
- [ ] `node --test test/containment/generated/*.test.* test/architecture.test.ts`
- [ ] `EITRI_GENERATED_STAGE_DOCKER=1 node --test test/integration/generated-stage-docker.test.ts` passes 6/6.
- [ ] `npm run verify`

**Dependencies:** None
**Files:** `src/containment/generated/*` (moved), `src/containment/docker-cli.ts`, `src/containment/browser/index.ts`, `test/containment/generated/*` (moved), `test/architecture.test.ts`
**Scope:** M (mechanical)

### R4f: Owned launch and build → observer handoff

**Description:** Promote the test-owned build/observer orchestration (`test/helpers/generated-static-observer.ts`, the integration test's build steps) into the generated module as one fixed-sequence run:
- intent → acquire → inspect → stream artifacts → reap/remove → observer → reap/remove.
- Every new Docker operation checks current authority and the remaining deadline through the action lease (`lease.check()`/`lease.signal`). This replaces the journal's standalone authority callback.

**Acceptance criteria:**
- [ ] Launch commands are fixed by the module. No caller supplies argv, image, env or paths.
- [ ] Artifacts reach the observer only after the producer's inspected exit, OOM check and owned removal. Results stay `artifact-data-only`.
- [ ] The whole run is bounded by the action's deadline (≤ 55 s). An expired or revoked lease starts no new stage.

**Verification:**
- [ ] Default tests use the in-memory Docker transcript for ordering and refusals.
- [ ] `EITRI_GENERATED_CONTAINED_BUILD_DOCKER=1 EITRI_APPLICATION_FIXTURE_DIRECTORY=… node --test test/integration/generated-contained-build.test.ts` still shows all four build variants and three observer runs, now through the module.
- [ ] `npm run verify`

**Dependencies:** R4e
**Files:** `src/containment/generated/run.ts` (new), `index.ts`, `test/containment/generated/run.test.ts` (new), `test/integration/generated-contained-build.test.ts`, `test/helpers/generated-static-observer.ts`
**Scope:** M

### R4g: Actual lifecycle faults

**Description:** Using real Docker, exercise four failures and check that reopen reconciles every recorded or uncertain stage before any redispatch:
- global Stop at each stage boundary;
- parent SIGKILL during build, during handoff and during the observer stage;
- deadline expiry;
- a real OOM, plus a forked child process that outlives its parent inside the container.

**Acceptance criteria:**
- [ ] Each fault ends as removed or explicitly unresolved, never as an invented exit or success.
- [ ] Stop blocks new stages while already-admitted cleanup finishes. The workflow shows Stopping until cleanup is done.
- [ ] No owner-labelled container or image remains after reconciliation (except deliberately unresolved fixtures, which test teardown removes).

**Verification:**
- [ ] New opt-in `test/integration/generated-lifecycle.test.ts`, run alone.
- [ ] `npm run verify`

**Dependencies:** R4f
**Files:** `test/integration/generated-lifecycle.test.ts` (new), crash-worker helper, small fixes in `src/containment/generated/*`
**Scope:** M

### R4h: Versioned generated admission through Validation

**Description:**
- Add a new check execution type and recipe/receipt version for generated candidates to `src/validation/` (`check-execution.ts`, `dispatch.ts`, `evidence.ts`). It dispatches to the generated module with the selected frozen revision.
- Byte policy v2 runs before launch.
- Evidence is bound to case, action, revision, configuration and artifacts.
- Scripted receipts and `applicationVariant` stay as they are.

**Acceptance criteria:**
- [ ] `Validation.runCheck` admits a generated check for an independently authored candidate and rejects one forged by the controller or observer.
- [ ] Legacy scripted receipts re-admit unchanged, and generated receipts are never readable as scripted ones (or the reverse).
- [ ] Project unit output is labelled as diagnostics; only observer facts count as acceptance evidence.

**Verification:**
- [ ] `node --test test/validation/*.test.ts` with new interface tests.
- [ ] An opt-in actual-Docker run through Validation leaves the original checkout unchanged.
- [ ] `npm run verify`

**Dependencies:** R4g
**Files:** `src/validation/{check-execution,dispatch,evidence,types}.ts`, `test/validation/generated-check.test.ts` (new), one integration test
**Scope:** M

### ◆ Checkpoint 1: Generated admission
- [ ] `npm run verify:all` green. All generated opt-in Docker suites pass, run sequentially.
- [ ] The R4 verify criteria in the build plan are met; R4 is ticked there.
- [ ] Operator review before Phase 2 work continues on the Validation dispatch path.

---

## Phase 2: Model-facing capabilities (R5–R8 may run in parallel with Phase 1)

### R5: Source read/list/search tools via Validation

**Description:**
- Add `read`, `list` and `search` over the case's selected frozen revision, as internal `src/validation/source-tools.ts`. They are exposed through the case-bound `CaseValidation` next to `runCheck`.
- NativeCase registers the native tools, each under a tool lease.
- Remove `RuntimeHost.readFixture` and migrate the `read_fixture` probes to the new tool or keep them in prototypes only.

**Acceptance criteria:**
- [ ] Traversal, symlinks, oversized reads/results, wrong-case access, a stale selection and a stopped workflow are all refused.
- [ ] Returned content is untrusted data: it is never sent anywhere as an instruction or executed.
- [ ] `RuntimeHost` has 6 members.

**Verification:**
- [ ] `node --test test/validation/*.test.ts test/action-deadline*.test.ts test/pi-native-read.test.mjs`
- [ ] `npm run verify` and `npm run check`

**Dependencies:** None (R1 done)
**Files:** `src/validation/source-tools.ts` (new), `src/validation/{validation,index}.ts`, `src/native.ts`, `src/controller.ts`, `test/validation/source-tools.test.ts` (new)
**Scope:** M

### R6: Model-authored edits through the checkpoint path

**Description:**
- Add an `edit` native tool that feeds model-supplied bytes into the existing `workspace-checkpoint` path (`source.ts` edit → Git checkpoint receipt), checked first by byte policy v2.
- Widen `WorkspaceStore`'s protected-path rule to exactly ADR 0006's editable project configuration.

**Acceptance criteria:**
- [ ] A native round trip creates a non-scripted candidate whose checkpoint receipt binds the exact parent, candidate and bytes.
- [ ] Git metadata, credentials, dependencies/outputs, worker policy and external acceptance paths stay refused.
- [ ] Stale, duplicate or interrupted edits fail conservatively. Another case and the original checkout are untouched.

**Verification:**
- [ ] `node --test test/workspace*.test.ts test/validation/*.test.ts test/native-checkpoint.test.ts`
- [ ] `npm run verify`

**Dependencies:** R5
**Files:** `src/workspace.ts`, `src/validation/source.ts`, `src/native.ts`, `test/workspace-boundary.test.ts`, `test/validation/edit-tool.test.ts` (new)
**Scope:** M

### R7: `src/inference/` production adapter

**Description:** Promote the reviewed stream-only helper, the dedicated-profile handling and the lifecycle (drain/reap) from `prototypes/pi-stream*.mjs` / `pi-native-*` into `src/inference/` behind `index.ts`. Prototypes then import it from there.
- It provides a `ModelRoute` with `drainModel`.
- Every provider request passes `lease.permit()`.
- Replace NativeCase's `live-provider-disabled` guard with an explicit allowlist: faux, plus the reviewed `openai-codex` route.

**Acceptance criteria:**
- [ ] Synthetic tests cover the streaming/tool round trip, refresh/auth/quota failure, uncertainty, cancellation/reaping and restart accounting.
- [ ] An unsupported SDK, model or provider fails readiness without dispatching. There is no API-key or alternate-provider fallback.
- [ ] Existing `pi-native-*` and `pi-stream*` suites pass. The `src → prototypes` allowlist does not grow.

**Verification:**
- [ ] `node --test test/inference/*.test.ts test/pi-native-*.test.mjs test/pi-stream*.test.mjs`
- [ ] `npm run verify`. **No genuine inference** without separate approval.

**Dependencies:** None (R1 done)
**Files:** `src/inference/*` (new), `src/native.ts`, `prototypes/pi-stream*.mjs`, `test/inference/*` (new), `test/architecture.test.ts`, `package.json` (test glob)
**Scope:** M–L. Split at "transport" / "profile + lifecycle" if it runs long.

### R8: Sentry-backed intake

**Description:** Build an `issues` source for `Controller.open` from `src/sentry.ts`, with fixed 1Password references and the configured project/environment/repository policy. Bind normalised, redacted event context to the case. Review/assignment actions are gated by the workflow gate.

**Acceptance criteria:**
- [ ] Synthetic populated responses cover duplicate intake, stopped polling, external status changes, malformed or oversized text, and unknown eligibility shown as unknown.
- [ ] Expected and transient controls get no automatic fix.

**Verification:**
- [ ] `node --test test/sentry*.test.ts test/controller.test.ts test/workflow.test.ts`
- [ ] `npm run verify`. Hosted reads and writes stay explicit opt-in.

**Dependencies:** None (R1 done)
**Files:** `src/sentry.ts`, `src/intake.ts` (new), `src/controller.ts` (wiring only), `test/intake.test.ts` (new)
**Scope:** M

### ◆ Checkpoint 2: Capabilities
- [ ] `npm run verify:all` green. Controller is at most ~1,100 lines; `RuntimeHost` has 6 members.
- [ ] Operator review before R9.

---

## Phase 3: Local repair path

### R9a: Extract assessment policy and case transitions

**Description:** Move assessment evidence sufficiency and the remaining case transitions out of `Controller.assess`/`attention`/`checkpoint` into a module behind `index.ts`. The budget's case-store port and Validation's park/stop ports then point at it. Do the verbatim move first, then reshape.

**Acceptance criteria:**
- [ ] No behaviour or persisted-format change. Existing controller, native and deadline suites pass unchanged.
- [ ] The module has interface tests.
- [ ] Controller keeps only orchestration.

**Dependencies:** Checkpoint 2
**Scope:** M

### R9b: Non-scripted phase chain

Covered by the build plan's R9 entry. Generalise `src/validation/testing-gate.ts` to the R4h recipe. Break this into tasks when R9a lands.

**Dependencies:** R9a, Checkpoint 1

### ◆ Checkpoint 3: Local repair path (actual Git and Docker, synthetic inference, no publication)

---

## Phase 4–5: Publication, composition, acceptance

To be broken down at Checkpoint 3. Scope is in the build plan:
- **R10:** `src/publication/` module with intents, reconciliation and a fake GitHub.
- **R11:** real transport against a fixture server.
- **R12:** PR lifecycle and retention.
- **R13:** rename `offline*`/`check` to one `validation` option first, then compose `main.ts`.
- **R14:** add the native operator click-through (Start → Check now; Pause/Continue across a restart) still outstanding from the refactor.
- **R15:** live acceptance, with explicit authorization.

## Optional follow-ups (no milestone depends on them)
- [ ] Extract the build-context assembly in `executeAdmitted` into `containment/browser/tar.ts` (~55 lines; `validator.ts` is 1,244).
- [ ] Fixture-directory integration runs: `controller-profile-name-handoff`, `controller-application-check`.
- [ ] Make `Validation.serial`/`parkWorkspace` private.
