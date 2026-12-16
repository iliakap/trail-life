// Data build orchestrator: `pnpm build:data [--days N] [--start YYYY-MM-DD] [--out DIR] [--refresh]`.
//
// Steps run in order and share the output dir:
//   1. timetable (timetable.ts): day files + meta.json.gz, returns the manifest so far
//   2. trails   (TODO, integration): reads the meta.json.gz just written, writes trails.bin.gz
//   3. manifest.json is written last, with `trails` set by step 2
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { encodeManifest, MANIFEST_FILE_NAME } from '@trail-transit/shared';
import { log, REPO_ROOT, resolveUserPath } from './cache.ts';
import { addDays, buildTimetables, todayIsrael } from './timetable.ts';

const { values } = parseArgs({
  options: {
    days: { type: 'string', default: '3' },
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
const outDir = values.out ? resolveUserPath(values.out) : join(REPO_ROOT, 'dist/data');

log(`building ${String(days)} days from ${start} into ${outDir}`);
const { manifest } = await buildTimetables({ start, days, outDir, refresh: values.refresh });

// TODO(integration): trails step. Run it here, after the timetable and before the manifest is
// written: it reads the stops from the `meta` returned above (or outDir/meta.json.gz), writes
// trails.bin.gz into outDir and sets `manifest.trails = await describeFile(TRAILS_FILE_NAME, bytes)`.

await writeFile(join(outDir, MANIFEST_FILE_NAME), encodeManifest(manifest));
log(`wrote ${MANIFEST_FILE_NAME}; done`);
