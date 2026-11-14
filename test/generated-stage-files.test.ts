import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import {
  chmodSync,
  copyFileSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { openGeneratedStageJournal } from '../src/generated-stage-files.ts';
import type { GeneratedStageBinding } from '../src/generated-stage-journal.ts';

const binding = (): GeneratedStageBinding => ({
  ownerId: randomUUID(),
  runId: randomUUID(),
  caseId: randomUUID(),
  actionId: randomUUID(),
  epoch: 1,
  revision: 'a'.repeat(40),
  manifestDigest: 'b'.repeat(64),
  configurationDigest: 'c'.repeat(64),
  admittedAt: 1000,
  deadline: 56000,
});
function fixture(t: test.TestContext) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'eitri-stage-files-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const directory = join(root, 'private');
  mkdirSync(directory, { mode: 0o700 });
  const expected = binding();
  const open = (mode: 'create' | 'recover' = 'create') => {
    const store = openGeneratedStageJournal(directory, expected, mode, { now: () => 1000 });
    t.after(() => store.close());
    return store;
  };
  return { root, directory, expected, open, file: join(directory, 'journal.sqlite') };
}

test('private file journal preserves exact identity, intents and deadline on recovery', (t) => {
  const f = fixture(t);
  const first = f.open();
  first.journal.begin('build', () => 55000);
  first.journal.intent('build', 'image', () => 55000);
  const before = first.journal.snapshot();
  assert.equal(lstatSync(f.file).mode & 0o7777, 0o600);
  assert.throws(() => f.open(), /stage-files-already-open/);
  first.close();
  assert.throws(() => first.journal.snapshot(), /stage-files-closed/);
  const recovered = f.open('recover');
  assert.deepEqual(recovered.journal.snapshot(), { ...before, recovering: true });
  assert.throws(() => recovered.journal.begin('observer', () => 55000), /stage-recovery-only/);
  recovered.close();
  recovered.close();
  assert.deepEqual(f.open('recover').journal.snapshot(), { ...before, recovering: true });
});

test('create never adopts existing state and recover never initializes missing state', (t) => {
  const f = fixture(t);
  assert.throws(() => f.open('recover'), /stage-files-missing/);
  f.open().close();
  const before = readFileSync(f.file);
  assert.throws(() => f.open(), /stage-files-not-empty/);
  assert.deepEqual(readFileSync(f.file), before);
  assert.throws(
    () =>
      openGeneratedStageJournal(f.directory, { ...f.expected, actionId: randomUUID() }, 'recover'),
    /stage-files-binding/,
  );
  assert.deepEqual(readFileSync(f.file), before);
});

test('roots must be canonical, private, real directories with no unexpected entries', (t) => {
  const f = fixture(t);
  chmodSync(f.directory, 0o755);
  assert.throws(() => f.open(), /stage-files-unsafe/);
  chmodSync(f.directory, 0o700);
  const alias = join(f.root, 'alias');
  symlinkSync(f.directory, alias);
  for (const path of [alias, `${f.directory}/../private`, 'relative/path'])
    assert.throws(
      () => openGeneratedStageJournal(path, f.expected, 'create'),
      /stage-files-unsafe/,
    );
  writeFileSync(join(f.directory, 'unexpected'), 'inert');
  assert.throws(() => f.open(), /stage-files-unexpected/);
});

for (const attack of ['symlink', 'hardlink', 'directory', 'mode', 'oversize', 'replacement']) {
  test(`recovery refuses a ${attack} database without modifying it`, (t) => {
    const f = fixture(t);
    f.open().close();
    const target = join(f.root, 'saved.sqlite');
    copyFileSync(f.file, target);
    const saved = readFileSync(target);
    if (attack === 'symlink' || attack === 'directory' || attack === 'replacement') {
      renameSync(f.file, join(f.root, 'original.sqlite'));
      if (attack === 'symlink') symlinkSync(target, f.file);
      if (attack === 'directory') mkdirSync(f.file, { mode: 0o700 });
      if (attack === 'replacement') copyFileSync(target, f.file);
    }
    if (attack === 'hardlink') linkSync(f.file, join(f.root, 'alias.sqlite'));
    if (attack === 'mode') chmodSync(f.file, 0o644);
    if (attack === 'oversize') truncateSync(f.file, 131073);
    assert.throws(() => f.open('recover'), /stage-files-(unsafe|identity)/);
    assert.deepEqual(readFileSync(target), saved);
  });
}

for (const name of ['journal.sqlite-journal', 'journal.sqlite-wal', 'journal.sqlite-shm']) {
  test(`unsafe SQLite sidecar ${name} is refused before SQLite can follow it`, (t) => {
    const f = fixture(t);
    f.open().close();
    const target = join(f.root, 'sentinel');
    writeFileSync(target, 'unchanged', { mode: 0o600 });
    symlinkSync(target, join(f.directory, name));
    assert.throws(() => f.open('recover'), /stage-files-(unsafe|unexpected)/);
    assert.equal(readFileSync(target, 'utf8'), 'unchanged');
  });
}

