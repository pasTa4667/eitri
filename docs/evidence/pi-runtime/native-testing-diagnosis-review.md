# Local testing-failure diagnostics — five-axis author review

## Scope and verdict

Review the changes from `5e5c396` against the [bounded follow-up contract](../../pi-native-testing.md#local-failure-stage-follow-up). **Approve this instrumentation slice:** no unresolved Critical or Important findings. This is an author self-review, not an independent-agent/cross-model audit or successful live testing-assessment acceptance.

## Five axes

| Axis | Review |
| --- | --- |
| Correctness | `prototypes/pi-native-repair.mjs:97` preserves the first captured failure; model/read/check callbacks capture errors before the controller absorbs them. The outer wrapper reports once after the internal awaited close path. `test/pi-native-repair-diagnostics.test.mjs:57` reproduces worker acceptance/consumption, native dispatch, helper-result and unclassified-stream failures at the earlier attempt's three-request/one-read boundary; it preserves accounting, no candidate, Needs attention and disposed helpers. Existing six Docker cases preserve successful repair/assessment and negative terminal validation. |
| Readability | Fixed `repair-*` stages name local code boundaries rather than guessing error causes. State is local to one invocation; explicit capture points explain why an outer catch alone is insufficient. No general logging framework or unrelated refactor. |
| Architecture | `prototypes/pi-native-repair.mjs:176` reuses the existing provider, controller, protected callbacks and helper transport. No second agent loop, schema, tool, dependency or production route. Both repair and testing use the same wrapper; the existing one-diagnostic launcher contract is unchanged. |
| Security | `prototypes/pi-native-diagnostics.mjs:48` extends only the finite allowlist. No raw exception, case reason, transcript, credential, path or worker output is serialized. `test/pi-native-repair-diagnostics.test.mjs:33` rejects arbitrary stages/details; `:163` verifies both launchers expose only the stage and generic failure, without a saved-store success claim. Existing strict helper/launcher framing tests remain green. |
| Performance | Only bounded stage assignments and first-failure storage are added; no new polling, model requests, checks, retry, network fallback or timers. Existing action/harness/watchdog/launcher ceilings remain unchanged. |

## Verification

- RED: initial seven-test selection, **1 pass / 6 fail**, missing stages/output. GREEN: **7/7**; two additional characterization cases bring the new tests to **9**.
- Focused native selection: **194/194** pass.
- `npm run verify:all`: exit **0**, **2,484 Node / 30 Rust** pass, no failures/cancellations/skips/ignored tests; lint, format, TypeScript/syntax and native compilation pass. Initial unsafe-finally lint warning fixed by removing redundant cleanup catch; no suppression added. Existing Rust dependency future-incompatibility notices remain.
- `EITRI_FROZEN_DOCKER_ACCEPTANCE=1 node --test test/integration/pi-native-repair.test.mjs`: exit **0**, **6/6** actual-Docker/synthetic-inference cases pass, preserving existing assertions and fixture capture.
- Logs/status: `.audit/native-testing-diagnosis/`. No real profile/credentials, sign-in, inference or private-case inspection.

## Limits / follow-up

The historical genuine failure's exact cause remains unproven. A finite stage identifies the active code boundary, not an authentication diagnosis. Hard process death/watchdog expiry can prevent reporting; a close-stage failure does not prove drainage. Successful live testing-assessment acceptance, M4 and production selection remain open. Another bounded genuine attempt requires separate explicit approval; no retry or credential repair follows this review.
