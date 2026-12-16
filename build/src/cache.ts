// Where the build keeps downloaded sources. Layout of the cache dir:
//   mot/        GTFS feed (gtfs.ts)
//   geofabrik/  OSM extracts (trail build)
//   dem/        SRTM tiles
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Repository root (this file is build/src/cache.ts). */
export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

/** The cache dir: env TRAIL_CACHE_DIR, default `<repo root>/.cache`. */
export function cacheDir(): string {
  const env = process.env.TRAIL_CACHE_DIR;
  return env ? resolve(env) : join(REPO_ROOT, '.cache');
}

/** Resolve a user-given path against the directory the command was started in (pnpm sets INIT_CWD). */
export function resolveUserPath(path: string): string {
  return resolve(process.env.INIT_CWD ?? process.cwd(), path);
}

/** Where `pnpm build:data` writes by default: `<repo root>/dist/data`. */
export const DEFAULT_DATA_DIR = join(REPO_ROOT, 'dist/data');

/** The data dir the tests read: env TRAIL_DATA_DIR (resolved like a user path), else DEFAULT_DATA_DIR. */
export function testDataDir(): string {
  const env = process.env.TRAIL_DATA_DIR;
  return env ? resolveUserPath(env) : DEFAULT_DATA_DIR;
}

const t0 = performance.now();
/** Log a line prefixed with the seconds since the process started. */
export function log(msg: string): void {
  console.log(`[${((performance.now() - t0) / 1000).toFixed(1)}s] ${msg}`);
}
