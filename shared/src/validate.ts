// Tiny shape checks for JSON read from files or the network. Each throws a readable error
// naming the path of the bad value.

export class FormatError extends Error {
  override name = 'FormatError';
}

export function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

export function obj(v: unknown, path: string): Record<string, unknown> {
  if (!isObject(v)) throw new FormatError(`${path}: expected an object`);
  return v;
}

export function arr(v: unknown, path: string): unknown[] {
  if (!Array.isArray(v)) throw new FormatError(`${path}: expected an array`);
  return v;
}

export function str(v: unknown, path: string): string {
  if (typeof v !== 'string') throw new FormatError(`${path}: expected a string`);
  return v;
}

export function optStr(v: unknown, path: string): string | undefined {
  return v === undefined ? undefined : str(v, path);
}

export function num(v: unknown, path: string): number {
  if (typeof v !== 'number' || !Number.isFinite(v))
    throw new FormatError(`${path}: expected a number`);
  return v;
}

export function int(v: unknown, path: string, min = 0): number {
  const n = num(v, path);
  if (!Number.isInteger(n) || n < min)
    throw new FormatError(`${path}: expected an integer >= ${String(min)}`);
  return n;
}
