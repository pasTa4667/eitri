import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { generatedArtifactFrames } from './generated-build.mjs';

const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
const mime = new Map([
  ['html', 'text/html; charset=utf-8'],
  ['js', 'text/javascript; charset=utf-8'],
  ['css', 'text/css; charset=utf-8'],
  ['json', 'application/json'],
  ['svg', 'image/svg+xml'],
  ['png', 'image/png'],
  ['jpg', 'image/jpeg'],
  ['jpeg', 'image/jpeg'],
  ['webp', 'image/webp'],
  ['ico', 'image/x-icon'],
]);
const routes = new Set([
  '/',
  '/render-error',
  '/click-error',
  '/async-error',
  '/cart-total',
  '/expected-validation',
  '/transient-upstream',
]);

// Only artifact DATA enters this process. Never import a project config/module or run preview.
// The caller owns the immutable manifest, isolated container and absolute stage deadline.
export function createStaticArtifactServer(root, expected) {
  const mismatch = () => {
    throw new Error('static-artifact-mismatch');
  };
  if (!Array.isArray(expected) || !expected.length || expected.length > 128) mismatch();
  const frames = generatedArtifactFrames(root);
  const files = new Map();
  const inventory = [];
  for (const frame of frames) {
    const header = JSON.parse(frame.toString());
    if (header.end === true) break;
    const bytes = frames.next().value;
    frames.next(); // The trusted sender's body separator.
    inventory.push({ path: header.path, size: bytes.length, sha256: hash(bytes) });
    files.set('/' + header.path, {
      bytes,
      type: mime.get(header.path.split('.').at(-1)) ?? 'application/octet-stream',
    });
  }
  const order = (a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  if (
    JSON.stringify(inventory) !== JSON.stringify([...expected].sort(order)) ||
    !files.has('/index.html')
  )
    mismatch();
  let requests = 0;
  let sent = 0;
  const server = createServer(
    { requestTimeout: 2000, headersTimeout: 2000, connectionsCheckingInterval: 1000 },
    (request, response) => {
      if (++requests > 256) {
        response.writeHead(429).end();
        return;
      }
      const path = request.url;
      const file =
        request.method === 'GET' && !/[?%\\]/.test(path)
          ? files.get(routes.has(path) ? '/index.html' : path)
          : undefined;
      if (!file) {
        response.writeHead(404).end();
        return;
      }
      sent += file.bytes.length;
      if (sent > 32 * 1024 ** 2) {
        response.writeHead(429).end();
        return;
      }
      response.writeHead(200, {
        'content-type': file.type,
        'content-length': file.bytes.length,
        'x-content-type-options': 'nosniff',
        'cache-control': 'no-store',
        'content-security-policy': "worker-src 'none'; object-src 'none'; base-uri 'none'",
      });
      response.end(file.bytes);
    },
  );
  server.maxConnections = 16;
  return { server, inventory };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (
    process.cwd() !== '/home/pwuser/observer' ||
    process.getuid() !== 1001 ||
    process.execArgv.length
  )
    throw new Error('generated-static-container-required');
  const expected = JSON.parse(readFileSync('/opt/artifact-manifest.json', 'utf8'));
  const { server, inventory } = createStaticArtifactServer('/artifacts', expected);
  writeFileSync(
    '/tmp/built-manifest.json',
    JSON.stringify({ version: 1, files: inventory, digest: hash(JSON.stringify(inventory)) }),
    { flag: 'wx', mode: 0o600 },
  );
  server.listen(4173, '127.0.0.1');
}
