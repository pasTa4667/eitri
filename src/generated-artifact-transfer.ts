import { checksum } from './artifacts.ts';

const limits = Object.freeze({
  header: 512,
  path: 240,
  depth: 8,
  files: 128,
  fileBytes: 8 * 1024 ** 2,
  bytes: 32 * 1024 ** 2,
  wireBytes: 32 * 1024 ** 2 + 129 * 513,
});
type Artifact = { path: string; size: number; sha256: string; bytes: Buffer };

/**
 * Inert bytes only: canonical JSON header + LF, exact body + LF, then {"end":true} + LF.
 * This is not a validation result or proof of producer exit/cleanup/build provenance.
 * The caller must bound transport time and reap the entire producer before using these bytes.
 */
export class GeneratedArtifactReceiver {
  #state: 'header' | 'body' | 'separator' | 'end' | 'closed' = 'header';
  #header: number[] = [];
  #paths = new Set<string>();
  #spellings = new Map<string, string>();
  #files: Artifact[] = [];
  #body: Buffer = Buffer.alloc(0);
  #path = '';
  #offset = 0;
  #total = 0;
  #wire = 0;

  #reject(): never {
    this.#state = 'closed';
    this.#files = [];
    this.#body = Buffer.alloc(0);
    this.#header = [];
    this.#paths.clear();
    this.#spellings.clear();
    throw new Error('invalid-generated-artifact-transfer');
  }

  #readHeader() {
    const text = Buffer.from(this.#header).toString('utf8');
    this.#header = [];
    if (text === '{"end":true}') {
      if (!this.#files.length) this.#reject();
      this.#state = 'end';
      return;
    }
    let value: { path: unknown; size: unknown };
    try {
      value = JSON.parse(text);
    } catch {
      return this.#reject();
    }
    if (!value || typeof value !== 'object') return this.#reject();
    const { path, size } = value;
    if (
      typeof path !== 'string' ||
      path.length > limits.path ||
      path.split('/').length > limits.depth ||
      !/^(?:[A-Za-z0-9_-][A-Za-z0-9_.-]*\/)*[A-Za-z0-9_-][A-Za-z0-9_.-]*$/.test(path) ||
      typeof size !== 'number' ||
      !Number.isSafeInteger(size) ||
      size <= 0 ||
      size > limits.fileBytes ||
      text !== JSON.stringify({ path, size }) ||
      this.#paths.size >= limits.files ||
      this.#total + size > limits.bytes
    )
      return this.#reject();
    const key = path.toLowerCase();
    for (const existing of this.#paths)
      if (existing === key || existing.startsWith(`${key}/`) || key.startsWith(`${existing}/`))
        this.#reject();
    const segments = path.split('/');
    for (let depth = 1; depth <= segments.length; depth++) {
      const prefix = segments.slice(0, depth).join('/');
      const previous = this.#spellings.get(prefix.toLowerCase());
      if (previous !== undefined && previous !== prefix) this.#reject();
      this.#spellings.set(prefix.toLowerCase(), prefix);
    }
    this.#paths.add(key);
    this.#total += size;
    this.#path = path;
    this.#body = Buffer.alloc(size);
    this.#offset = 0;
    this.#state = 'body';
  }

  push(chunk: Uint8Array): void {
    if (this.#state === 'closed') this.#reject();
    if (!(chunk instanceof Uint8Array)) this.#reject();
    this.#wire += chunk.byteLength;
    if (this.#wire > limits.wireBytes) this.#reject();
    for (let offset = 0; offset < chunk.byteLength;) {
      if (this.#state === 'end') this.#reject();
      if (this.#state === 'body') {
        const count = Math.min(chunk.byteLength - offset, this.#body.length - this.#offset);
        this.#body.set(chunk.subarray(offset, offset + count), this.#offset);
        this.#offset += count;
        offset += count;
        if (this.#offset === this.#body.length) this.#state = 'separator';
      } else if (this.#state === 'separator') {
        if (chunk[offset++] !== 10) this.#reject();
        this.#files.push({
          path: this.#path,
          size: this.#body.length,
          sha256: checksum(this.#body),
          bytes: this.#body,
        });
        this.#body = Buffer.alloc(0);
        this.#state = 'header';
      } else {
        const byte = chunk[offset++];
        if (byte === 10) this.#readHeader();
        else {
          if (this.#header.length >= limits.header || byte < 32 || byte > 126) this.#reject();
          this.#header.push(byte);
        }
      }
    }
  }

  finish(): { kind: 'artifact-data-only'; files: Artifact[] } {
    if (this.#state !== 'end') this.#reject();
    this.#state = 'closed';
    const files = this.#files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
    this.#files = [];
    this.#paths.clear();
    this.#spellings.clear();
    return { kind: 'artifact-data-only', files };
  }
}
