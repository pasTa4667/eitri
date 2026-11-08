# Controller-wide workflow gate (R1)

R1 is implemented for the existing scripted controller. This is not live-mode activation, production adapter selection, generated-execution approval, publication authority or M4/pilot acceptance. Rust global controls are implemented separately in [R2](rust-workflow-controls.md), not part of this R1 increment.

## Interface and authority

Authenticated snapshots/SSE add `workflow: { state, version, remoteStatusStale }`. States are `stopped`, `running` and `stopping`. The existing strict command endpoint accepts `{ type: 'start-workflow' }` and `{ type: 'stop-workflow' }`, each with `expectedControlVersion` equal to the current **workflow** version, not a case version. Global receipts have `caseId: null`; their `version` identifies the admitted transition. Consult the next snapshot for drainage completion, which can advance that version again.

Versions and request receipts live in the existing catalogue. A duplicate request returns its original receipt without replaying activation; a conflicting request ID or stale/missing workflow version is rejected. Every boot increments the version and resets activation to Stopped, then performs existing recovery before exposing the controller. Replaying a pre-restart Start receipt never enables processing.

Queue dispatch is checked before scheduling and again after asynchronous runtime setup. Every native model/tool admission checks the same controller-owned gate. Stop does not alter individual Pause/Continue/Retry state or renew allowances/attempts/repair budgets. New Continue/Retry/requeue and Check now commands are refused while globally stopped/stopping. Explicit local investigation may still create a queued case; it cannot dispatch an action while off. Local snapshots, history, artifacts, notes, dismissal and eligible detail cleanup remain available.

## Drainage, deadlines and remote status

Stop blocks further admissions before its receipt. Previously admitted model/tool actions retain their original deadlines and may save their results. Follow-up inference/tools are not admitted. Once a runner settles, previously running work becomes queued, with accounting stopped; an individually pause-requested case becomes Paused instead. Global Start only schedules queued runnable work; it does not retry Needs attention or continue Paused cases.

Stopping remains visible until runners, active action rows, owned worker drainage and the admitted remote poll settle. Native reconciliation awaits model helper drainage even when an SDK run rejects. Failed reconciliation/worker cleanup prevents a Stopped claim and prevents another Start; close still reports the failure. This is not instant cancellation and does not recall remote effects.

Issue polling is single-flight, admitted only while Running, and receives an abort signal with a fixed 60-second deadline. Adapters must settle on abort, including their owned cleanup; an uncooperative adapter cannot honestly be reported drained. Close aborts/awaits the admitted poll before closing storage. Intake reuses ordinary durable commands one issue at a time, checking workflow version and deadline on the serialized mutation line. Stop can interleave with a populated batch; stale results cannot admit later cases. Remote status is explicitly stale at startup and throughout Stop/Stopping; only a completed current poll clears that flag. Real Sentry/GitHub polling adapters remain later tasks and must use this admission boundary.

Existing offline fixtures and already-opted-in bounded probe harnesses now issue an explicit Start after recovery/open. There is no production auto-start option, environment bypass, alternate provider or new live command invocation.

## Verification and five-axis author review

- Nine focused workflow scenarios plus authenticated HTTP/SSE coverage exercise startup-off, request replay/stale versions, queued dispatch races, model-to-tool refusal, in-flight tool result persistence, helper drainage/failure, original action/poll deadlines, paused-case/budget preservation, restart-off and stopped polling.
- Initial startup RED fails because the workflow projection is absent. A further RED exposes a false Stopped claim after helper drainage rejects. The populated-batch regression fails with two cases instead of one when its mutation-line workflow check is removed, and passes with the check restored.
- **Correctness — Important, fixed:** polling initially held serialization across the entire intake batch. The final implementation reuses one guarded ordinary command per issue, allowing Stop to interleave. SDK rejection paths also reconcile helpers before runner drainage can finish (`src/controller.ts:1248`, `src/controller.ts:2235`, `src/controller.ts:2416`).
- **Readability:** the small `src/workflow.ts` module owns persisted workflow transitions rather than adding another state machine to the already-large controller. Remaining controller changes connect existing admissions/lifetimes.
- **Architecture:** native Pi remains the sole loop/transcript; the controller remains admission/state authority. The broad test-file diff is a mechanical explicit-Start migration, with prior assertions and thresholds retained, not additional feature scope.
- **Security:** global intents use existing strict parsing, bearer/Host/Origin checks, transactional receipts and monotonic versions. No credentials, inference, hosted calls, execution-policy changes or new dependencies are introduced.
- **Performance:** one metadata lookup per admission, one in-flight poll and existing bounded model/tool lifetimes. No new polling loop, scheduler spin or per-case remote fetch is added. Cleanup is awaited rather than represented as instantaneous cancellation.

No unresolved Critical/Important finding remains within R1's scope. This is an author review, not an independent-agent audit. Full verification results and retained initial failures are recorded in the work log.
