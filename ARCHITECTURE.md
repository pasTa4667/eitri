# Architecture

Eitri is one local Node controller, a native Rust/GPUI operator and disposable worker containers. The operator talks to the controller over authenticated loopback HTTP/SSE and never touches stores or credentials. The controller owns everything else. Product scope and gates are in the [build plan](docs/build-plan.md); the reasons behind each decision are in the [ADRs](docs/adr/).

## Map of `src/`

| Path | Owns |
| --- | --- |
| `controller.ts` | Orchestration: open, schedule/tick/execute, recover, poll, expire, snapshot/watch. It also holds case transitions and assessment policy until R9 moves them out. |
| `workflow.ts` | Global Start/Stop/Stopping gate; every boot starts stopped. |
| `http.ts` | The operator's interface: snapshot, SSE, typed commands. |
| `native.ts` | `NativeCase`: one Pi Durable harness per case, with a model guard, tools and a 7-member `RuntimeHost`. |
| `validation/` | From "check requested" to "admitted evidence or stop reason": workspace binding, candidate revision selection, check dispatch, worker journal and the testing gate ([ADR 0007](docs/adr/0007-validation-module.md)). |
| `budget/` | Active-work budget and action lease: admission, allowance, deadline, retirement and receipt ([ADR 0008](docs/adr/0008-active-work-budget.md)). |
| `containment/browser/` | Contained browser validator through role-shaped journal capabilities and the `DockerClient` seam ([ADR 0009](docs/adr/0009-contained-browser-validator.md)). |
| `workspace.ts` | Managed Git mirror, per-case worktrees, brokered edits and frozen reads. |
| `generated-*.ts` | Generated-candidate byte policy, build/observer stage journal and Docker recovery (R4). R4e moves them to `containment/generated/`. |

## Decisions

1. **One controller and two kinds of store** ([ADR 0004](docs/adr/0004-catalogue-and-session-stores.md)). The catalogue SQLite holds admission, ownership, budgets and intents. Each case gets its own Pi Durable file. Modules share the catalogue connection and run inside Controller's `transaction()`; they never `BEGIN` on their own.
2. **Modules are folders with one entry point.** Code outside `src/<module>/` imports only its `index.ts`, and tests mirror it as `test/<module>/`. `test/architecture.test.ts` enforces this. New modules must be added to that test and to the `npm test` glob.
3. **`src/` takes no new imports from `prototypes/` or `scripts/`.** The existing ones are a frozen allowlist that may shrink but never grow. Code from a probe has to be promoted into `src/`.
4. **Controller gives modules narrow ports, not its case records.** Examples are `park`, `stop`, `attention`, `getCase`/`save`. Keeping ports small lets a later catalogue module replace them.
5. **Every model request and tool execution holds an action lease.** The persisted action row is the authority; the lease object grants nothing by itself. Deadline, allowance, global Stop and revocation all flow through `lease.check()`/`lease.signal`. Provider requests need `lease.permit()`.
6. **The model asks for work; it never supplies authority.** It may request a check kind or propose an edit. Recipes, commands, expected outcomes and evidence identities belong to the controller, and only admitted checks produce evidence bound to one exact revision.
7. **Candidate code runs only in containers** ([ADR 0006](docs/adr/0006-contained-execution-and-human-review.md)). That means no secrets, socket, general network or writable host mounts, pinned images, deadlines, owned cleanup and crash reconciliation. Docker is reached through an injectable `DockerClient` that only trusted code sets; `src/validation/` never passes one.
8. **Persisted formats only change through a new version.** Catalogue rows, the Evidence document and the worker/stage journals keep their formats. Old receipts are never relabelled.
9. **Inference keeps Pi Durable as the loop and transcript** ([ADR 0005](docs/adr/0005-retain-durable-inference-seam.md)). A stream-only adapter uses the dedicated Pi profile, with no alternate provider and no API-key fallback.
10. **Seams exist only where behaviour varies:** model provider (real or faux), external integrations (real or fake) and Docker (CLI or in-memory transcript). Tests use the real catalogue, native SQLite and managed Git.

## Where upcoming work goes

| Work | Home |
| --- | --- |
| Generated build/observer stages (R4e–R4h) | `src/containment/generated/`; admitted as checks through Validation |
| Source read/list/search and edit tools (R5, R6) | Validation, exposed per case next to `runCheck` |
| Production inference adapter (R7) | `src/inference/` |
| Assessment policy and case transitions (R9) | Out of `Controller.assess` into their own module |
| Publication, PR tracking and retention (R10–R12) | `src/publication/` |
| Production composition (R13) | `src/main.ts`, after Validation's `offline*`/`check` options become one `validation` option |
