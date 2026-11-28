# R4 — generated-candidate isolation design and first slice

## Current generated-change policy and next step

[ADR 0006](adr/0006-contained-execution-and-human-review.md) replaces the deep project tamper-proofing requirements below. Candidate code/configuration may execute inside the contained build worker; project test/build/config changes are reviewable PR changes. R4c2's source-evaluation finding remains valid but its source-as-data remedy gate is retired by operator decision, not fixed by code. Exhaustive separate-subject replication of every project assertion is no longer required. Keep containment, separate external acceptance checks, immutable revision inputs, truthful evidence and manual merge.

**Next bounded slice:** revise generated-input byte-policy admission/tests for source, test and project/build configuration deltas without enabling execution. Then prove contained build/handoff, external observations and owned Stop/crash/deadline/cleanup before versioned generated admission. R4 remains pending; the current production/scripted gates have not changed.

The stage table, old task checklist and reviews below record the earlier design and probe results. Use ADR 0006 for current requirements; do not resume the retired build-remedy gate or mark its security hypothesis as passing.

## Current Pi compatibility policy

The [test-based Pi policy](pi-version-policy.md) supersedes the historical Pi 1.5.0/1.5.2 source-guard blocker recorded below. Newer Pi versions are allowed when tests pass; worker/dependency-image identities remain unchanged. The later ADR 0006 separately retires R4c2's source-as-data requirement. Historical failed runs below are not rewritten as passing results.

## Historical authorization and implementation status

The operator authorizes an isolation design **and the implementation slice immediately following it**, not a stop after documentation. Split R4 under the build plan's small-increment rule:

