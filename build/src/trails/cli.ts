// Standalone trail build.
// usage: pnpm --filter @trail-transit/build trails --meta <meta.json[.gz]> --out <dir>
//          [--cache <dir>] [--refresh]
// The cache defaults to env TRAIL_CACHE_DIR, else <repo root>/.cache.
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { gunzipSync } from 'node:zlib';
import { decodeMeta } from '@trail-transit/shared';
import { buildTrails } from './index.ts';
import { defaultCacheDir } from './paths.ts';

const { values } = parseArgs({
  options: {
    meta: { type: 'string' },
    out: { type: 'string' },
    cache: { type: 'string' },
    refresh: { type: 'boolean', default: false },
  },
});
if (values.meta === undefined || values.out === undefined) {
  console.error('usage: trails --meta <meta.json[.gz]> --out <dir> [--cache <dir>] [--refresh]');
  process.exit(2);
}
const t0 = performance.now();
const log = (msg: string) => {
  console.log(`[${((performance.now() - t0) / 1000).toFixed(1)}s] ${msg}`);
};
const raw = readFileSync(resolve(values.meta));
const meta = decodeMeta(values.meta.endsWith('.gz') ? gunzipSync(raw) : raw);
const result = await buildTrails({
  meta,
  cacheDir: values.cache === undefined ? defaultCacheDir() : resolve(values.cache),
  outDir: resolve(values.out),
  refresh: values.refresh,
  log,
});
console.log(
  JSON.stringify({ stats: result.stats, sizes: result.sizes, seconds: result.seconds }, null, 2),
);
