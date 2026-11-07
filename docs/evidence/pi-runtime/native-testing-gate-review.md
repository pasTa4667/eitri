# Five-axis author review — bounded native testing gate

Scope: [approved contract](../../pi-native-testing-gate.md). Review covers the working diff from `c8b046b`; this is an author review, not an independent-agent/cross-model audit. The single genuine attempt is not yet spent at this checkpoint.

## Findings

No unresolved **Critical** or **Important** implementation finding in this bounded contract. No additional Suggestion is required for this slice.

| Axis | Review and evidence |
| --- | --- |
| Correctness | `src/testing-gate.ts:5` requires exactly three passing real receipts, distinct receipt/action identities, matching case/configuration, baseline reproduction, candidate pass, checkpoint parent and frozen candidate manifest. It admits only the already protected `fixture-profile-v1` combined recipe, not generic browser/screenshot coverage. `src/native.ts:628` re-admits retained full executions and verifies PNG bytes before deriving coverage. Predicate and native corruption tests cover refusals; real-Docker composition verifies both assessments and final parking/reopen. |
| Readability | The coverage predicate is a small focused module; native storage remains in NativeCase and lifecycle/policy remains in the controller. Existing repair/testing modes retain their prior behavior. Launcher additions follow its existing explicit mode/result/progress contracts; no generic planner/config framework is introduced. |
| Architecture | `src/controller.ts:1997` prepares evidence asynchronously, then retains the existing authenticated action, current phase/version/candidate, allowance and pause checks inside its mutation transaction. A real combined recipe supplies coverage without invented check IDs or simulated per-kind evidence. Successful real testing parks at publication/Needs attention before another model dispatch; scripted legacy checks retain their existing path. No schema, dependency or worker-policy change. |
| Security | `prototypes/pi-native-repair-policy.mjs:77` bounds and correlates the fixed history before profile access; requests seven/eight can only submit the prescribed current assessments. `prototypes/pi-native-live-child.mjs:78` advertises only that next tool and validates its exact arguments before successful terminal delivery. Model claims never supply suite authority; strict report/PNG admission remains the trust boundary. The launcher retains exact opt-in, clean environments, finite diagnostics, frame bounds and private-store behavior. No credentials, raw model/worker output, PNG or private path enters committed evidence. |
| Performance | Work remains bounded by existing case/execution/frame limits, eight requests/eight fixed tools, two recipes and unchanged action/helper/240-second active ceilings. Native metadata is revalidated rather than cached across authority boundaries; this adds bounded reads of the small retained suite. No new worker run, install, polling loop, retry or unbounded fetch is added. The standalone actual-Docker/synthetic gate success took about 87 seconds; this is not a performance SLA or production load claim. |

## Verification checkpoint

- RED/GREEN predicate: missing-module RED; 14 passing checks including thirteen negative bindings.
- Policy RED/GREEN: prior acknowledgement fails the new assessment expectation; current two-step assessment history passes.
- Launcher RED/GREEN: exact gate mode and terminal/progress/store handling, including private/late/nonzero/diagnostic-success refusals.
- Native admission: synthetic-click does not acquire suite coverage; retained-PNG tampering is rejected after reopen.
- Focused verification: **242 passed**, no failures/cancellations/skips.
- Actual-Docker/synthetic-inference new gate case: **1/1 passed**, real reports/PNGs/Git source, two saved assessments, publication parking, four Pause/reopen/Continue boundaries, final no-redispatch reopen, accounting and disposal.
- Initial broader actual-Docker/synthetic matrix: **6/7 passed**, with the existing `bad-ack` case stopped in its baseline callback (`infrastructure-failed/frozen-browser-check-failed`, no behavioral evidence, owned cleanup). Inspect only that generated synthetic store. A focused unchanged-source reproduction passes **1/1**, reaching the expected `result-validation` rejection. All seven scenarios have passing observations; this is **not** a green full matrix invocation. The standalone new gate success and matrix gate success both pass.
- Initial concurrent full verification: **2,519 Node passed, one cancelled** by the unchanged 30-second timeout in the existing worker-acceptance diagnostic test, exit 1; later Rust steps were not run. A focused unchanged-source reproduction passes **1/1** in about 11 seconds. No threshold/assertion change. Final full `npm run verify:all`, without the Docker matrix alongside it, exits **0**: **2,520 Node / 30 Rust passed**, no failures/cancellations/skips/ignored tests; lint, formatting, type/syntax checks and native compilation pass. Existing Rust dependency future-incompatibility notices remain. Exact causes of the initial timeout and infrastructure intermittency remain unproven.

## Limits

The repair, reason and tool sequence remain prescribed; model semantic correctness and complete coverage are not certified. The original checkout is untouched. Native case-level scripted disclosure remains. Only this reviewed fixture suite gains real combined coverage; no arbitrary source/command/recipe, production selection, hosted mutation, publication or deployment is enabled. Successful-store retention is private temporary storage, not a production retention guarantee. Historical baseline infrastructure intermittency and the earlier genuine testing failure remain undiagnosed. Stop after the approved single attempt regardless of result; M4 remains open.