test('each journal access rechecks root, database, owner and sidecars before SQL', (t) => {
  const f = fixture(t);
  const store = f.open();
  const before = readFileSync(f.file);
  chmodSync(f.directory, 0o755);
  assert.throws(() => store.journal.begin('build', () => 55000), /stage-files-unsafe/);
  chmodSync(f.directory, 0o700);
  linkSync(f.file, join(f.root, 'alias.sqlite'));
  assert.throws(() => store.journal.snapshot(), /stage-files-unsafe/);
  rmSync(join(f.root, 'alias.sqlite'));
  const owner = join(f.directory, 'owner.json');
  const marker = readFileSync(owner);
  writeFileSync(owner, '{}');
  assert.throws(() => store.journal.snapshot(), /stage-files-owner/);
  writeFileSync(owner, marker);
  const sidecar = `${f.file}-journal`;
  symlinkSync(owner, sidecar);
  assert.throws(() => store.journal.begin('build', () => 55000), /stage-files-unsafe/);
  rmSync(sidecar);
  assert.deepEqual(store.journal.snapshot().stages, []);
  assert.deepEqual(readFileSync(f.file), before);
  renameSync(f.file, join(f.root, 'original.sqlite'));
  copyFileSync(join(f.root, 'original.sqlite'), f.file);
  assert.throws(() => store.journal.snapshot(), /stage-files-identity/);
});

for (const attack of ['bytes', 'history', 'schema', 'wal', 'large-rollback', 'public-rollback']) {
  test(`corrupt or unsupported ${attack} storage is refused without rewriting the database`, (t) => {
    const f = fixture(t);
    f.open().close();
    if (attack === 'bytes') writeFileSync(f.file, 'not a SQLite database');
    if (['history', 'schema', 'wal'].includes(attack)) {
      const db = new DatabaseSync(f.file);
      try {
        if (attack === 'history')
          db.exec("UPDATE generated_stage_journal SET body='{}' WHERE id=1");
        if (attack === 'schema') db.exec('CREATE TABLE unexpected (value TEXT)');
        if (attack === 'wal') db.exec('PRAGMA journal_mode=WAL');
      } finally {
        db.close();
      }
    }
    if (attack.endsWith('rollback')) {
      writeFileSync(`${f.file}-journal`, Buffer.alloc(attack === 'large-rollback' ? 262145 : 512), {
        mode: 0o600,
      });
      if (attack === 'public-rollback') chmodSync(`${f.file}-journal`, 0o644);
    }
    const before = readFileSync(f.file);
    const files = readdirSync(f.directory);
    assert.throws(() => f.open('recover'), /stage-files-(header|schema|unsafe)|stage-corrupt/);
    assert.deepEqual(readFileSync(f.file), before);
    assert.deepEqual(readdirSync(f.directory), files);
  });
}

test('an authority callback cannot change file guards before the event is written', (t) => {
  const f = fixture(t);
  const store = f.open();
  assert.throws(
    () =>
      store.journal.begin('build', () => {
        chmodSync(f.file, 0o644);
        return 55000;
      }),
    /stage-files-unsafe/,
  );
  chmodSync(f.file, 0o600);
  assert.deepEqual(store.journal.snapshot().stages, []);
});

test('root replacement, missing owner and oversized owner fail closed', (t) => {
  const f = fixture(t);
  const store = f.open();
  renameSync(f.directory, join(f.root, 'original'));
  mkdirSync(f.directory, { mode: 0o700 });
  assert.throws(() => store.journal.snapshot(), /stage-files-identity/);
  store.close();
  rmSync(f.directory, { recursive: true });
  renameSync(join(f.root, 'original'), f.directory);
  const owner = join(f.directory, 'owner.json');
  const marker = readFileSync(owner);
  rmSync(owner);
  assert.throws(() => f.open('recover'), /stage-files-missing/);
  writeFileSync(owner, Buffer.alloc(2049), { mode: 0o600 });
  assert.throws(() => f.open('recover'), /stage-files-unsafe/);
  writeFileSync(owner, marker);
  f.open('recover');
});

for (const hot of [false, true])
  test(
    `SIGKILL preserves guarded file intents (hot rollback: ${hot})`,
    { timeout: 10000 },
    async (t) => {
      const f = fixture(t);
      const module = new URL('../src/generated-stage-files.ts', import.meta.url).href;
      const child = spawn(
        process.execPath,
        [
          '--input-type=module',
          '-e',
          `
    import { openGeneratedStageJournal } from ${JSON.stringify(module)};
    import { DatabaseSync } from 'node:sqlite';
    const store = openGeneratedStageJournal(${JSON.stringify(f.directory)}, ${JSON.stringify(f.expected)}, 'create', {now: () => 1000});
    store.journal.begin('build', () => 55000);
    store.journal.intent('build', 'image', () => 55000);
    const snapshot = store.journal.snapshot();
    if (${hot}) {
      const db = new DatabaseSync(${JSON.stringify(f.file)});
      db.exec('PRAGMA cache_size=1; BEGIN IMMEDIATE');
      db.prepare('UPDATE generated_stage_journal SET body=? WHERE id=1').run(' '.repeat(30000));
    }
    console.log(JSON.stringify(snapshot));
    setInterval(() => {}, 1000);
  `,
        ],
        { stdio: ['ignore', 'pipe', 'pipe'] },
      );
      t.after(() => {
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      });
      let stderr = '';
      child.stderr.on('data', (bytes) => {
        stderr += bytes;
      });
      const closed = once(child, 'close');
      let output = '';
      for await (const bytes of child.stdout) {
        output += bytes;
        if (output.includes('\n')) {
          child.kill('SIGKILL');
          break;
        }
      }
      const [code, signal] = await closed;
      assert.equal(code, null, stderr);
      assert.equal(signal, 'SIGKILL', stderr);
      const before = JSON.parse(output);
      if (hot) assert.ok(lstatSync(`${f.file}-journal`).size > 512);
      assert.deepEqual(f.open('recover').journal.snapshot(), { ...before, recovering: true });
    },
  );
