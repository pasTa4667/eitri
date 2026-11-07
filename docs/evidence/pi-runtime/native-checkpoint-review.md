# Real native Git checkpoint — five-axis author review

## Scope and verdict

Review the delta from `3524269` against the [approved contract](../../pi-native-checkpoint.md). **Approve this bounded checkpoint slice:** no unresolved Critical or Important code finding. Author self-review only, not an independent-agent/cross-model audit, general testing-gate acceptance or M4 acceptance.

## Five axes

| Axis | Review |
| --- | --- |
| Correctness | `src/controller.ts:1607` captures detached actual broker edit receipts, not callback claims. `:1816` requires one edit in the selected implementation/checkpoint action and rechecks authority. `src/native-checkpoint.ts:8` compares the live workspace checkpoint, freezes the candidate and reads Git-verified bytes before constructing provenance. `test/native-checkpoint.test.ts:160` independently hashes the loose Git commit and checks its tree/parent, then verifies durable reopen. Schema/stale-source/cancellation/revocation tests and repair-history negatives retain exact evidence binding. |
| Readability | `src/native-checkpoint.ts:47` isolates the small receipt contract. Explicit `workspace-checkpoint` names saved source, not test execution; the assessment explicitly says `checkpointSimulated: false` and `publicationReady: false`. No generic Git abstraction or second commit implementation. |
| Architecture | Existing workspace Git broker, serial controller admission and native publication transaction remain authoritative. The new callback marker cannot supply candidate or provenance. Native evidence adds one discriminated checkpoint variant, leaving old simulated receipts readable; browser executions still use their full retained execution verifier. Existing browser test guards now narrow by kind as well as simulation. No dependency, schema migration, new tool name, production dispatch or phase bypass. Large controller/native files gain only integration branches; checkpoint policy/verification lives in the focused new module. |
| Security | `src/controller.ts:2651` validates exact marker/configuration fields; the ordinary completed path still rejects callback-supplied non-simulated checks. Edits remain brokered, phase-fenced, action/deadline-controlled and copied before callback mutation. `src/native.ts:406` uses native-generated case/action/receipt IDs and checks authority throughout publication. Receipt schema validation runs on reopen. No model-supplied commands, patches, paths, credentials or raw worker data are added; real profile/auth logic is untouched. |
| Performance | One bounded candidate freeze/read through the existing size-, Git-output- and inventory-limited workspace store; no new model request, recipe, polling, subprocess protocol, retry, dependency install or relaxed deadline. Checkpoints carry bounded metadata and no artifacts, and remain subject to the existing case check-count cap. |

## Verification

- Admission RED: 2 failures / 4 passes; old parser cannot admit actual checkpoints. Repair-history RED rejects the real provenance shape.
- Focused initial integration selection: **189/189** passes. Later full verification includes both additional invalid-configuration/expired-action cases and the new helper/schema checks.
- `npm run verify:all`: **2,496 Node / 30 Rust**, exit **0**, no failures/cancellations/skips/ignored tests. Lint, formatting, type/syntax and native compilation pass. Existing Rust dependency future-incompatibility notices remain.
- Actual-Docker/synthetic-inference matrix: **5/6** initially; the testing success scenario fails closed during baseline execution, before the new checkpoint route. Synthetic journal: `infrastructure-failed/frozen-browser-check-failed`, no evidence, owned cleanup. Exact underlying cause is not established. A focused unchanged-source reproduction passes **1/1**, no skips. Other five passing scenarios are reused, not represented as a green full invocation.
- Original-fixture capture, real consumed receipts/history/PNG/source transfer, four Pause/reopen boundaries, final no-redispatch reopen, accounting and helper disposal stay asserted by the integration suite.
- Logs/status: `.audit/native-checkpoint/`. No genuine inference/profile/credential inspection at this review checkpoint.

## Findings / limits

- **Suggestion — `test/integration/pi-native-repair.test.mjs:34`:** separately investigate the intermittent baseline infrastructure failure if it recurs. Keep the failing journal and fail-closed outcome; do not loosen browser assertions or auto-retry a genuine attempt. The single focused synthetic reproduction passed unchanged, so no speculative worker-policy fix is included.
- The Git receipt records an actual brokered source checkpoint, not a test pass or complete correctness. Persisted receipt shape validation is not a cryptographic signature or arbitrary local-tampering defense.
- The separately authorized bounded genuine testing-assessment attempt is recorded below; stop without another attempt. No retries, sign-in/lease repair, previous private-case inspection, hosted mutation, publication, deployment or production enablement. The original historical testing failure remains undiagnosed.

## Live acceptance addendum

On clean `73f6f2a`, the single approved attempt **2026-11-07T18:58:16.695Z–19:00:12.474Z** exits **0**, **`native-testing-pass`**. Seven requests/six tools, one reviewed edit, two protected recipes, real non-simulated checkpoint provenance, persisted assessment with `checkpointSimulated: false`, four Pause/reopen boundaries, final no-redispatch reopen, accounting and disposal pass. All **259 executable identities** and original fixture capture match before/after; successful native directory mode is 0700 and its location remains private. [Finite evidence](native-checkpoint-actual.json) records the result without raw transcript, path, worker output, PNG or credentials.

**Approve bounded live checkpoint acceptance only**, not semantic judgment, full testing-gate acceptance, publication readiness or M4. No new Critical/Important finding. The initial synthetic baseline infrastructure failure remains a Suggestion/follow-up with unknown exact cause; the live success does not erase it. No independent-agent review is claimed. Stop; only documentation/evidence changes follow implementation and the verified attempt.
