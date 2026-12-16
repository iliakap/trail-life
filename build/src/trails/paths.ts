// Default locations shared by the trail CLI, dev scripts and tests.
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** The repository root (this file is build/src/trails/paths.ts). */
export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');

/** The download cache: env TRAIL_CACHE_DIR, default <repo root>/.cache. */
export function defaultCacheDir(): string {
  return resolve(process.env.TRAIL_CACHE_DIR ?? join(REPO_ROOT, '.cache'));
}
