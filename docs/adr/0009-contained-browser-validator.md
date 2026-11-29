---
status: accepted
---

# Reach the contained browser validator through role-shaped journal capabilities

The contained browser validator moves from `src/frozen-browser.ts` to `src/containment/browser/`, reachable only through `src/containment/browser/index.ts` (plan decision 1). Its interface changes from four mode-selected `open` overloads, three static readers and 31 exports to role-shaped capabilities on one journal location, plus a separate direct validator that only tests use.

The move is behaviour-preserving. See [ARCHITECTURE.md](../../ARCHITECTURE.md); the refactor plan (Phase C, task C4) is in git history at `d924d98`.

## Context

After C1a–C3, `src/containment/browser/` holds the Docker CLI adapter, the observation protocol, the run journal, the reviewed configuration and the tar builder. `src/frozen-browser.ts` (2,058 lines) keeps the lifecycle, report admission, container inspection checks and the public types.

Callers today:

| Caller | Uses |
| --- | --- |
| Validation `worker-journal.ts` | `open({ mode: 'journal-only', expectedIdentity })` → `inventory`, `close`; `readHistoricalSelection` |
| Validation `dispatch.ts` | `open({ mode: 'acceptance-only' })` → `accept`, `close`; `open({ mode: 'consumption-only' })` → `accept`, `consume`, `inventory`, `close` (held by `WorkerExecutionScope`); `readConsumedReport` |
| Validation `browser-check.ts`, `worker-facts.ts`, `records.ts`, `types.ts` | `frozenBrowserRequest`, `admitFrozenBrowserConsumedReport`, 13 types |
| `prototypes/pi-native-check.mjs` | default `open` then `close` to create a journal, then `journal-only` without identity to learn its owner and configuration digest |
| Tests and `test/integration/` | everything above, plus default `open` → `validate` (direct synthetic validation), `reconcileConsumed`, `admitFrozenBrowserReport` |

Invariants every design must keep (ADR-0006 retained boundaries):

- Process-local exclusive ownership per journal directory (`validator-already-open`), released on close or failure.
- Validation always opens an existing journal pinned to an independently supplied identity (`ownerId`, `configurationDigest`).
- Least authority per role: inventory performs no Docker effects; acceptance cannot execute; only the consumption handle can execute, and only an accepted request; historical reads perform no recovery and no writes. Today the string modes provide this.
- Opening for inventory, acceptance or consumption normalises interrupted pending runs but never finalises cleanup. Only the direct validator's open finalises recorded or incomplete runs.
- The Docker client is a trusted option, never passed by `src/validation/` (architecture test).
- No persisted-format change: journal files, records and the configuration digest stay byte-identical.

## Designs compared

**A. Capability openers.** One function per role, each returning a frozen handle with only that role's methods: `createJournal(directory)`, `openInventory(location)`, `openAcceptance(location)`, `openConsumption(location, { workspace, docker })`, `readConsumedReport(location, key)`, `readHistoricalSelection(location, action)`, `reconcileConsumed(location, key, …)` and `openDirectValidator(…)`. It maps one-to-one onto today's modes, so migration risk is lowest and least authority stays in the types. It is still eight entry points, and every caller repeats the location.

**B. One handle, explicit effects.** `BrowserJournal.open(location, { workspace?, docker? })` returns one handle with `inventory`, `accept`, `consume`, `validate`, `recover` and `close`; `BrowserJournal.history(location)` returns the two historical reads. Two entry points, so it is the deepest. But least authority moves to the caller: an acceptance-phase handle could consume. Open would also stop finalising cleanup, so the direct path's semantics change and every test that relies on finalise-on-open must call `recover()`.

**C. A journal object shaped for Validation.** `new WorkerJournal(location)` is built once per pinned binding, and each method acquires and releases ownership exactly as the matching mode does today: `inventory()`, `accept(request, authority)`, `consumer({ workspace })` → `{ accept, consume, inventory, close }`, `consumedReport(key)`, `selection(action)`. `createWorkerJournal(directory)` covers the bootstrap. Validation stops repeating identity snapshots and open/close pairs. It hides per-call acquisition, which is the same behaviour as today but less visible.

## Decision

Take C's location object and A's role semantics:

```ts
// src/containment/browser/index.ts
export function createWorkerJournal(directory: string): Promise<FrozenBrowserJournalIdentity>;
export class WorkerJournal {
  constructor(location: { directory: string; identity: FrozenBrowserJournalIdentity });
  inventory(): Promise<RecoveryInventory>;                       // was journal-only open → inventory → close
  accept(request, assertCurrentAuthority): Promise<FrozenBrowserAcceptance>; // was acceptance-only open → accept → close
  consumer(options: { workspace: WorkspaceStore; docker?: DockerClient }): Promise<WorkerConsumer>;
  consumedReport(key): Promise<FrozenBrowserConsumedReport>;      // was static readConsumedReport
  selection(action): Promise<HistoricalWorkerSelection | null>;  // was static readHistoricalSelection
  reconcile(key, options: { workspace; docker? }): Promise<…>;   // was static reconcileConsumed (open question 1)
}
// WorkerConsumer = { accept, consume(acceptance, sample, signal, observeAdmission?), inventory, close }
export class DirectValidator { static open({ directory, workspace, docker? }); validate(request, signal); close() }
export { frozenBrowserRequest, admitFrozenBrowserReport, admitFrozenBrowserConsumedReport };
```

