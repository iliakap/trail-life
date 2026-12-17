// Pure helpers of the service worker's data cache (kept apart from sw.ts so they are tested).
import { dataFileUrl, type FileRef } from '../loader/urls.ts';

function isFileRef(x: unknown): x is FileRef {
  if (typeof x !== 'object' || x === null) return false;
  const o = x as Record<string, unknown>;
  return typeof o.path === 'string' && typeof o.sha256 === 'string';
}

/**
 * The URLs the manifest names: meta, trails, shapes and every day file, versioned as the loader asks for
 * them (dataFileUrl). Anything else in the data cache is stale: an older build, or a day that
 * has dropped out of the manifest. Throws if the JSON is not a manifest.
 */
export function manifestDataUrls(manifestUrl: string, manifest: unknown): Set<string> {
  if (typeof manifest !== 'object' || manifest === null) throw new Error('not a manifest');
  const m = manifest as Record<string, unknown>;
  if (!isFileRef(m.meta) || !Array.isArray(m.days)) throw new Error('not a manifest');
  const refs: FileRef[] = [m.meta];
  if (isFileRef(m.trails)) refs.push(m.trails);
  if (isFileRef(m.shapes)) refs.push(m.shapes);
  for (const d of m.days as unknown[]) {
    const file = (d as { file?: unknown } | null)?.file;
    if (isFileRef(file)) refs.push(file);
  }
  return new Set(refs.map((f) => dataFileUrl(manifestUrl, f)));
}

/** The cached URLs to delete: those not in `valid`. */
export function staleUrls(cached: readonly string[], valid: ReadonlySet<string>): string[] {
  return cached.filter((u) => !valid.has(u));
}

/** The version a data URL asks for: its `?v=` (first 16 hex of the sha256), or undefined. */
export function requestedVersion(url: string): string | undefined {
  return new URL(url).searchParams.get('v') ?? undefined;
}

/**
 * True when `bytes` are the file the URL names: their SHA-256 starts with the URL's `?v=`.
 * A stale manifest can name `?v=old` while the host (which ignores the query) serves the new
 * file; such a response must not be cached under the old URL.
 */
export async function matchesRequestedVersion(url: string, bytes: Uint8Array): Promise<boolean> {
  const v = requestedVersion(url);
  if (v === undefined) return false;
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new Uint8Array(bytes)));
  const hex = Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('');
  return hex.startsWith(v);
}
