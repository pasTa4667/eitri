# Five-axis author review: bounded native testing assessment

## Scope

Review the change from `5b70a22` against the operator-approved [testing-assessment contract](../../pi-native-testing.md). This is an author review, not an independent-agent or cross-model audit. No existing acceptance/containment/authentication gate is waived.

## Findings

No unresolved Critical or Important source finding within this bounded scope.

- **Correctness:** `prototypes/pi-native-testing.mjs:6` derives assessment identity only after the complete ordered repair history passes the existing policy, including non-simulated baseline/candidate metadata shape and matching candidate/configuration. That pure helper checks consistency, not receipt authenticity; executed evidence is checked separately by the harness. `:30` checks exact keys, all evidence bindings, UTF-8 sizes, bounded text/limitations and fixed assessment-only/simulation/publication fields. `prototypes/pi-native-live-child.mjs:101` derives evidence before profile access and `:252` refuses invalid text or any final tool call before delivering successful terminal output. `prototypes/pi-native-repair.mjs:295` revalidates the saved native text against actual case/check projections; unchanged real history/PNG/source-transfer verification and final reopen equality remain required. Model prose is not certified correct.
- **Readability:** the small assessment module owns schema/prompt/evidence policy. The existing repair harness supplies execution, persistence, budgets and pauses instead of a duplicate workflow. Launcher changes follow existing explicit opt-in modes; no generic planner or schema framework is added.
- **Architecture:** no production controller, schema, native tool, worker policy or dependency change. Both modes retain the fixed six-tool sequence; only the new mode's seventh, tool-free response changes. Existing repair still requires exact receipt acknowledgement. Testing assessment is native transcript data, not a fabricated controller phase-completion assessment or fabricated unit/build/regression receipts.
- **Security:** source/tool text remains untrusted. The new mode cannot supply paths, patch bytes or commands; only the previously reviewed managed-source edit is available. The exact final schema requires simulated-checkpoint disclosure and `publicationReady: false`. Existing source guard, dedicated-profile ownership, isolated helper environment, sanitized launcher protocol and private-store retention remain unchanged. No new auth flow or credential handling. Invalid outputs cannot obtain successful terminal acceptance; partial streamed progress may still be retained as aborted under existing native recovery semantics.
- **Performance:** fixed seven-request ceiling, existing 240-second active allowance and 60-second actions remain. Only final assessment output gets a 1,600-token ceiling; JSON is capped at 16 KiB with bounded strings/arrays. No new network loop, retry, worker recipe or unbounded fetch.

## Verification

- RED: fast tests fail on the missing assessment module. An actual-Docker/synthetic-inference RED reaches request seven but rejects the old UUID-only fixture output at `result-validation`; this is a missing synthetic assessment response, not an auth failure.
- GREEN: **64 repair/assessment fast tests**, including 34 additions, and **204 focused native/live/read/check/workflow/diagnosis/repair tests** pass, no failures/cancellations/skips. Exact opt-in/help and five launcher success/refusal cases run in both modes with ambient secret/Docker override stripping intact.
- Actual-Docker/synthetic-inference: **6/6 pass**, no failures/cancellations/skips. Existing repair success/wrong-edit/wrong-ack plus testing success/stale-candidate/extra-tool paths. The successful assessment is read from private SQLite after harness closure and checked for exact evidence binding/Unicode preservation/private permissions. Invalid final outputs have no successful stopped assistant. All helpers are reaped and homes removed; original fixture capture, ownership, counters and parked implementation phase are checked.
- Full `npm run verify:all` exits **0**: **2,475 Node and 30 Rust tests pass**, zero failures/cancellations/skipped Node tests or ignored Rust tests. Lint, formatting, TypeScript/syntax and native compilation pass. Existing Rust dependency future-incompatibility notices remain. All **255 executable/dependency/test identities** are unchanged through composition and full verification. The single genuine attempt remains unspent at the implementation checkpoint.

## Verdict

**Approve the bounded implementation; live acceptance remains incomplete.** No unresolved Critical/Important source finding in the reviewed change. The separately recorded genuine attempt below is not successful live acceptance.

## Genuine attempt review

**Important — live integration acceptance blocker:** `docs/evidence/pi-runtime/native-testing-actual.json` records exit **1** on clean `96e5d65`, **2026-11-07T17:24:07.817Z–17:24:41.053Z**. Three model-invocation markers and one fixed-read completion marker precede a generic `sign-in-required`; no baseline-receipt completion, assessment success or specific failure stage is verified. The cause/worker outcome is unproven, not diagnosed as OAuth rejection or attributed to the new schema. **Recommendation:** separately authorize local diagnosis before another genuine attempt; do not retry or repair auth under this completed slice.

The runner itself exits 0 because it successfully records the failed command, **not** because the command passes. All 255 source identities and original fixture capture match. No success-only store path is reported; that is not proof that failed private data was removed. No private-case/profile inspection follows. Existing offline proof remains green, while successful live testing assessment and M4 stay open. Only documentation/evidence changes follow; no redundant executable checks or further inference are run.

Raw outputs remain under `.audit/native-testing/`. No raw model text, private paths, worker output, screenshots or credentials are exported here. Successful assessment persistence is not semantic testing judgment, full testing-gate acceptance, publication readiness, production selection or M4 acceptance.
