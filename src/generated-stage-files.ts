import {
  closeSync,
  constants,
  fstatSync,
  fsyncSync,
  lstatSync,
  openSync,
  opendirSync,
  readSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { digest, fail } from './domain.ts';
import { GeneratedStageJournal } from './generated-stage-journal.ts';
import type { GeneratedStageBinding } from './generated-stage-journal.ts';

const owners = new Set<string>();
const databaseLimit = 128 * 1024;
const names = ['journal.sqlite', 'owner.json', 'journal.sqlite-journal'];
type Identity = { dev: number; ino: number };
const identity = (stat: Identity): Identity => ({ dev: stat.dev, ino: stat.ino });

function privatePath(path: string, directory = false, max = databaseLimit) {
  const stat = lstatSync(path);
  if (
    (directory ? !stat.isDirectory() : !stat.isFile() || stat.nlink !== 1 || stat.size > max) ||
    stat.uid !== process.getuid?.() ||
    (stat.mode & 0o7777) !== (directory ? 0o700 : 0o600)
  )
    fail('stage-files-unsafe');
  return stat;
}
function inventory(directory: string) {
  const result = new Set<string>();
  const dir = opendirSync(directory);
  try {
    for (let entry = dir.readSync(); entry; entry = dir.readSync()) {
      if (!names.includes(entry.name)) fail('stage-files-unexpected');
      result.add(entry.name);
    }
  } finally {
    dir.closeSync();
  }
  return result;
}
function readPrivate(path: string, max: number) {
  const before = privatePath(path, false, max);
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const opened = fstatSync(fd);
    if (digest(identity(opened)) !== digest(identity(before))) fail('stage-files-identity');
    const buffer = Buffer.alloc(max + 1);
    let size = 0;
    while (size < buffer.length) {
      const count = readSync(fd, buffer, size, buffer.length - size, null);
      if (count === 0) break;
      size += count;
    }
    const bytes = buffer.subarray(0, size);
    if (size > max || size !== before.size) fail('stage-files-unsafe');
    const after = privatePath(path, false, max);
    if (digest(identity(after)) !== digest(identity(before)) || after.size !== bytes.length)
      fail('stage-files-identity');
    return bytes;
  } finally {
    closeSync(fd);
  }
}
function writePrivate(path: string, bytes: Buffer) {
  const fd = openSync(
    path,
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
    0o600,
  );
  try {
    writeFileSync(fd, bytes);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

/** Host-only file ownership for one action's bookkeeping, never execution/evidence admission.
 * Caller supplies an existing private canonical directory outside candidate-controlled storage.
 * Same-UID hostile mutation and cross-process concurrent orchestration are outside this boundary.
 * Recovery is existing-only and never resumes dispatch or repairs unsafe state.
 */
export function openGeneratedStageJournal(
  directory: string,
  expected: GeneratedStageBinding,
  mode: 'create' | 'recover',
  options?: { now: () => number },
) {
  if (!isAbsolute(directory) || resolve(directory) !== directory || /\p{C}/u.test(directory))
    fail('stage-files-unsafe');
  if (owners.has(directory)) fail('stage-files-already-open');
  let db: DatabaseSync | undefined;
  let closed = false;
  owners.add(directory);
  try {
    const root = identity(privatePath(directory, true));
    if (realpathSync(directory) !== directory) fail('stage-files-unsafe');
    const present = inventory(directory);
    if (mode !== 'create' && mode !== 'recover') fail('stage-files-mode');
    if (mode === 'create' && present.size) fail('stage-files-not-empty');
    if (mode === 'recover' && (!present.has('journal.sqlite') || !present.has('owner.json')))
      fail('stage-files-missing');
    const file = join(directory, 'journal.sqlite');
    const owner = join(directory, 'owner.json');
    if (mode === 'create') writePrivate(file, Buffer.alloc(0));
    const database = identity(privatePath(file));
    const marker = Buffer.from(
      JSON.stringify({ version: 1, root, database, bindingDigest: digest(expected) }),
    );
    if (mode === 'create') writePrivate(owner, marker);
    else {
      const actual = readPrivate(owner, 2048);
      let parsed: unknown;
      try {
        parsed = JSON.parse(actual.toString('utf8'));
      } catch {
        fail('stage-files-owner');
      }
      const value = parsed as Record<string, unknown> | null;
      if (!value || value.bindingDigest !== digest(expected)) fail('stage-files-binding');
      if (!actual.equals(marker)) fail('stage-files-identity');
    }
    const ownerIdentity = identity(privatePath(owner, false, 2048));
    const guard = () => {
      if (closed) fail('stage-files-closed');
      if (
        digest(identity(privatePath(directory, true))) !== digest(root) ||
        realpathSync(directory) !== directory
      )
        fail('stage-files-identity');
      const entries = inventory(directory);
      if (!entries.has('journal.sqlite') || !entries.has('owner.json')) fail('stage-files-missing');
      if (digest(identity(privatePath(file))) !== digest(database)) fail('stage-files-identity');
      if (
        digest(identity(privatePath(owner, false, 2048))) !== digest(ownerIdentity) ||
        !readPrivate(owner, 2048).equals(marker)
      )
        fail('stage-files-owner');
      if (entries.has('journal.sqlite-journal'))
        privatePath(`${file}-journal`, false, databaseLimit * 2);
    };
    guard();
    if (mode === 'recover') {
      const bytes = readPrivate(file, databaseLimit);
      if (
        bytes.length < 4096 ||
        bytes.length % 4096 !== 0 ||
        bytes.subarray(0, 16).toString('ascii') !== 'SQLite format 3\0' ||
        bytes.readUInt16BE(16) !== 4096 ||
        bytes[18] !== 1 ||
        bytes[19] !== 1
      )
        fail('stage-files-header');
    }
    db = new DatabaseSync(file);
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=0;');
    if (mode === 'recover' && db.prepare('PRAGMA journal_mode').get()?.journal_mode !== 'delete')
      fail('stage-files-journal-mode');
    if (db.prepare('PRAGMA quick_check').get()?.quick_check !== 'ok') fail('stage-files-corrupt');
    if (db.prepare('PRAGMA page_size').get()?.page_size !== 4096) fail('stage-files-page-size');
    db.exec('PRAGMA max_page_count=32;');
    if (mode === 'recover') {
      const schema = db.prepare('SELECT name, type FROM sqlite_schema').all();
      if (digest(schema) !== digest([{ name: 'generated_stage_journal', type: 'table' }]))
        fail('stage-files-schema');
    }
    const journal =
      mode === 'create'
        ? GeneratedStageJournal.create(db, expected, { ...options, guard })
        : GeneratedStageJournal.reopen(db, expected, { ...options, guard });
    journal.snapshot();
    const fd = openSync(
      directory,
      constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
    );
    try {
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    const databaseHandle = db;
    return {
      journal,
      close() {
        if (closed) return;
        closed = true;
        try {
          databaseHandle.close();
        } finally {
          owners.delete(directory);
        }
      },
    };
  } catch (error) {
    try {
      db?.close();
    } finally {
      owners.delete(directory);
    }
    throw error;
  }
}
