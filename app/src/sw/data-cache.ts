// Pure helpers of the service worker's data cache (kept apart from sw.ts so they are tested).
import { dataFileUrl, type FileRef } from '../loader/urls.ts';

function isFileRef(x: unknown): x is FileRef {
  if (typeof x !== 'object' || x === null) return false;
  const o = x as Record<string, unknown>;
  return typeof o.path === 'string' && typeof o.sha256 === 'string';
}

/**
 * The URLs the manifest names: meta, trails and every day file, versioned as the loader asks for
 * them (dataFileUrl). Anything else in the data cache is stale: an older build, or a day that
 * has dropped out of the manifest. Throws if the JSON is not a manifest.
 */
export function manifestDataUrls(manifestUrl: string, manifest: unknown): Set<string> {
  if (typeof manifest !== 'object' || manifest === null) throw new Error('not a manifest');
  const m = manifest as Record<string, unknown>;
  if (!isFileRef(m.meta) || !Array.isArray(m.days)) throw new Error('not a manifest');
  const refs: FileRef[] = [m.meta];
  if (isFileRef(m.trails)) refs.push(m.trails);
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
