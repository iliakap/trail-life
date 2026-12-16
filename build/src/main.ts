// Data build orchestrator: `pnpm build:data [--days N] [--start YYYY-MM-DD] [--out DIR] [--refresh]`.
//
// Steps run in order and share the output dir:
//   1. timetable (timetable.ts): day files + meta.json.gz; returns the manifest so far, the meta
//      and the departures per stop
//   2. trails (trails/index.ts): OSM + SRTM + that meta's stops -> trails.bin.gz
//   3. manifest.json is written last, with `trails` and the osm/srtm sources set by step 2
//
// --refresh downloads every source again (GTFS and the OSM extract; SRTM tiles never change).
// The cache dir is env TRAIL_CACHE_DIR, default <repo root>/.cache.
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import {
  describeFile,
  encodeManifest,
  MANIFEST_FILE_NAME,
  TRAILS_FILE_NAME,
} from '@trail-transit/shared';
import { cacheDir, DEFAULT_DATA_DIR, log, resolveUserPath } from './cache.ts';
import { buildTrails } from './trails/index.ts';
import { addDays, buildTimetables, todayIsrael } from './timetable.ts';

const { values } = parseArgs({
  options: {
    days: { type: 'string', default: '14' },
    start: { type: 'string' },
    out: { type: 'string' },
    refresh: { type: 'boolean', default: false },
  },
});
const days = Number(values.days);
if (!Number.isInteger(days) || days < 1 || days > 30) throw new Error('--days must be 1..30');
const start = values.start ?? todayIsrael();
if (!/^\d{4}-\d{2}-\d{2}$/.test(start) || addDays(start, 0) !== start)
  throw new Error('--start must be a date YYYY-MM-DD');
const outDir = values.out ? resolveUserPath(values.out) : DEFAULT_DATA_DIR;

log(`building ${String(days)} days from ${start} into ${outDir}`);
const { manifest, meta, stopDepartures } = await buildTimetables({
  start,
  days,
  outDir,
  refresh: values.refresh,
});

const trails = await buildTrails({
  meta,
  cacheDir: cacheDir(),
  outDir,
  refresh: values.refresh,
  stopDepartures,
  log,
});
const s = trails.stats.shipped;
log(
  `trails: ${String(s.pieces)} pieces, ${String(s.accessPoints)} access points, ` +
    `${String(s.sections)} sections (${String(trails.stats.loops)} loops, ` +
    `${String(trails.stats.seamSections)} sections across a loop's start)`,
);
manifest.trails = await describeFile(TRAILS_FILE_NAME, trails.gz);
manifest.sources.osm = trails.sources.osm;
manifest.sources.srtm = trails.sources.srtm;
manifest.builtAt = new Date().toISOString().replace(/\.\d+Z$/, 'Z');

await writeFile(join(outDir, MANIFEST_FILE_NAME), encodeManifest(manifest));
log(`wrote ${MANIFEST_FILE_NAME} (numbering ${manifest.numbering}); done`);
