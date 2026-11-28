// Bounded JSON value parsers shared by the observation protocol, the run journal and the validator.
import { digest, fail, uuid } from '../../domain.ts';

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export type ObjectValue = { [key: string]: Json };
export const same = (a: unknown, b: unknown) => digest(a) === digest(b);
export function object(value: unknown): ObjectValue {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    return fail('invalid-frozen-browser-record');
  return value as ObjectValue;
}
export function exact(value: unknown, keys: string[]): ObjectValue {
  const r = object(value);
  if (!same(Object.keys(r).sort(), [...keys].sort())) fail('invalid-frozen-browser-fields');
  return r;
}
export function string(value: unknown, max = 1024): string {
  if (typeof value !== 'string' || !value.isWellFormed() || Buffer.byteLength(value) > max)
    return fail('invalid-frozen-browser-string');
  return value;
}
export function integer(value: unknown, min = 0, max = Number.MAX_SAFE_INTEGER): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max)
    return fail('invalid-frozen-browser-number');
  return value;
}
export function array(value: unknown, max: number): Json[] {
  if (!Array.isArray(value) || value.length > max) return fail('invalid-frozen-browser-array');
  return value;
}
export function id(value: unknown): string {
  if (!uuid(value) || value !== value.toLowerCase()) return fail('invalid-frozen-browser-id');
  return value;
}
export function imageId(value: unknown): string {
  const s = string(value, 71);
  if (!/^sha256:[a-f0-9]{64}$/.test(s)) fail('invalid-image-id');
  return s;
}
export function containerId(value: unknown): string {
  const s = string(value, 64);
  if (!/^[a-f0-9]{64}$/.test(s)) fail('invalid-container-id');
  return s;
}
export function parseJson(bytes: Buffer | string): unknown {
  return JSON.parse(
    typeof bytes === 'string' ? bytes : new TextDecoder('utf-8', { fatal: true }).decode(bytes),
  );
}
