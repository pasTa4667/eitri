# Five-axis review: bounded native reviewed repair on Pi 1.5.0

## Scope and verdict

Author review under `/skill:review`, not an independent-agent audit. Review the carried-forward draft from `3e41e36` and the operator's explicit installed-**1.5.0** compatibility decision against the [bounded contract](../../pi-native-repair.md). **No unresolved Critical or Important findings in the bounded implementation.** Implementation/full verification passes; the one approved genuine attempt is still pending. This is a scripted, reviewed managed-workspace repair, not arbitrary model-generated patches, production selection or M4 acceptance.

## Earlier blockers and corrections

The preceding draft correctly stopped at the 1.4.0 selected-source guard, before profile/helper/worker/edit effects. Its 12 fast tests passed but composition and full verification were incomplete. The operator now explicitly selects testing installed 1.5.0 instead of provisioning 1.4.0. No global tooling, project dependency/lockfile or auth logic changes.

- Compare cached published Pi AI 1.4.0 artifacts with installed 1.5.0. The four old executable/declaration hashes independently match the old manifest. Review all six changed selected files: two package metadata files, types, cost calculation, Codex error cleanup, and Responses tool argument parsing. The installed changelog's tool-schema break affects the harness's agent/tool layer, not the direct ModelRuntime stream seam; native tools remain Pi Durable 1.3.0. No TypeBox coercion is substituted for native admission.
- Pi 1.5.0 adds optional boolean `usage.cost.totalFromProvider`; preserve it with strict boolean validation at `prototypes/pi-stream-protocol.mjs:100–102`, rejecting other values and unknown fields. RED tests demonstrate the old version/shape refusal. No blanket field stripping or numeric coercion. Existing 1.3.0 messages without the flag remain valid.
- Responses now keeps incremental argument parsing outside content blocks; finished tool calls still require `output_item.done`. Review the new incremental parser and changed constrained-sampling functions and add both source identities to the manifest (25 selected files total). Existing event/correlation/terminal checks remain authoritative. The selected-source guard is retained, not bypassed; it is not a full transitive-installation attestation.
- Actual composition exposed a synthetic fixture bug: Codex's leading prompt is `body.instructions`, while `additional_tools` also carries role `developer` without content. Correct only the synthetic prompt extractor; no real runtime workaround or raw logging remains.
- The final restart intentionally increments the execution-fencing epoch. `prototypes/pi-native-repair.mjs:291–293` now requires exactly `+1` and exact equality of everything else, rather than incorrectly requiring an unchanged epoch. This preserves, rather than removes, restart-state assertions.

## Five axes

| Axis | Inspection and outcome |
| --- | --- |
| Correctness | `prototypes/pi-native-repair-policy.mjs:12` checks exact baseline size/digest/path and exact admitted candidate digest without mutating input. `:66` validates ordered, correlated six-result history, assessment versions/phases/evidence, fixed tool arguments, real baseline/candidate receipts versus explicitly simulated checkpoint, distinct revision/receipt identities and configuration binding before profile access. `prototypes/pi-native-live-child.mjs:225` checks exact tool name/arguments or the final tool-free receipt acknowledgement before successful terminal delivery. The orchestration verifies four Pause/reopen/Continue boundaries, source transfer digests, real receipt/history/PNG and final state/counters with no redispatch. Real Docker success and wrong-edit-call/wrong-ack rejection pass. |
| Readability | Repair policy and orchestration are separate small modules; the fixed seven-request sequence is explicit, not a configurable workflow engine. Reuse the existing read/check/result validation and launcher framing. The launcher has one additional bounded mode, not an unrelated refactor. |
| Architecture | Native SQLite remains the only transcript and controller admission owns phase/edit/check authority. The source broker edits only a managed revision; frozen baseline remains unchanged. Checkpoint accounting is explicitly simulated, while baseline/candidate worker evidence is real. The case remains implementation/Needs attention with a candidate; no invented testing-phase receipts or publication progression. |
| Security | Exact full selected manifests are checked by the existing reviewed-byte policy before editing (`prototypes/pi-native-repair.mjs:49–71`). Model output cannot choose paths, patch bytes, shell commands or recipe inputs. Credentials stay in sole-request profile helpers with clean allowlisted environments; helpers drain before success. The generated successful store path alone is printed, never model prose, raw worker output, PNG or credentials. Negative history, tool, acknowledgement and launcher tests fail closed. No containment, permissions, auth or production-policy changes. |
| Performance | Seven requests/six fixed native tools, two bounded worker recipes, no retries or second loop. Four-minute allowance, 235-second harness deadline, 240-second child watchdog and 245-second launcher ceiling are separate fixed probe limits; existing 60-second action limits remain. Source/IPC/JSON bounds and one execution slot remain. Real-Docker composition completes within its ceilings; no speculative optimization or dependency is added. |

## Verification

Logs are under `.audit/native-repair/` (private/local, not committed).

- Historical initial RED: missing repair-policy module. Historical draft's 12 new fast tests pass; source-drift blocked its runtime checks.
- Compatibility RED: `sdk-red.txt` shows both old version and optional-cost rejection. GREEN stream/snapshot/live/repair selection: **70/70**, no failures/skips/cancellations (`sdk-green.txt`).
- Repair launcher RED: missing repair-mode synthetic launcher support. Final **30 repair fast tests pass**, including all six history results, twelve later-history corruptions, five success/failure launcher protocols and exact opt-in (`fast-green.txt`).
- Actual-Docker/synthetic-inference composition: **3/3 passing**, no skips/cancellations (`docker-green.txt`, `docker-green.exit` = 0). Success executes both protected recipes and the single managed edit; bad edit-call stops before editing; bad final acknowledgement retains the candidate but does not gain a successful terminal. Helpers are reaped, homes removed, counters preserved and original fixture capture unchanged.
- `npm run verify:all`: **exit 0**, **2,441 Node and 30 Rust tests passing**, no failures, cancelled/skipped Node tests or ignored Rust tests. Lint, formatting, TypeScript/syntax and native compilation checks pass (`verify-all.txt`, `verify-all.exit`). Existing Rust dependency future-incompatibility notices remain; no quality checks are suppressed.

## Limits and live gate

The model requests the exact pre-reviewed patch/checkpoint; it does not synthesize a fix. The protected existing regression/unit/build/browser recipe validates this controlled profile-name candidate, not arbitrary application correctness. Entire case simulation metadata and the checkpoint's simulated status remain explicit. Private temporary-store retention is not production durability. No original-checkout edit, hosted mutation, publication, deployment, production enablement or M4 acceptance is authorized. Run the already-approved single genuine attempt only after committing the verified implementation, then stop without retry or automatic login.
