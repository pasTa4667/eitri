# Generated-input policy v2 — byte preflight only

- [x] Revise bounded byte admission for the operator's contained-execution/human-review decision (ADR 0006).
- [ ] Complete R4 contained build, handoff, independent observation and lifecycle verification before generated execution admission.

`src/generated-candidate-policy.ts` returns `kind: input-policy-only` and `policyVersion: generated-input-policy-v2`. Neither descriptors nor hashed bytes authorize editing, execution, dependency installation, publication or a successful testing assessment. Existing scripted execution gates, recipes, worker images and receipts are unchanged. Project test/configuration bytes are proposals, not independent evidence.

## Admitted data

The baseline remains the privately captured 28-file installed-application inventory. All baseline files must remain present; deletion is not implemented in this increment. Existing project source, tests, instrumentation, manifest/lockfile and build configuration may differ from that inventory. This intentionally retires v1's immutable-project-file assumptions, not the separate legacy scripted-execution guards.

New source, project tests and static inputs may reside under `src/`, `e2e/` or `public/`. Names are ASCII letters/digits/underscores followed by letters/digits/dots/hyphens/underscores; hidden components are excluded. Supported suffixes are JS/TS (including JSX/TSX and CJS/MJS/CTS/MTS), CSS, JSON, HTML, SVG, PNG, JPEG, WebP, GIF and ICO. A suffix is an input classification, not proof of content safety or runtime support.

Root project inputs are limited to:

- `index.html`, `package.json`, `package-lock.json`, `tsconfig.json`, `jsconfig.json`;
- `vite`, `vitest`, `playwright`, `postcss`, `tailwind` or `eslint` configuration named `<tool>.config.js`, `.mjs`, `.cjs` or `.ts`.

Paths to credentials, hidden files, Git metadata, dependency trees, generated build/test output, controller/worker recipes and the external `verification.config.mjs` / `e2e/built-assets.spec.js` checks remain excluded. Reserved output/credential components are refused within the admitted directories too. This is not a secret-content scanner: no credentials should ever enter candidate input bytes.

Manifest proposals do not authorize installation or image changes. Compatibility with pinned dependencies is not assessed by byte preflight; unsupported execution must later park honestly. Future generated checks must retain externally owned acceptance observations and label project diagnostics truthfully.

## Bounds and identities

- At most eight changed/new files combined and four new `.test`/`.spec`-suffixed paths. These counts do not establish how many tests execute.
- At most 64 KiB per changed/new file, except `package-lock.json`, whose proposed bytes may use the 256 KiB aggregate delta allowance. The existing lockfile is already larger than 64 KiB; the exception permits bounded real proposals without permitting installation.
- At most 256 KiB of resulting changed/new bytes combined, not merely the textual diff. Unchanged baseline bytes do not consume that allowance.
- Existing workspace inventory/size limits apply. Duplicate, case-aliased, non-ASCII and file/directory-colliding names are refused, regardless of manifest order. Every descriptor has exactly path/size/SHA-256 fields; extra mode/link/result fields cannot convey authority.

`changedPaths` lists modified baseline paths; `newPaths` lists all additions; `newTestPaths` is the test/spec-suffix subset of additions. Lists are sorted. The byte entrypoint recomputes hashes without importing configuration or source. Descriptor-only inspection cannot verify that supplied hashes correspond to real files. Callers requiring Git, metadata and case/revision identity must use the existing `WorkspaceStore.readFrozen` checks first.

## Verification and scope

Default tests cover all baseline project-file changes, new inputs, exact/over-limit byte and count boundaries, malformed descriptors/bytes, credential/policy locations, traversal, aliases/collisions and continued legacy execution refusal.

The opt-in integration test reads the actual reviewed demonstration application only as data, creates temporary managed Git, and checks frozen candidate hashes, baseline preservation, foreign-case refusal and reopen stability. It explicitly verifies that the existing edit broker still refuses a manifest edit. Proposed manifest/lockfile/config/existing-test changes are therefore provisioned as a separate temporary input inventory, **not** created through a newly authorized edit tool. A `process.exit(99)` configuration remains inert bytes. The original checkout's capture digest stays unchanged.

```sh
EITRI_GENERATED_INPUT_ACCEPTANCE=1 \
EITRI_APPLICATION_FIXTURE_DIRECTORY=/absolute/reviewed/fixture \
node --test test/integration/generated-candidate-policy.test.ts
```

Missing opt-in configuration fails rather than skips. This check performs no Docker execution, candidate import, dependency installation, inference, hosted call or publication. Managed edit-policy integration, contained build/handoff, independent external acceptance observations and Stop/crash/deadline/cleanup verification remain future work; full R4 is not complete.
