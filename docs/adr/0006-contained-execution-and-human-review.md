---
status: accepted
---

# Prefer contained execution and human PR review over project tamper-proofing

The operator accepts that generated fixes can influence their own build and project tests, and prioritizes protecting the host, credentials and other sessions over proving that arbitrary candidate code cannot influence validation. Permit proposed source, test and project/build configuration changes within the configured demonstration repository; expose those changes and validation limitations for human PR review. Merge and deployment remain manual.

This supersedes the immutable-project-file, source-as-data builder and exhaustive independent-assertion-mapping requirements in the [R3 review](../generated-candidate-boundary.md) and [R4 isolation design](../generated-candidate-isolation.md). Their probes and recorded failures remain valid historical evidence, not requirements to patch or replace Vite before proceeding. In particular, candidate evaluation inside the isolated build container is an accepted risk, not evidence of a host escape or proof of a faithful build.

## Retained boundaries

- Only the controller-selected repository and case-owned branch/worktree are editable. Preserve path/link/size checks, expected revision/hash checks, action ownership, durable checkpoints and immutable frozen inputs. Never edit the operator's original checkout or another case's workspace.
- Candidate source, tests and configuration execute only in disposable contained workers, never on the host. Retain no secrets, Docker socket, general network or writable host mounts; retain pinned worker/dependency images, resource/output limits, deadlines, Chromium sandboxing, Stop admission, owned cleanup and crash reconciliation.
- Editable project configuration is not controller/worker policy. Candidate files cannot grant permissions, choose host commands, alter trusted recipes or expected acceptance outcomes, install dependencies, change worker images or enable live operations. Controller-owned launch commands remain fixed. Manifest/lockfile changes may be proposed as file changes, but dependency installation or image refresh needs separate approval; incompatible candidates park as unsupported, never as validated against the new dependencies.
- Keep selected regression and normal-path/control acceptance checks outside candidate authority. Use a separately owned browser observer/static server when checking generated output; do not run project configuration or candidate Node code in that observer. Full separate-subject replication of every project unit assertion is no longer a prerequisite. Candidate-owned unit reports remain labeled project diagnostics, not independent evidence.
- Bind actual execution facts, retained artifacts and externally controlled observations to the exact frozen revision, case/action and recipe/dependency identities. Preserve one-use receipts and stale/simulated evidence rejection. A controller-observed exit is an execution fact, not proof that all reported inner assertions ran honestly. Artifact hashes identify captured bytes, not semantic correspondence between arbitrary source and output.
- Publish only the tested commit through the controller-owned publication path. Highlight project test/build/configuration changes, altered or removed tests, unsupported dependencies and evidence limitations in the PR. Green checks do not establish general correctness or tamper-proof provenance; a human reviews the complete diff before merging.

## Consequences and remaining work

R4c2's historical source-evaluation finding is accepted under this revised threat model. Do not mark it as fixed, erase its reproducer, or redesign Vite solely to prevent candidate execution. R4 and generated execution remain unimplemented until their remaining admission, containment, lifecycle and evidence checks pass.

The next bounded implementation slice is to revise the generated-input byte policy and its tests to admit project/test/build configuration deltas, while retaining path/inventory/byte bounds and excluding credentials, Git metadata, dependencies, generated outputs and controller/worker policy. This slice does not enable execution. Then demonstrate contained builds, bounded artifact handoff, separate external acceptance observations and Stop/crash/deadline/cleanup behavior before versioned generated admission. No exhaustive protected-unit-equivalent mapping or source-as-data proof is required.

Current scripted recipes, existing policy enforcement and historical receipts remain unchanged until explicitly implemented and tested; never silently relabel them as generated validation. This decision approves the revised policy and implementation direction, not new inference, hosted calls, publication, package installation, permission changes or production activation.
