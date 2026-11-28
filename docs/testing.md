# Maintained tests and retired experiments

## What to run

- `npm run verify:all`: offline Node regressions, lint/format/type/syntax checks and Rust operator tests. Default tests must not use real credentials, hosted APIs, genuine inference or Docker.
- `npm test`: all maintained default Node tests (`test/*.test.ts`, `test/*.test.mjs` and the module folders `test/{validation,budget,containment}/**/*.test.ts`). Run a focused file with `node --test test/<name>.test.ts` (or `.mjs`). `test/architecture.test.ts` enforces module entry points and freezes the `src/` → `prototypes/`/`scripts/` references; see the [refactor plan](../tasks/plan.md).
- `npm run check:sdk`: offline SDK identity inventory only, not a compatibility verdict.
- `test/integration/`: separately enabled actual-Docker/application checks. Each file declares its required environment flags; never run the whole directory indiscriminately. These tests fail without opt-in rather than silently skipping.
- `npm run test:pi-login`: operator-present dedicated-profile login help. It is an operational command, not an automated test.
- `probe:pi-stream` and `test:pi-*` native/tool commands: explicitly bounded diagnostic harnesses. Default/help is effect-free; `--run` on live commands deliberately uses subscription inference and needs separate authorization. They do not enable production dispatch.
- `check:sentry`, `list:sentry`, `observe:sentry`: opt-in hosted diagnostics, not default tests. `probe:chromium` remains a separate containment diagnostic; its image build assets are also required by the maintained worker environment.

## Removed

| Retired path | Removed code/tests/commands | Reason / maintained replacement |
| --- | --- | --- |
| Direct Eitri OpenAI OAuth | `src/openai-credentials.ts`, OAuth characterization/login scripts, three `openai-*` test files and login preload; `probe:openai-oauth`, `test:openai-login` | The operator selected a dedicated Pi-managed profile instead. Keep `pi-profile`, `pi-login`, stream-auth and native Codex/profile/crash tests for the selected route. Do not preserve assertions that an abandoned SDK flow must remain broken. |
| Pi RPC feasibility | `prototypes/pi-runtime.mjs`, RPC test and child fixture; `probe:pi-runtime` | The selected design keeps Pi Durable as the only loop and uses stream-only inference. The maintained protocol/native suites cover that transport and lifecycle, not RPC prompting. |
| Early SDK feasibility | `prototypes/sdk-compatibility.mjs`; `probe:sdk` | Real controller/native tests now cover passive notes, guarded tool turns, persistence and recovery. Inventory remains available through `check:sdk`. |
| Throwaway frozen-COPY feasibility | `prototypes/frozen-browser-copy/` | Replaced by `WorkspaceStore.readFrozen`, `FrozenBrowserValidator` and maintained frozen-browser/controller/Docker tests. No production caller imports this instrument. |
| Source-as-data build blocker | `generated-build-boundary.test.mjs`, its opt-in integration test and `generated-build-probe.ts` | ADR 0006 explicitly accepts candidate code execution inside containment. The old worker/glob expression audit is historical evidence, not a current acceptance gate. Keep generated input-policy, contained-build/transfer/static-observer and journal/recovery tests. |

The five removed default test files passed **75 tests before deletion**; this is removal of obsolete contracts, not a fix for failing tests. The removed Docker audit is not newly rerun. Historical evidence and design documents remain, with retired entry points labeled. Git retains the removed implementation if historical reproduction is necessary. No actual credentials, case stores, artifacts, images or containers are deleted by this cleanup.

## Deliberately retained

Names such as `prototype`, `fixture` and `scripted` do not establish obsolescence. The current app still uses the scripted controller and protected fixture recipe while production wiring is pending. Some application modules import shared policy code from `prototypes/`.

Keep unique coverage of authentication/lease ownership, strict stream validation, cancellation/helper disposal, Stop/Pause/restart/budgets, Git/frozen-revision identity, one-use evidence, containment, cleanup/expiry and native UI behavior. Earlier bounded read/check/diagnosis harnesses also have distinct malformed-tool/result and transport tests; the larger testing-gate probe does not replace those assertions. These remain until the production route has equivalent coverage, not merely a successful happy-path demonstration.

## Cleanup verification

`npm run verify:all` exits 0 after removal: **2,550 Node / 36 Rust tests pass**, with no failures, cancellations, skips or ignored tests; lint, formatting, TypeScript/syntax and Rust compilation pass. This is exactly 75 fewer default Node tests than the preceding 2,625-test suite. Logs and the original documentation diff are retained under `.audit/test-cleanup/`. No Docker integration or live service is invoked in this cleanup.

Author review: remaining application/test/script imports and npm command targets do not reference the removed files; no surviving test assertion, threshold, runtime gate, dependency or lockfile is weakened. Production/shared containment and stream/auth/native modules are retained. Historical results are not rewritten as current acceptance; retired documents are labeled and setup/README instructions use the selected route. No independent-agent audit is claimed. Pre-existing planning/policy edits remain untouched.
