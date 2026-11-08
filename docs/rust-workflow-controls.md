# Rust global workflow controls (R2)

R2 connects the native operator to the [R1 controller gate](workflow-gate.md). It does not enable live inference, hosted integrations, generated execution, publication, merge or deployment. Production readiness/configuration wiring remains R13.

## Behavior

- The header shows controller-owned **Stopped / Running / Stopping**, a global **Start workflow / Stop workflow** control, and remote-status freshness. Stopping explicitly describes action/helper drainage and has no Start control.
- Global commands carry the workflow version, not the selected case version. The client requires a current connected projection, binds queued global commands to its boot, and never sends Start merely because a connection/reconnection succeeds. Existing bounded retries reuse the same request ID.
- Receipts acknowledge admission, never completion. Only controller snapshots change the displayed workflow state. A retained version fence rejects delayed older HTTP/SSE projections, including old-boot frames after restart. This relies on R1's persisted, monotonically increasing workflow version; disconnect and selection changes do not reset the fence.
- Disconnection shows **Workflow unknown · last observed …** and stale remote status, without runnable controls. The retained local projection remains inspectable.
- Individual Pause stays distinct and can preserve individual intent while globally stopped. Continue, Retry, Requeue and Check now are offered only while globally Running. Global Start does not synthesize any individual Continue or Retry. History, artifacts and local notes retain their existing passive paths.
- Fixed, actionable rejection messages cover stale state, stopped/stopping workflow, unavailable controller, sign-in and not-ready errors. Unknown responses never echo raw controller text or count as acceptance. R2 does not manufacture a readiness check or silently switch providers; actual production prerequisites belong to R13.

## Verification

Six added Rust tests cover strict workflow projection parsing, global command version/boot binding, finite error handling, delayed refresh/old-boot refusal and native layout/state behavior. Existing real HTTP/SSE coverage now starts from startup-off, explicitly Starts/Stops, observes stopped-command rejection, saves notes/views artifacts while stopped, reconnects without activation and restarts a previously Running controller into Stopped. Artifact provenance, expiry, hashes and existing deadlines remain asserted.

Initial layout RED fails on the missing global control. Review adds a separate ordering RED: an old Stopped refresh overwrites Stopping before the version fence exists. Both pass after implementation. Existing SSE fixtures now include the required workflow projection. One restart-artifact fixture also advances its workflow version to match R1's boot contract; its stale-artifact rejection assertion remains unchanged. Layout absence checks use fresh windows because published GPUI 0.2.2 retains debug-selector bounds across frames; no dependency changes are made.

`npm run verify:all` passes **2,529 Node / 35 Rust tests**, with lint, format, type/syntax checks and native compilation. After the Rust-only ordering fix and final layout/copy changes, final Rust lint/format checks, **all 36 Rust tests**, and the normal locked production build pass. Node sources/tests are unchanged after their full successful run. No tests are skipped, disabled or weakened. Existing dependency future-incompatibility warnings remain.

The [finite native exercise record](evidence/rust-workflow/verification.json) records an onscreen normal production window and a separately built temporary fixture using the production renderer/client/control handler. Against a real local authenticated controller with a blocked synthetic poll, the fixture exercises Start → Running → Stop → Stopping, verifies Stopping persists before release, then observes Stopped and a new-boot reconnect remaining off. It checks strictly advancing transition versions. No model, worker or hosted service runs; owned processes and temporary data are removed.

**Visual verification limitation:** screen capture is denied for the current process. No permission is changed, no screenshot/OCR verification is claimed, and no OS-level mouse automation is used. The temporary fixture invokes the same `Operator::send` handler as the button; actual native hit-testing/layout has separate GPUI test coverage. A human visual/button exercise remains advisable when capture/access is available. This is not end-to-end pilot acceptance. Local logs and fixture sources are retained under `.audit/rust-workflow/`.

## Five-axis author review

| Axis | Finding / result |
| --- | --- |
| Correctness | **Important — fixed:** delayed HTTP refresh/old-boot frames could regress Stopping into Stopped. `operator/src/client.rs:244` retains a workflow-version fence across disconnect; `operator/src/workflow_tests.rs:153` reproduces and guards the race. Receipts do not project a state; startup/reconnect remains off. |
| Readability | Typed workflow states and a small fixed error mapping keep status/authority explicit. The UI reuses the existing button and client queue rather than introducing another control service (`operator/src/main.rs:255`, `operator/src/client.rs:738`). |
| Architecture | Controller remains authoritative. Global versions are separate from case versions, queued commands are boot-bound, and per-case controls retain independent semantics (`operator/src/client.rs:545`, `operator/src/client.rs:701`, `operator/src/main.rs:425`). |
| Security | Existing fixed loopback/bearer/connection-file restrictions, response bounds and retry deadlines remain. Only allowlisted error messages reach the UI; no raw failures, secrets, dependency changes, credential access or remote calls are introduced. |
| Performance | Constant-size workflow metadata/fence per update, no new production polling or per-case requests, existing bounded queues/deadlines reused. HTTP/SSE I/O remains off the UI thread. |

**Suggestion / verification limit:** complete a human visual/button check when screen capture/access is available; do not treat the fixture handler exercise as OS mouse automation. No unresolved Critical/Important code finding remains within R2. This is an author review, not an independent-agent audit. Stop before R3.