- [x] **R4a — design:** select authority boundaries and define their falsifiable acceptance tests (this document).
- [x] **R4b — byte-policy preflight:** implement/test the R3 inventory, editable-path and delta limits against literal bytes, without enabling execution (this change).
- [ ] **R4c — isolated execution feasibility:** demonstrate the staged worker boundaries and bounded transfer/lifecycle below with actual Docker adversarial probes; keep generated dispatch closed.
  - [x] **R4c1 — bounded artifact handoff:** implement a data-only streaming receiver and actual-Docker live-tmpfs/failure/cleanup tests. See the contract and limits below.
  - [ ] **R4c2 — build provenance (blocked):** the [targeted audit and actual-Docker probes](#r4c2--build-provenance-blocker) are implemented; the pinned worker-options transform executes candidate expressions in builder Node authority. Source-as-data building/authoritative handoff is not established. Stop for a separately reviewed build-path mechanism; keep admission closed.
  - [ ] **R4c3 — stage authority/lifecycle feasibility:** demonstrate separate subject/observer authority, sequential aggregate budgeting, durable multi-stage ownership and crash/Stop/deadline/OOM reconciliation before R4d.
- [ ] **R4d — independent observations and admission:** implement the complete protected-obligation mapping, new versioned recipe/receipts and generated execution only after R4c and the complete R3/R4 verification pass.

R4 as a whole remains pending. The current exact-byte `applicationVariant` gate and legacy evidence parser stay unchanged. A successful R4b inspection is **input-policy data, not execution permission, a validation verdict or a worker receipt**. No R9 testing-gate generalization is included. No new image/dependency pin, daemon setting, privilege, network route or resource ceiling is approved by this document.

## Threat and assets

The candidate controls every admitted source/test byte, including imports, top-level effects, test-framework mutation, fake JSON, process exits, signals, descendants and file contents. It does not control the selected repository/baseline, recipes, expected observations, Docker argv, protected regressions or evidence identity. Protect the original checkout, controller/profile/credentials, evaluator definitions/results and one-use case/action/revision accounting. Host/kernel/daemon compromise remains an inherited containment risk, not something an assertion parser fixes.

**Decision:** use disposable, separately owned container authority domains, not same-UID writable copies or a shared Node test runtime. No candidate Node process ever shares the authoritative observer's PID, mount, IPC or network namespace, report files, descriptors, dependencies or JavaScript runtime. A distinct UID alone, read-only test files, post-run rehashing, a candidate-visible nonce and a signed candidate report are all insufficient.

This is a design selection, **not a claim that these domains already exist or that the installed worker can meet all obligations**. R4c must disprove the assumptions below before enabling anything. If it requires a new permission, unsupported engine feature, weaker test obligation or larger budget, report that change for approval instead of silently changing the contract.

## Stages and authority

All stages use the same controller-selected frozen revision and reviewed baseline inventory. Run sequentially within the original admitted-action deadline; do not multiply the existing resource allowance by running unrestricted sibling containers. No model-supplied executable, shell, argv, environment, path or package installation.

| Stage | Inputs / allowed work | Authoritative result |
| --- | --- | --- |
| Preflight | R3's exact 28-file baseline plus its allowed delta, read through `WorkspaceStore.readFrozen`; hash actual bytes and check the entire inventory. | Only a versioned byte-policy inspection. Current action/case/repository/epoch authority must still be checked at dispatch. |
| Unit diagnostics | Fresh offline candidate container, immutable pinned dependencies/recipes, preserved original tests plus protected regressions and at most four supplemental tests. | Externally observed process status/deadline. All inner unit JSON/counts/witnesses are **untrusted diagnostics**, even when the protected file hashes match. A diagnostic green cannot establish a pass. |
| Independent unit observations | A trusted observer owns every input, expected result and assertion; a separate disposable subject container imports the selected candidate module and answers a fixed, bounded value protocol. The host only relays inert frames; neither side gets the other's namespaces or a Docker socket. Subject responses are values to be checked, never verdicts/test identities/commands. | Observer-owned named assertions over independently chosen inputs/results. Exceptions, non-JSON values and exact error contracts require explicit encodings; no implicit coercion or success fallback. |
| Build | Fresh build-only container from the same frozen bytes, protected configuration and pinned Vite/plugins. Never run candidate tests, setup scripts or candidate-controlled Node entrypoints in this stage. | Build provenance is conditional on proving the fixed pipeline transforms source as data rather than executing candidate modules in its Node authority domain. See build prerequisite below. |
| Browser | Fresh trusted observer image with the frozen built artifact as **static data**. Fixed inert static server, not candidate Vite configuration/preview code. Playwright expectations/reporter run outside the page; candidate JavaScript runs only in sandboxed Chromium renderers. No Node integration, page-to-host bridge, executable template, dynamic test import or writable observer assets. | Independently inventoried built bytes, served-response comparison, all protected browser assertions/control outcomes, actual PNG, sandbox evidence and teardown. A page console message, DOM-embedded report or `evaluate` returning `passed` has no authority. |

### Complete protected-obligation mapping is mandatory

Keep executing the complete existing unit suite without skips/retries/reduced expectations, but do not mislabel its in-process assertions as independent. Before R4d, enumerate **every** original/protected assertion and its independent equivalent, with the same named inputs, observable expected values and failure semantics. Pure function behavior uses subject/observer messages; React/DOM/event behavior needs externally owned browser assertions, not an assertion library imported into the candidate runtime. Preserve the nine existing browser obligations **in addition** to any added component-level equivalents and the selected target/control regressions.

An unmapped assertion blocks admission; a diagnostic count cannot fill the gap. Unsupported imports, value types, side effects or UI observations park for review. This is finite test coverage, not proof of general correctness or resistance to a program intentionally matching known test inputs. Generated tests remain supplemental only. Baseline and candidate run the same recipe independently; baseline must fail the selected target with mandatory controls retained, candidate must pass all independent obligations. Do not infer the expected outcome from a scripted patch hash or a model's assessment.

### Build prerequisite: source-to-artifact provenance

Separating an arbitrary builder and trusting its stdout is **not** enough: malicious source could otherwise substitute an unrelated green bundle. R4c must audit the fixed build import/config/plugin path and demonstrate that no admitted source/test is executed as Node code in that build-only domain. Inspect dependency config discovery, dynamic imports, compiler plugins, import/glob/file access, executable transforms and lifecycle hooks. Immutable manifests alone do not establish this property. Where the pipeline cannot establish it, R4d stays blocked pending a separately reviewed mechanism; do not substitute a candidate's claimed build exit or silently accept a source/artifact mismatch.

The trusted recipe invokes the pinned tool with fixed argv and records the externally observed container exit and exact source/configuration/dependency identities. New output is inventoried after producer termination or a proven immutable handoff. No claim that ordinary matching hashes establish a faithful build without this prerequisite.

## Transfer and lifecycle contract

- Preserve the current non-root/read-only-root, no mounts/socket/secrets/general network, dropped capabilities, no-new-privileges, seccomp and sandbox policy. Use private namespaces, no shared PID/IPC/network options and no exposed ports. The observer's static HTTP server is loopback-only within its own container. Subject communication is bounded stdin/stdout relayed by trusted host orchestration, not a new network.
- Preserve the aggregate ceilings: 4 GiB memory/no extra swap, two CPUs, 256 tasks, 256 MiB scratch and 256 MiB shared memory. At most one executing stage at a time. A suspended observer must not quietly add another full resource allowance; trusted assertion scheduling can run in controller-owned code using inert typed values, without importing candidate code on the host. Prototype the exact schedule before selecting final argv.
- Preserve the 55-second/192-KiB application execution envelope and existing outer deadline; all stage work, transport and Docker command latency consumes that allowance. Independent obligations that cannot finish within it are a blocker, not permission to extend it. No hidden retries or renewed timeouts. Output/artifact limits stay within existing COPY/evidence reservations; encode any larger byte transfer separately from the small control/report channel and account for it explicitly.
- Each stage gets a durable intent before Docker acquisition, labels binding owner/run/stage/configuration, inspected IDs, exit/OOM status, and owned cleanup before the next stage. Extend the journal for multiple stage resources explicitly; never overload a single legacy image/container field. Reopen reconciles every recorded/uncertain stage and transfer before redispatch. Missing labels, orphan uncertainty, overflow, timeout, abnormal exit, incomplete observations or cleanup block passing evidence.
- A stopped container's tmpfs must **not** be assumed exportable. Docker documents `cp` limitations for `/tmp` tmpfs. R4c must select/prove a bounded handoff compatible with the existing scratch policy: stream artifacts as inert bytes while the producer is alive, then reap the entire producer and freeze the captured bytes before observation. Do not add writable host mounts, run an unbounded `docker exec tar`, or extract raw candidate archives on the host as a workaround. A killed/failed/unfinished producer cannot complete the handoff.
- The host handles candidate data as bounded buffers only: strict framing, unique ASCII relative paths, finite counts/depth/size, recomputed hashes, regular-file-only representations, no links/devices/sparse files/archive extensions, no execution or import. Rebuild a canonical COPY-only context from validated bytes; never forward raw tar headers, ownership or modes. Reject malformed, duplicate, trailing, partial and over-limit data. A valid frame conveys artifact/value data, not authenticity of a check.
- New actions and each new external stage obey global Stop/current authority. Already-admitted bounded cleanup/reconciliation may finish. Baseline/checkpoint/candidate lineage, case/action/epoch, configuration and owned resources bind final independent observations and one-use native receipts. Old scripted journals remain historical and are never relabeled generated. New configuration/recipe digest only after all implementation gates pass.

## R4b implementation contract

`src/generated-candidate-policy.ts` consumes detached `BaselineFile` bytes, the same representation returned by `WorkspaceStore.readFrozen`. It does not accept caller-supplied hashes, an alternate baseline or policy overrides. The baseline is the reviewed `installed-inputs.json`, copied privately at module initialization. Metadata/regular-file/Git/frozen-identity verification remains the workspace reader's responsibility, not an invented property of byte arrays.

Enforce exactly R3's seven editable existing paths and new `src/regression/generated-<slug>.test.js[x]` paths; all baseline files remain present, every other baseline hash/size stays exact, no other additions, duplicates or aliases. Apply the stricter of workspace bounds and eight delta files / four new tests / 64 KiB each / 256 KiB delta total, counting raw bytes. Return sorted descriptors and changed/new path lists tagged **input-policy-only**, never `passed`, acceptance IDs or execution authority. Raw malicious JS is only hashed as data; no syntax check, import or shell.

`inspectGeneratedCandidateManifest` is the descriptor-comparison seam; it does not authenticate supplied hashes. `inspectGeneratedCandidateInput` recomputes descriptors from actual bytes and applies that same comparison. Both return detached, non-authoritative data. Default offline tests use the real pinned baseline descriptors and independently authored delta bytes, reject every protected input/removal/path alias, exercise exact limit edges including UTF-8 byte counts, reject descriptor forgery/malformed data, and show successful inspection still fails the current scripted gate. Synthetic full-byte inputs cannot impersonate the reviewed baseline. No default-suite Docker/live calls.

The opt-in `test/integration/generated-candidate-policy.test.ts` reads the actual pinned 28-file application as data, provisions real temporary managed Git, freezes baseline and independently authored candidate/new-test revisions, checks protected-byte refusal and foreign frozen-identity refusal, then reopens the store and rechecks the exact earlier candidate. A malicious `process.exit` source payload is only hashed, never executed. Original capture identity must remain unchanged. Run explicitly with `EITRI_GENERATED_INPUT_ACCEPTANCE=1 EITRI_APPLICATION_FIXTURE_DIRECTORY=/absolute/reviewed/fixture node --test test/integration/generated-candidate-policy.test.ts`; missing flags fail, not skip. No Docker, inferred validation success or dependency install. Existing workspace tests cover regular-file metadata and corruption; integration of this new policy with worker dispatch is reserved for R4d.

## R4c1 — bounded artifact handoff

`src/generated-artifact-transfer.ts` implements only the receiving half of a byte protocol; it has no Docker, filesystem, model or controller authority. A frame is the exact ASCII JSON text `{"path":"assets/index.js","size":123}` plus LF, exactly `size` raw bytes, then LF. The nonempty stream ends with the exact text `{"end":true}` plus LF and EOF. Canonical serialization rejects extra/duplicate/reordered fields, whitespace variants, links/modes/ownership/claimed hashes and verdict metadata. Payload bytes can contain any binary data, including fake reports or executable text, without interpretation.

`GeneratedArtifactReceiver.push` copies bounded chunks into owned buffers; `finish` returns sorted paths, sizes, recomputed SHA-256 and raw bytes tagged **artifact-data-only**, once. Reject any truncated/trailing/duplicate/malformed stream, unsafe/non-ASCII path, case alias in any path component, file/directory collision, excessive count/depth/size, or reuse after failure/finish. Limits mirror the existing fresh-build inventory: 128 files, eight path components, 8 MiB/file and 32 MiB total; additionally cap paths at 240 ASCII bytes and headers at 512 bytes. The maximum wire budget is 32 MiB + 66,177 bytes framing allowance. Hash/copy bodies in linear byte work, without repeated whole-stream concatenation; prefix comparisons are bounded by 128 files/eight components.

This is a proposed **artifact data channel**, not an enlargement of the existing 192 KiB application diagnostics/control channel. Its eventual worker integration must explicitly reserve/account this transfer and a canonical COPY-only context within existing context/evidence quotas; R4c1 does not connect a 32 MiB stream to the legacy worker stdout parser. No raw tar, extraction, filesystem write, source import, build, static server, observer or executable admission is implemented here. Metadata/source-to-build provenance is still unproven: a syntactically valid stream can contain a wholly unrelated green bundle. Bytes, even with matching hashes, never certify a check.

The opt-in test uses the existing pinned base image and reviewed engine/seccomp, non-root/read-only-root, network none, no host mounts/socket, dropped capabilities/no-new-privileges, private IPC and unchanged CPU/memory/tasks/tmpfs/shm ceilings. Eight sequential synthetic producers share one 55-second run envelope: a valid live-tmpfs export, traversal, case duplicate, link metadata, oversize declaration, truncation, full valid framing followed by nonzero process exit, and full framing followed by a still-running producer. The last deliberately uses a shorter one-second negative deadline. The test checks external container exit/OOM state, removes only label-owned resources and only then calls `finish`; negative tests require their specific failure reason. It verifies no containers remain for that owner. A complete stream from a failed/live producer is not returned as a usable handoff. These are test-owned resources/cleanup, **not a durable stage journal, descendant/observer-isolation proof or crash-reopen implementation**.

Run explicitly:

```sh
EITRI_GENERATED_TRANSFER_DOCKER=1 node --test test/integration/generated-artifact-transfer.test.ts
```

Missing opt-in fails rather than skipping. Default tests never invoke Docker. Neither the receiver nor the synthetic producer touches the demonstration checkout. [Docker's tmpfs documentation](https://docs.docker.com/engine/storage/tmpfs/) confirms that tmpfs disappears when its container stops and counts against its memory limit; the successful live-stream probe demonstrates the selected transfer mechanism, not all R4c feasibility requirements.

### Five-axis review of R4c1

- **Correctness:** `src/generated-artifact-transfer.ts:41` owns strict framing and `:90` copies raw bytes; default tests cover every split/truncation, exact byte bounds, detached buffers and permanently closed errors. Review found parent-directory case aliases were initially admitted (`assets/a.js` / `Assets/b.js`); a new RED reproduces the missing refusal, and prefix spelling checks fix it without weakening the path contract. The opt-in test requires intended rejection reasons rather than any incidental infrastructure error.
- **Readability:** one finite receiver, two operations and explicit data-only output; no configurable protocol/policy framework or dependency.
- **Architecture:** no production import/dispatch/receipt changes. `scripts/profile-reconciliation/engine.d.mts` supplies the existing reviewed helper's actual type contract rather than an `any` suppression or duplicate seccomp implementation. Full R4c and R4d remain pending.
- **Security:** all bytes remain inert, headers cannot request links/permissions/extraction, hashes are recomputed, and full valid framing alone cannot establish producer success. Docker tests use the existing pin/policy and owner-scoped removal. Durable stage ownership, separate observer namespaces, build fidelity, Stop/crash/descendant attacks and COPY reconstruction are still acceptance blockers, not findings dismissed by these tests.
- **Performance:** bounded preallocation and linear body copying/hashing; small path-prefix checks have fixed count/depth ceilings. Artifact bytes and diagnostic stderr have separate bounds in the opt-in transport. This helper does not change the controller hot path or existing execution/resource thresholds.

**Important existing verification blocker:** `test/pi-stream.test.mjs:12` / `prototypes/pi-stream.mjs:30` reject the installed global Pi 1.5.2 against the reviewed 1.5.0 source hashes. The guard/manifest/test are unchanged from HEAD, and the isolated guard failure reproduces before transport. Full verification records 2,398 passes, 125 failures and 22 cancellations; individual downstream failures are not all diagnosed. Restore the reviewed runtime or obtain a separate upgrade review, then repeat full acceptance. Do not update pins or weaken guards to make this transfer slice green.

**Author-review verdict:** accept this bounded data-transfer implementation with no unresolved Critical/Important issue introduced, but **do not accept full regression readiness**. Focused checks pass 16/16, the actual-Docker test passes all eight intended cases, and separate native lint/format/build and 36 Rust tests pass. This is the requested five-axis `/skill:review`, not an independent-agent or cross-model audit. Full verification and precise outcomes are recorded in the work log; full R4c/generated execution is not accepted.

## R4c2 — build provenance blocker

**Audit/probe increment complete; R4c2 acceptance fails.** No trusted generated builder or artifact export is enabled. The next prerequisite is a separately reviewed build-path remedy, not R4c3/R4d or production wiring. This is a build/evidence-boundary failure inside the approved container, not a demonstrated container escape or a new vulnerability in exact-byte scripted admission.

### Targeted pinned-pipeline audit

Inspect the actual application's immutable `vite.config.js`: it imports `defineConfig` from `vitest/config` and `react()` from `@vitejs/plugin-react`, enables sourcemaps and defines unit-test setup/include settings. The pinned image is the existing `eitri-application-dependencies:v1`, ID `sha256:cde9827f782cbcd81a74ccefa4c5fef521546724c83ca7da2da8dcdc5c408a5f`. Its locked stack includes Vite **8.3.4**, React plugin **6.1.2**, Vitest **5.0.5** and Rolldown **1.2.14**. No package/image pin is refreshed.

The audit follows config loading, React transforms/compiler discovery, PostCSS config discovery, glob transforms and worker-option evaluation. It is targeted, **not a comprehensive dependency/security audit**: the following counterexample already disproves the prerequisite.

- In pinned `node_modules/vite/dist/node/chunks/node.js:3017–3022`, `evalValue(rawValue)` constructs a `new Function` around its input. Local bindings shadow `console`, `exports`, `global`, `module`, `process` and `require`; they are not a security boundary against constructor access.
- At `:33906–33918`, `parseWorkerOptions(rawOpts, ...)` calls `evalValue` **before** its AST fallback. At `:33920–33933`, source text following `new Worker(new URL(..., import.meta.url), ...)` supplies those options. An object property IIFE can recover the builder's `process` via `({}).constructor.constructor('return process')()`, obtain `node:fs` and write a marker to the builder's scratch directory during compilation. Returning `'module'` then permits the build to finish with exit zero.
- The protected React plugin's default path configures Oxc JSX transforms; its optional compiler import is config-controlled and disabled here. `vitest/dist/config.js` exports `defineConfig` without importing candidate tests. Those observations do not rescue the independent worker-options evaluation path.
- PostCSS discovery and config loading are also executable paths, not implicitly inert parsing. The protected inventory prevents new configuration files; the probe explicitly selects the protected config with the native loader, disables env-file loading and uses only tmpfs cache/output. Even this narrowed invocation fails the worker-options boundary. Changing config loaders alone is not a remedy.
- The same Vite chunk contains a glob-options `evalValue` call at `:27728`. **Do not infer it is reached by this build:** the included glob probe produces no marker. Ordinary top-level source likewise remains unexecuted in the tested fixture. Neither negative observation proves general non-execution.

The opt-in test checks six audited dependency-file SHA-256 identities *inside the pinned image* before building (`test/integration/generated-build-boundary.test.ts:51–60`), as well as every frozen input's raw size/hash and read-only regular-file metadata. The image identity binds the dependency closure; the six source hashes locate this audit, not an assertion that only six files execute.

Official documentation consulted: [Vite config loading](https://vite.dev/config/#config-loading) documents that configuration is executable and supports the native loader; [PostCSS options](https://vite.dev/config/shared-options#css-postcss) describe config search and inline-config behavior; [glob/worker features](https://vite.dev/guide/features#glob-import) describe build-time transforms. These are API context, **not security guarantees**. The pinned source and actual-Docker counterexample govern this result; current documentation is not a replacement dependency pin.

### Reproduction, results and limits

```sh
EITRI_GENERATED_BUILD_DOCKER=1 \\
EITRI_APPLICATION_FIXTURE_DIRECTORY=/absolute/reviewed/fixture \\
node --test test/integration/generated-build-boundary.test.ts
```

Missing opt-in/input fails, never skips. Default tests use descriptor/data fixtures only and never invoke Docker, read the installed demonstration checkout, or evaluate generated code.

The actual test provisions temporary real managed Git from the reviewed 28-file capture, checkpoints an independently authored optional-chaining repair and new supplemental test, freezes each of three source variants and reads the exact frozen bytes through `WorkspaceStore.readFrozen`. A COPY-only context gives each variant a fresh, sequential container; no candidate source is imported on the host and no `RUN`, install or candidate-supplied command is used. The added supplemental test throws if executed; it is not a passing regression assertion or test-suite evidence.

| Variant | Observed result | Interpretation |
| --- | --- | --- |
| Ordinary top-level Node-only throw | Build exits 0, no marker | This fixture's ordinary module body is transformed, not executed in Node. |
| Glob options with marker expression | Build exits 0, no marker | This fixture does not demonstrate glob evaluation. No broader safety inference. |
| Worker options with marker expression | Build exits 0, worker marker exists | Allowed source executes in builder Node authority; source-to-artifact trust prerequisite fails. |

An initial security-hypothesis assertion requiring **no** worker marker fails with `true !== false` after the ordinary/glob builds pass. Retain it under `.audit/generated-build/provenance-red3.log`. The committed test characterizes the blocker and requires its precise reproduction, rather than leaving a permanently failing default test, accepting any infrastructure failure, or changing production validation. Four default tests require these source descriptors to remain input-policy-only and rejected by **both** legacy scenario gates.

The finite producer JSON is explicitly **untrusted-build-diagnostic-only**. These fixed reviewed payloads and the pinned source path establish the counterexample; a future arbitrary candidate's own report could not establish non-execution or faithful output. No output bundle is exported, imported, served, assigned a receipt or represented as independently validated. Hashes and exit zero cannot recover lost builder authority. The existing bounded artifact receiver is unchanged; connecting it to this untrusted builder would not repair provenance.

Containers retain non-root/read-only-root, no mounts/socket/network/ports, private PID/IPC, dropped capabilities, no-new-privileges, reviewed engine/seccomp, two CPUs, 4 GiB/no extra swap, 256 tasks and 256 MiB tmpfs/shm limits. Three sequential probes share one 55-second envelope. Context/payload/framing reservations remain bounded; bounded diagnostics remain within 192 KiB. Only matching owner-label resources are removed, including on test failure; final checks require no owned containers/images and unchanged dependency image and original checkout. BuildKit cache persistence is inherited, not a claim of daemon-disk deletion or a durable multi-stage journal. Stop/crash/OOM/observer lifecycle acceptance is still R4c3's separate, unimplemented obligation.

Initial harness failures are retained, not treated as the security RED: a missing private workspace directory, then `FROM sha256:<image-id>` being interpreted as a registry tag and failing at the configured resolver. The latter attempts metadata resolution and receives Bad Gateway; it does not execute candidate code. Use the already-installed, identity-checked dependency **tag** with `--pull=false`, verify ancestry and recheck the tag; no image is downloaded or dependency installed. This preserves the existing distinction between container network denial and Docker-daemon resolver traffic. Early typechecking also catches a missing test-helper declaration and a string/byte hash mismatch; a typed data-only helper and explicit Buffer fix them, without suppressions.

### Five-axis `/skill:review`

- **Correctness:** `test/integration/generated-build-boundary.test.ts:139` onward uses real managed revisions, complete preflight and raw input rehashing; external exit/OOM checks accompany the exact worker-marker counterexample. The default tests prove legacy admission remains closed. Neither build success nor the supplemental sentinel is mislabeled unit/browser acceptance.
- **Readability:** three named, finite payloads live in `test/helpers/generated-build-probe.ts:2–12`; the fixed diagnostic driver is kept with its opt-in test. No generic execution/provider framework is added.
- **Architecture:** test/documentation-only change; no controller/native/worker dispatch, receipt, testing-gate or dependency changes. The driver is deliberately not promoted into production because the prerequisite fails.
- **Security — Critical blocker for R4c2 acceptance:** `test/helpers/generated-build-probe.ts:10–11` demonstrates the pinned `parseWorkerOptions`/`evalValue` path. Immutable configuration and source hashes do not stop candidate code from exercising builder filesystem/process authority. Keep generated admission closed and obtain a separately reviewed build-path remedy. No new production exposure is introduced by this opt-in probe.
- **Performance:** three sequential bounded builds, finite input/context/output sizes, shared deadline and owner-scoped cleanup; default tests remain offline. Review replaces a rough context-byte estimate with conservative per-file header/padding/directory accounting. No resource/timeout increases or hidden retries.

**Author-review verdict:** accept the audit/characterization increment, **reject R4c2 execution/provenance acceptance**. No independent-agent/cross-model audit is claimed. Full verification outcomes are recorded in the work log; the known Pi runtime mismatch is not fixed or concealed by this change.

## Acceptance attacks before R4 completion

1. Independently authored allowed patch/new test passes exact frozen input policy and all independently mapped protected checks; the original checkout is unchanged.
2. Candidate changes a writable copied test/config/report, monkeypatches Vitest/assertions, emits complete forged success, exits early or reports another revision: diagnostics cannot produce an independent pass.
3. Candidate signals/probes the observer, scans procfs/ancestor descriptors, leaves delayed descendants or races the artifact handoff: it cannot alter observer authority; failures leave no new dispatch until owned cleanup is established.
4. Built output includes symlinks, traversal, duplicate/oversized entries, fake manifests or a green bundle unrelated to source: reject or fail the build-provenance prerequisite. Do not claim the unrelated-bundle attack solved by schema validation.
5. Trusted observer uses actual built responses/PNG; candidate attempts console/report forgery, page/protocol pollution or sandbox-disabled browser launch: no pass.
6. Stop/cancel/deadline/OOM/crash at every stage, stale/replayed result, ownership mismatch and reopen uncertainty preserve remaining budgets, one-use evidence and cleanup gates.

## Evidence sources and limits

Repository grounding: `src/workspace.ts:readFrozen`, `src/frozen-browser.ts:executeAdmitted`, `scripts/profile-reconciliation/{application,run}.mjs`, and `worker/frozen-browser/{application-driver.mjs,application-supervisor.py}`. The existing parser/same-runtime limitation is demonstrated by `test/generated-candidate-boundary.test.mjs`; see the [R3 review](generated-candidate-boundary.md).

Official documentation consulted for design (not runtime proof): [Docker Engine security](https://docs.docker.com/engine/security/) explains namespace/cgroup boundaries, shared-kernel/daemon risks and why exposing the daemon is privileged; [Docker cp](https://docs.docker.com/reference/cli/docker/container/cp/) documents archive streaming, symlink behavior and tmpfs copying limits. No claim of Docker feasibility follows from those documents. R4c and R4d must produce runtime evidence under the installed pins before the R3 blocker can be closed.

## R4a/R4b review and verification

- **Correctness:** `src/generated-candidate-policy.ts:18–105` compares every baseline entry and the complete finite delta; the literal-byte entrypoint at `:113–131` recomputes hashes. Six default tests cover protected inventory, paths, limits, malformed inputs and descriptor/byte separation. Author review found some malformed-byte tests stopped at the file-count guard; those now supply full-length inputs and assert the specific refusal codes, rather than passing for the wrong reason. No production guard or expectation was weakened.
- **Readability:** one repository-specific policy module with two explicit entrypoints; no general policy engine, dependency or configuration override.
- **Architecture:** policy inspection is deliberately non-authoritative and not wired into executable admission. `applicationVariant` and controller/native testing receipts remain unchanged. R4c/d, not this helper, own metadata/dispatch integration and independent observations.
- **Security:** full protected-byte identity is checked from actual data in the byte entrypoint. Neither a descriptor success nor an allowed `process.exit` payload authorizes host/container execution. Actual-Git opt-in coverage verifies frozen source/test bytes, protected-byte and foreign-identity refusals, prior-revision reads/reopen and original-checkout identity. No generated source/test is imported, built or run.
- **Performance:** at most 32 entries, 1 MiB/file and 32 MiB total with stricter 64 KiB/delta-file, 256 KiB delta and eight-delta/four-test ceilings. Changed/new oversized buffers fail before hashing. No file/network operation in the policy and no change to the dispatch hot path.

Fresh-context read-only design and implementation reviews report no issues for this bounded slice. Cross-model review was offered but not requested/performed. These reviews do not certify unimplemented isolation or replace Docker adversarial evidence.

Final `npm run verify:all` passes **2,540 Node and 36 Rust tests**, zero failures/cancellations/skips/ignored tests; lint, formatting, TypeScript/syntax checks and native compilation pass. The normal locked Rust build also passes, with existing dependency future-incompatibility notices unchanged. Focused policy/legacy application checks pass **19/19**; the opt-in actual-source/managed-Git check passes **1/1**. Initial RED is missing policy module; a first typecheck exposes control-flow narrowing and Buffer-generic errors, corrected without type suppressions or dependency changes. Raw local evidence is `.audit/generated-candidate-policy/{red,focused-final,actual-git,verify-all-final,build}.log` plus final exit files.

**Verdict:** R4a design and R4b policy slice complete; no unresolved Critical/Important issue introduced within that scope. **R4 remains incomplete and generated execution stays disabled.** Next is R4c's actual-Docker isolation feasibility, including the build-provenance and bounded handoff prerequisites—not R5 or production activation.
