// Container-only build entrypoint. Exported framing helper handles inert temporary data in tests.
// Everything emitted is artifact data, not an honest-build assertion or acceptance verdict.
import {
  constants,
  lstatSync,
  opendirSync,
  openSync,
  fstatSync,
  readSync,
  readFileSync,
  closeSync,
} from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { createHash } from 'node:crypto';

const refuse = () => {
  throw new Error('invalid-generated-build-artifacts');
};

// Same wire ceilings as GeneratedArtifactReceiver; the receiving host independently enforces them.
export function* generatedArtifactFrames(root) {
  if (!lstatSync(root).isDirectory() || lstatSync(root).isSymbolicLink()) refuse();
  const files = [];
  let total = 0;
  let entries = 0;
  const walk = (directory, prefix = '') => {
    const handle = opendirSync(directory);
    try {
      let entry;
      while ((entry = handle.readSync()) !== null) {
        const name = entry.name;
        const path = prefix + name;
        if (
          ++entries > 1024 ||
          path.length > 240 ||
          path.split('/').length > 8 ||
          !/^[A-Za-z0-9_-][A-Za-z0-9_.-]*$/.test(name)
        )
          refuse();
        const stat = lstatSync(join(root, path));
        if (stat.isDirectory()) walk(join(root, path), path + '/');
        else {
          if (
            !stat.isFile() ||
            stat.nlink !== 1 ||
            stat.size <= 0 ||
            stat.size > 8 * 1024 ** 2 ||
            files.length >= 128 ||
            (total += stat.size) > 32 * 1024 ** 2
          )
            refuse();
          files.push({ path, stat });
        }
      }
    } finally {
      handle.closeSync();
    }
  };
  walk(root);
  if (!files.length) refuse();
  for (const { path, stat } of files.sort((a, b) =>
    a.path < b.path ? -1 : a.path > b.path ? 1 : 0,
  )) {
    const fd = openSync(
      join(root, path),
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    try {
      const current = fstatSync(fd);
      if (
        !current.isFile() ||
        current.nlink !== 1 ||
        current.dev !== stat.dev ||
        current.ino !== stat.ino ||
        current.size !== stat.size
      )
        refuse();
      // Read at most the inventoried size; never readFile an actively growing candidate file.
      const bytes = Buffer.alloc(stat.size);
      let offset = 0;
      while (offset < bytes.length) {
        const count = readSync(fd, bytes, offset, bytes.length - offset, offset);
        if (!count) refuse();
        offset += count;
      }
      yield Buffer.from(JSON.stringify({ path, size: bytes.length }) + '\n');
      yield bytes;
      yield Buffer.from('\n');
    } finally {
      closeSync(fd);
    }
  }
  yield Buffer.from('{"end":true}\n');
}

// Main is deliberately fixed, not package scripts, caller argv, shell or candidate commands.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.cwd() !== '/home/pwuser/snapshot' || process.getuid() !== 1001)
    throw new Error('generated-build-container-required');
  const manifest = JSON.parse(readFileSync('/opt/frozen-manifest.json', 'utf8'));
  for (const file of manifest) {
    const path = join(process.cwd(), file.path);
    const stat = lstatSync(path);
    const bytes = readFileSync(path);
    if (
      !stat.isFile() ||
      stat.nlink !== 1 ||
      stat.mode & 0o222 ||
      bytes.length !== file.size ||
      createHash('sha256').update(bytes).digest('hex') !== file.sha256
    )
      throw new Error('generated-build-input-mismatch');
  }
  const built = spawnSync(
    '/usr/local/bin/node',
    [
      '--input-type=module',
      '-e',
      `
    const { build } = await import('/home/pwuser/node_modules/vite/dist/node/index.js');
    await build({ root: '/home/pwuser/snapshot', configFile: '/home/pwuser/snapshot/vite.config.js',
      configLoader: 'native', cacheDir: '/tmp/vite-cache', envFile: false, logLevel: 'silent',
      build: { outDir: '/tmp/dist', emptyOutDir: true } });
  `,
    ],
    { stdio: ['ignore', 2, 2] },
  );
  if (built.error || built.signal || built.status !== 0)
    throw new Error('generated-project-build-failed');
  for (const frame of generatedArtifactFrames('/tmp/dist'))
    if (!process.stdout.write(frame)) await once(process.stdout, 'drain');
}
