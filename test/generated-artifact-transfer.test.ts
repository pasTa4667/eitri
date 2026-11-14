import assert from 'node:assert/strict';
import test from 'node:test';
import { checksum } from '../src/artifacts.ts';
import { GeneratedArtifactReceiver } from '../src/generated-artifact-transfer.ts';

const header = (path: string, size: number) => Buffer.from(`${JSON.stringify({ path, size })}\n`);
const end = Buffer.from('{"end":true}\n');
const file = (path: string, bytes: Buffer) =>
  Buffer.concat([header(path, bytes.length), bytes, Buffer.from('\n')]);
const capture = (bytes: Buffer) => {
  const receiver = new GeneratedArtifactReceiver();
  receiver.push(bytes);
  return receiver.finish();
};

test('receives binary artifacts across every framing split; hashes bytes without executing them', () => {
  const source = Buffer.concat([Buffer.from('process.exit(99);'), Buffer.from([0, 255, 10])]);
  const wire = Buffer.concat([file('assets/index.js', source), end]);
  for (let split = 0; split <= wire.length; split++) {
    const receiver = new GeneratedArtifactReceiver();
    receiver.push(wire.subarray(0, split));
    receiver.push(wire.subarray(split));
    const result = receiver.finish();
    assert.equal(result.kind, 'artifact-data-only');
    assert.deepEqual(result.files, [
      { path: 'assets/index.js', size: source.length, sha256: checksum(source), bytes: source },
    ]);
    assert.throws(() => receiver.finish());
    assert.throws(() => receiver.push(end));
  }
  const receiver = new GeneratedArtifactReceiver();
  for (const byte of wire) receiver.push(Uint8Array.of(byte));
  assert.deepEqual(receiver.finish(), capture(wire));
});

test('rejects every truncated prefix, trailing data, noncanonical headers and archive metadata', () => {
  const wire = Buffer.concat([file('index.html', Buffer.from('ok')), end]);
  for (let length = 0; length < wire.length; length++)
    assert.throws(() => capture(wire.subarray(0, length)));
  for (const invalid of [
    Buffer.concat([wire, end]),
    Buffer.concat([wire, Buffer.from('\n')]),
    Buffer.from('{"path":"a","path":"b","size":1}\nx\n{"end":true}\n'),
    Buffer.from('{"size":1,"path":"a"}\nx\n{"end":true}\n'),
    Buffer.from('{"path":"a","size":1,"type":"symlink","target":"/etc/passwd"}\nx\n'),
    Buffer.from('{"path":"a","size":1}\nx!{"end":true}\n'),
    Buffer.from('x'.repeat(513)),
    Buffer.from('{"end":true}\n'),
  ]) {
    const receiver = new GeneratedArtifactReceiver();
    assert.throws(() => {
      receiver.push(invalid);
      receiver.finish();
    });
    assert.throws(() => receiver.push(wire), 'failure poisons receiver');
    assert.throws(() => receiver.finish());
  }
});

test('rejects path aliases, collisions, special entries, excess depth and unsafe sizes', () => {
  for (const path of [
    '../x',
    '/x',
    'a/../x',
    'a//b',
    'a\\b',
    '.hidden',
    'a/./b',
    'a\0b',
    'café.js',
    'café.js',
    'a/'.repeat(8) + 'b',
    'x'.repeat(241),
  ])
    assert.throws(() => capture(Buffer.concat([file(path, Buffer.from('x')), end])));
  for (const paths of [
    ['a', 'a'],
    ['a', 'A'],
    ['a', 'a/b'],
    ['a/b', 'a'],
    ['a/b', 'A/B'],
    ['assets/a.js', 'Assets/b.js'],
    ['a/B/x', 'a/b/y'],
  ])
    assert.throws(() =>
      capture(Buffer.concat([...paths.map((p) => file(p, Buffer.from('x'))), end])),
    );
  for (const size of [0, -1, 1.5, Number.MAX_SAFE_INTEGER, 8 * 1024 ** 2 + 1])
    assert.throws(() => capture(header('a', size)));
});

test('enforces file-count and aggregate ceilings before accepting bodies; permits exact limits', () => {
  const body = Buffer.alloc(8 * 1024 ** 2, 42);
  const receiver = new GeneratedArtifactReceiver();
  for (let i = 0; i < 4; i++) receiver.push(file(`asset${i}`, body));
  assert.throws(() => receiver.push(header('overflow', 1)));
  const exact = new GeneratedArtifactReceiver();
  for (let i = 0; i < 4; i++) exact.push(file(`asset${i}`, body));
  exact.push(end);
  assert.equal(
    exact.finish().files.reduce((total, f) => total + f.size, 0),
    32 * 1024 ** 2,
  );
  const count = new GeneratedArtifactReceiver();
  for (let i = 0; i < 128; i++) count.push(file(`asset${i}`, Buffer.from('x')));
  assert.throws(() => count.push(header('overflow', 1)));
  assert.throws(() => new GeneratedArtifactReceiver().push(Buffer.alloc(33 * 1024 ** 2)));
});

test('detaches transport buffers and sorts output without treating supplied hashes or verdicts as authority', () => {
  const input = Buffer.concat([
    file('z.js', Buffer.from('z')),
    file('a.js', Buffer.from('a')),
    end,
  ]);
  const receiver = new GeneratedArtifactReceiver();
  receiver.push(input);
  input.fill(0);
  const result = receiver.finish();
  assert.deepEqual(
    result.files.map((f) => [f.path, f.bytes.toString()]),
    [
      ['a.js', 'a'],
      ['z.js', 'z'],
    ],
  );
  for (const extra of [{ sha256: 'a'.repeat(64) }, { passed: true }, { mode: 0o777 }])
    assert.throws(() =>
      capture(Buffer.from(`${JSON.stringify({ path: 'a', size: 1, ...extra })}\nx\n${end}`)),
    );
});
