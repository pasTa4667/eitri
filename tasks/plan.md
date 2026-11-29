# Implementation Plan: Remaining pilot work (R4–R15) on the refactored architecture

Scope, gates and the ordered R list are in the [build plan](../docs/build-plan.md#ordered-tasks). Module rules and homes are in [ARCHITECTURE.md](../ARCHITECTURE.md). This file adds the dependency graph and checkpoints, and [todo.md](todo.md) adds acceptance criteria per task.

**Status:** planning only. The build plan's implementation hold still applies: each task needs its own instruction to start, and live-operation gates stay explicit.

## Overview

R1–R3 are done, and so is about half of R4: byte policy v2, contained build and handoff, the separate observer, the stage journal, guarded files and Docker recovery. The A→B→C refactor (ADR 0007–0009) then introduced the Validation, budget and contained-browser modules, the action lease and the architecture test. The rest of the plan is unchanged in intent. What changes is where each task lands and which seams it reuses.

## What the new architecture changes

- **R4** finishes inside `src/containment/generated/` (new), reuses the `DockerClient` seam, and takes authority and deadline from the action lease. Generated checks are admitted through `Validation.runCheck`.
- **R5/R6** go into the Validation module, which already owns workspace binding, candidate selection and the `workspace-checkpoint` edit path. NativeCase loses `RuntimeHost.readFixture`.
- **R7** must move the stream adapter from `prototypes/` into `src/inference/`, because the architecture test forbids new `src → prototypes` imports.
- **R9** moves assessment policy and case transitions out of `Controller.assess`. This absorbs the deferred catalogue (D) follow-up.
- **R10–R12** get a `src/publication/` module, so Controller does not grow back past ~1,100 lines.
- **R13** starts by replacing Validation's `offline*`/`check` options with one `validation` option.

## Dependency graph

```
R4e move generated → R4f launch/handoff → R4g lifecycle faults → R4h generated admission ─┐
R5 source tools → R6 edit tools ──────────────────────────────────────────────────────────┤
R7 inference adapter ─────────────────────────────────────────────────────────────────────┤
R8 Sentry intake ─────────────────────────────────────────────────────────────────────────┤
                                                                                           ▼
                                    R9a assessment module → R9b phase chain (no publication)
                                                                                           ▼
                                    R10 publication (fake GitHub) → R11 real transport
                                                                 └→ R12 PR lifecycle/retention
                                                                                           ▼
                                          R13 composition → R14 readiness → R15 live acceptance
```

The four tracks above R9 depend only on R1, which is done, so they can run in parallel. R4e–R4h touch only containment and Validation's dispatch. R5–R6 touch Validation's source path and NativeCase tools. R7 touches only the provider route. Do R4 first: it is the highest-risk track.

## Task index

### Phase 1: Finish generated admission
- [ ] R4e: Move generated stages into `src/containment/generated/`; share the Docker seam
- [ ] R4f: Owned launch and build → observer handoff under the stage journal and action lease
- [ ] R4g: Actual Stop/crash/deadline/OOM/descendant faults
- [ ] R4h: Versioned generated check admitted through Validation
- [ ] **Checkpoint 1:** generated admission

### Phase 2: Model-facing capabilities
- [ ] R5: Source read/list/search tools via Validation
- [ ] R6: Model-authored edits through the checkpoint path; widen the broker to ADR 0006 config paths
- [ ] R7: `src/inference/` production adapter (synthetic tests only)
- [ ] R8: Sentry-backed intake
- [ ] **Checkpoint 2:** capabilities

### Phase 3: Local repair path
- [ ] R9a: Extract assessment policy and case transitions from Controller
- [ ] R9b: Non-scripted phase chain with real Git and Docker, synthetic inference, publication disabled
- [ ] **Checkpoint 3:** local repair path (build plan's R9 checkpoint)

### Phase 4: Publication and lifecycle
- [ ] R10: `src/publication/` intents and reconciliation (fake GitHub)
- [ ] R11: Real GitHub transport (fixture server; no real push)
- [ ] R12: PR lifecycle, ownership and retention
- [ ] **Checkpoint 4:** publication

### Phase 5: Composition and acceptance
- [ ] R13: Option rename, then production composition in `main.ts`
- [ ] R14: Integrated readiness, including the outstanding native click-through
- [ ] R15: Operator-present live acceptance (explicit authorization)

## Risks and mitigations

| Risk | Impact | Mitigation |
|---|---|---|
| The R4e move changes stage-journal behaviour | High | Move the code unchanged; journal format fixed; existing SIGKILL and actual-Docker suites pass unmodified |
| The lease-based stage authority misses a Stop window that the old callback covered | High | R4g exercises Stop during every stage boundary against real Docker |
| Validation grows too broad with source tools | Med | Source tools stay a separate internal file behind the same `index.ts`; revisit if it passes ~1,500 lines |
| Widening the broker for project config (R6) weakens protected paths | High | Allowlist exactly ADR 0006 paths; negative tests for Git metadata, credentials, dependencies, worker policy |
| Promoting the inference adapter changes the reviewed probe behaviour | Med | Prototypes import from `src/inference/` afterwards, and the existing `pi-native-*` suites stay green |
| Controller grows again (R8, R10–R12) | Med | New behaviour goes into modules with ports; the architecture test gains each new module |
| The full suite takes ~4–9 min | Low | Focused commands per task; full `npm run verify` before each commit; Docker suites run alone |

## Open questions

None. Decided 2026-11-29: do R4e before R4f; fold D's assessment extraction into R9; source tools go in Validation; this is planning only.
