// Deterministic ustar/pax archive for the COPY-only Docker build context, bounded by the context limit.
import { fail } from '../../domain.ts';
import { limits } from './configuration.ts';

export function tar(files: { path: string; bytes: Buffer; directory?: boolean }[]): Buffer {
  const chunks: Buffer[] = [];
  let total = 1024;
  const append = (bytes: Buffer) => {
    total += bytes.length;
    if (total > limits.context) fail('copy-context-limit');
    chunks.push(bytes);
  };
  const header = (name: string, size: number, mode: number, type: string) => {
    const b = Buffer.alloc(512);
    b.write(name, 0, 100, 'utf8');
    const octal = (n: number, offset: number, width: number) =>
      b.write(`${n.toString(8).padStart(width - 1, '0')}\0`, offset, width, 'ascii');
    octal(mode, 100, 8);
    octal(1001, 108, 8);
    octal(1001, 116, 8);
    octal(size, 124, 12);
    octal(0, 136, 12);
    b.fill(32, 148, 156);
    b.write(type, 156);
    b.write('ustar\0', 257);
    b.write('00', 263);
    const sum = b.reduce((n, byte) => n + byte, 0);
    b.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148, 8);
    return b;
  };
  for (const [index, file] of files.entries()) {
    const path = file.directory ? `${file.path}/` : file.path;
    const extended = Buffer.byteLength(path) > 100 || !/^[\x20-\x7e]+$/.test(path);
    if (extended) {
      let line = ` path=${path}\n`;
      let length = Buffer.byteLength(line) + 1;
      while (length !== Buffer.byteLength(line) + String(length).length)
        length = Buffer.byteLength(line) + String(length).length;
      line = `${length}${line}`;
      const pax = Buffer.from(line);
      append(header(`pax-${index}`, pax.length, 0o444, 'x'));
      append(pax);
      append(Buffer.alloc((512 - (pax.length % 512)) % 512));
    }
    append(
      header(
        extended ? `entry-${index}` : path,
        file.bytes.length,
        file.directory ? 0o555 : 0o444,
        file.directory ? '5' : '0',
      ),
    );
    append(file.bytes);
    append(Buffer.alloc((512 - (file.bytes.length % 512)) % 512));
  }
  chunks.push(Buffer.alloc(1024));
  return Buffer.concat(chunks, total);
}
