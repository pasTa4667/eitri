# R4 — contained generated build and bounded handoff

- [x] Implement a contained-only build entrypoint and artifact sender; exercise real generated inputs with Docker and managed Git.
- [ ] Add the separately owned static server/browser acceptance observer.
- [ ] Verify durable multi-stage ownership, Stop/crash/deadline/OOM reconciliation, then integrate versioned generated admission.

This is the next bounded slice after [generated-input policy v2](generated-input-policy-v2.md), not completion of R4. Production dispatch, scripted gates, edit permissions, recipes and native receipts are unchanged. No project report or artifact becomes acceptance evidence here.

## Contract

`worker/frozen-browser/generated-build.mjs` is a container-only entrypoint. Its cwd/UID check catches ordinary accidental host invocation; it is **not** the sandbox. The trusted caller must first select/read a frozen workspace, run byte preflight, materialize only canonical regular files and a trusted manifest, and enforce the pinned image, containment, deadline, output and owned-cleanup boundaries. This slice supplies that caller only in an opt-in integration test, not in the controller.

Before loading project code, the worker rehashes the read-only input manifest. It launches a fixed Vite API invocation in a child Node process with native configuration loading, env-file loading off and cache/output in `/tmp`. It does not invoke package scripts, accept shell/command arguments, install dependencies or refresh an image. Project configuration/source may nevertheless execute arbitrary **contained** code, spawn subprocesses, fabricate diagnostics and influence artifacts. That accepted risk is not repaired by a zero exit or matching hashes. Changed dependency compatibility is not assessed here; the environment remains pinned.

Build-child stdout/stderr both go to the bounded diagnostic channel. After successful child exit, the parent inventories `/tmp/dist` and streams canonical frames compatible with `GeneratedArtifactReceiver`. The sender bounds traversal to 1,024 entries, depth eight, 240-character paths, 128 nonempty regular files, 8 MiB/file and 32 MiB total. Hidden/invalid names, links and special files are refused. Opening uses no-follow/nonblocking flags and checks the inventoried inode/device/size/link count; reads never exceed the inventoried size. Backpressure bounds the producer's queued output. These checks are not a host-safe filesystem API or proof of an immutable/faithful candidate build.

The receiving host independently checks framing/path/byte bounds and hashes. The opt-in caller exposes bytes only after transport success, inspected container exit/OOM/error state and label-owned removal. A complete frame stream alone is insufficient. Results remain `artifact-data-only`; even files containing forged receipts are inert bytes. A malicious same-container process might interfere with its producer or forge artifacts: there is no semantic source-to-output attestation, independent verdict or general claim of test honesty.

## Actual-Docker check

```sh
EITRI_GENERATED_CONTAINED_BUILD_DOCKER=1 \
EITRI_APPLICATION_FIXTURE_DIRECTORY=/absolute/reviewed/fixture \
node --test test/integration/generated-contained-build.test.ts
```

Missing opt-in/input fails, not skips. Default tests never execute Docker or candidate code. The integration test reads the reviewed original application as data, provisions temporary managed-Git inventories and reads exact frozen revisions. Because the edit broker is intentionally unchanged, configuration/manifest proposals enter through temporary provisioning, not new edit permissions.

Four sequential variants share a 55-second action envelope (cleanup commands retain separate bounded timeouts):

1. Independently authored source repair, new throwing test, manifest scripts and Vite plugin build successfully. Four emitted artifacts include the plugin's exact forged-report bytes. This is **not** a unit/browser pass; the throwing test and package scripts are not executed.
2. A project plugin creates an output symlink to `/etc/passwd`; the sender refuses it with its intended error and returns no artifacts.
3. A project configuration throws; the specific project failure is required, not an arbitrary infrastructure failure.
4. A configuration exits zero before producing output; missing output is refused, not interpreted as a successful check.

The test checks pinned dependency-image identity and derived ancestry, non-root/read-only-root execution, no mounts/network, dropped capabilities, reviewed seccomp, no-new-privileges and existing CPU/memory/PID/IPC/tmpfs/shm limits. COPY-only contexts are conservatively bounded below 40 MiB, diagnostics at 192 KiB, and artifacts on their separate bounded channel. It verifies original-checkout capture and dependency-image identity are unchanged and no owner-labeled containers/images remain. BuildKit caches and physical disk reclamation are not measured. No daemon-network guarantee beyond existing image/build policy is inferred from container network isolation.

Final verification: **35/35 focused tests**, **2,570 Node / 36 Rust tests** via `npm run verify:all`, worker-specific lint/syntax checking and normal locked Rust build pass. The final actual-Docker check passes **1/1** with all four variants in about **26.6 seconds**. Existing Rust dependency future-compatibility notices remain. Raw local logs are under `.audit/generated-contained-build/`; the initial Docker failure was a test-fixture replacement that accidentally dropped required exports. The corrected fixture preserves the original module's other exports. No production guard or assertion was weakened.

## Five-axis author review (`/skill:review`)

- **Correctness:** `test/generated-build-artifacts.test.mjs:22` checks binary round trips, refusals and exact byte limits; `test/integration/generated-contained-build.test.ts:97` binds actual frozen generated inputs to four real build cases. Failure cases require their intended diagnostic, and `:313` cleans before finishing the receiver. No unresolved Critical/Important finding within this slice.
- **Readability:** `worker/frozen-browser/generated-build.mjs:24` owns only artifact framing; `:100` is a fixed container entrypoint. The test keeps orchestration local instead of introducing a new execution framework.
- **Architecture:** the existing receiver and byte policy are reused; no controller/native admission, receipt, worker image or historical-probe change. Separate observation and durable lifecycle remain unchecked tasks above.
- **Security:** `worker/frozen-browser/generated-build.mjs:67` bounds file reads; the host independently parses bytes. `test/integration/generated-contained-build.test.ts:239` inspects containment and `:57` removes only matching ownership labels. Candidate diagnostics/forged receipts never confer authority. No secrets, mounts, package installation or live-service route is introduced. This is not an independent-agent/cross-model audit or a container-escape audit.
- **Performance:** `worker/frozen-browser/generated-build.mjs:29` walks incrementally rather than allocating an unbounded directory listing; all inventories, reads, channels and action time are bounded. Synchronous filesystem/build operations run in the disposable worker, not the production controller. No performance improvement is claimed.

**Verdict:** this contained-build/handoff slice is complete. Generated admission remains closed. Next: separately owned external browser/static-server observations, followed by durable stage lifecycle/authority checks; do not advance to R5 or claim full R4 acceptance.
