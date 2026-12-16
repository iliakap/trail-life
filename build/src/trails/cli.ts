// Standalone trail build: rebuilds only trails.bin.gz (`pnpm build:data` runs this step too,
// and also updates manifest.json, which this CLI doesn't touch).
// usage: pnpm --filter @trail-transit/build trails --meta <meta.json[.gz]> --out <dir>
//          [--cache <dir>] [--refresh]
// The cache defaults to env TRAIL_CACHE_DIR, else <repo root>/.cache. Relative paths are
// resolved against the directory the command was started in (not build/, where pnpm runs it).
// When a manifest.json lies next to the meta, its day files give the departures per stop that
// choose the stops of crowded access points, as in `pnpm build:data`; otherwise the nearest.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { parseArgs } from 'node:util';
import { gunzipSync } from 'node:zlib';
import {
  decodeManifest,
  decodeMeta,
  decodeTimetable,
  MANIFEST_FILE_NAME,
} from '@trail-transit/shared';
import { cacheDir, log, resolveUserPath } from '../cache.ts';
import { addBoardableDepartures } from './departures.ts';
import { buildTrails } from './index.ts';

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
const metaPath = resolveUserPath(values.meta);
const raw = readFileSync(metaPath);
const meta = decodeMeta(metaPath.endsWith('.gz') ? gunzipSync(raw) : raw);

let stopDepartures: Float64Array | undefined;
const manifestPath = join(dirname(metaPath), MANIFEST_FILE_NAME);
if (existsSync(manifestPath)) {
  const manifest = decodeManifest(readFileSync(manifestPath));
  if (manifest.numbering === meta.numbering) {
    const departures = new Float64Array(meta.stops.length);
    for (const day of manifest.days) {
      const tt = decodeTimetable(
        gunzipSync(readFileSync(join(dirname(manifestPath), day.file.path))),
      );
      addBoardableDepartures(tt, departures);
    }
    stopDepartures = departures;
    log(`departures per stop from the ${String(manifest.days.length)} days in ${manifestPath}`);
  }
}
if (!stopDepartures)
  log('no matching manifest next to the meta: access points keep the nearest stops');

const result = await buildTrails({
  meta,
  cacheDir: values.cache === undefined ? cacheDir() : resolveUserPath(values.cache),
  outDir: resolveUserPath(values.out),
  refresh: values.refresh,
  ...(stopDepartures ? { stopDepartures } : {}),
  log,
});
console.log(
  JSON.stringify({ stats: result.stats, sizes: result.sizes, seconds: result.seconds }, null, 2),
);