- **Roles without string modes.** The method you call, or the handle you hold, is the role. Only `consumer()` returns a handle that can execute, and only it and `DirectValidator.open` take a `workspace` or a `docker` client.
- **Ownership and exclusivity** are unchanged. Each `WorkerJournal` method holds the directory for its own duration, the consumer and direct validator hold it until `close()`, and the process-local owner set still rejects a second holder.
- **Bootstrap.** `createWorkerJournal` creates a fresh journal (no Docker, no recovery) and returns its identity. It replaces the prototype's "default open, close, identity-less journal-only" sequence.
- **Direct validation** (`validate`, legacy `execution` records) has no production caller, but the synthetic and integration suites use it. It stays as `DirectValidator`, with today's create-or-open and finalise-on-open behaviour, and no `WorkerJournal` method reaches it.
- **Identity-less inventory** remains available only to tests under `test/containment/`, through the internal journal module.

### Exported types (target ≤ ~10)

Production needs eleven: `FrozenBrowserRequest`, `FrozenBrowserJournalIdentity`, `FrozenBrowserAcceptance`, `FrozenBrowserConsumption`, `FrozenBrowserAdmissionObservation`, `WorkerConsumer` (replacing `FrozenBrowserConsumptionJournal`), `RecoveryInventory`, `FrozenBrowserConsumedReport`, `HistoricalWorkerSelection`, `FrozenBrowserConsumedExpectation` and `FrozenBrowserAdmission`. `DirectValidator` adds `FrozenBrowserReport` for the integration suites, so twelve in all, against 27 today. Today's other 20 types become internal or derived, for example `RecoveryInventory['runs'][number]` for `RecoveryRecord` and `FrozenBrowserConsumedReport['consumedRun']` for the run key. Tests under `test/containment/` may still import internals.

### Size

To bring `validator.ts` to ≤ ~1,200 lines, C5a also moves three pure parts out of the lifecycle file without changing logic: the public types (`types.ts`), report admission (`report.ts`), and the container inspection checks (`applied`, `labels`) into `observation.ts`.

## Migration map

| Old entry point | New |
| --- | --- |
| `FrozenBrowserValidator.open({ workspace, directory })` used to create a journal | `createWorkerJournal(directory)` |
| `FrozenBrowserValidator.open({ workspace, directory, docker? })` then `validate` | `DirectValidator.open(...)` then `validate` |
| `open({ mode: 'journal-only', expectedIdentity })` → `inventory`, `close` | `new WorkerJournal(location).inventory()` |
| `open({ mode: 'journal-only' })` without identity | tests only: internal journal module |
| `open({ mode: 'acceptance-only', expectedIdentity })` → `accept`, `close` | `journal.accept(request, authority)` |
| `open({ mode: 'consumption-only', expectedIdentity })` | `journal.consumer({ workspace })` |
| `FrozenBrowserValidator.reconcileConsumed(options)` | `journal.reconcile(key, { workspace, docker? })` |
| `FrozenBrowserValidator.readConsumedReport(options)` | `journal.consumedReport(key)` |
| `FrozenBrowserValidator.readHistoricalSelection(options)` | `journal.selection(action)` |
| `frozenBrowserRequest`, `admitFrozenBrowserReport`, `admitFrozenBrowserConsumedReport` | unchanged, from `index.ts` |
| Type imports from `src/frozen-browser.ts` | the twelve types from `index.ts`, or derived types |

C5a adds the new entry points as thin facades that call the old statics (`FrozenBrowserValidator.open` with a mode, `readConsumedReport`, `readHistoricalSelection`, `reconcileConsumed`) at call time, and migrates `src/` and the prototype to them. Controller-level tests observe and inject into Validation's journal access by patching those statics, so they keep intercepting unchanged until C5b. C5b then moves the logic behind the new entry points, retargets those patches and the test support (`useDocker`/`injectDocker` wrap `DirectValidator.open`, `WorkerJournal.prototype.consumer` and `reconcile`), migrates the remaining tests and deletes the old statics. Until then a transitional block in `index.ts`, re-exported by a one-line `src/frozen-browser.ts` shim, keeps the old names compiling for tests only.

## Resolved question

1. **`reconcileConsumed`** (plan open question 1) is a documented offline repair command with no caller. It stays public as `WorkerJournal.reconcile`: it is the only way to retry incomplete cleanup of a consumed run, and `frozen-browser-cleanup-*` cover it.

Accepted 2026-11-28 on the operator's instruction to continue through Checkpoint C, with the recommended answer to question 1; the operator reviews it with the rest of Phase C.

## Consequences

- Validation's three journal call sites become one `WorkerJournal` per binding, and `WorkerExecutionScope` receives `() => journal.consumer({ workspace })`. Validation's own internal `WorkerJournal` class (journal access and inspections) keeps its name and imports this one as `BrowserJournal`.
- `src/` keeps no mode strings (C5a criterion).
- The architecture test drops its transitional exception for `src/frozen-browser.ts` once the file moves.
