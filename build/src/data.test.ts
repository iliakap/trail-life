// Checks the files `pnpm build:data` wrote: manifest, meta, trails and every day file agree and
// are sound. (trails/output.test.ts checks the trails file itself.)
// Data dir: env TRAIL_DATA_DIR, default `<repo root>/dist/data`. Skips when there is no manifest,
// so a fresh clone's `pnpm check` passes.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  checkDataset,
  checkTimetable,
  decodeManifest,
  decodeMeta,
  decodeTimetable,
  decodeTrails,
  gunzip,
  isoToDateNumber,
  MANIFEST_FILE_NAME,
  sha256Hex,
  TRAILS_FILE_NAME,
} from '@trail-transit/shared';
import { testDataDir } from './cache.ts';
import { addDays } from './timetable.ts';

const dir = testDataDir();
const present = existsSync(join(dir, MANIFEST_FILE_NAME));
const MAX_DAY_BYTES = 5_000_000;

const read = (path: string) => new Uint8Array(readFileSync(join(dir, path)));

describe.skipIf(!present)(`built data in ${dir}`, () => {
  // Read lazily: describe bodies run even when skipped.
  const load = () => decodeManifest(read(MANIFEST_FILE_NAME));

  it('has the files the manifest lists, with matching hashes', async () => {
    const manifest = load();
    expect(manifest.days.length).toBeGreaterThan(0);
    expect(manifest.trails?.path).toBe(TRAILS_FILE_NAME);
    expect(Object.keys(manifest.sources).sort()).toEqual(['gtfs', 'osm', 'srtm']);
    const files = [manifest.meta, ...manifest.days.map((d) => d.file)];
    if (manifest.trails) files.push(manifest.trails);
    for (const f of files) {
      const bytes = read(f.path);
      expect(bytes.length, f.path).toBe(f.bytes);
      expect(await sha256Hex(bytes), f.path).toBe(f.sha256);
    }
  });

  it('meta agrees with the manifest and names every stop and route', async () => {
    const manifest = load();
    const meta = decodeMeta(await gunzip(read(manifest.meta.path)));
    expect(checkDataset(manifest, meta)).toEqual([]);
    expect(meta.stops.length).toBe(manifest.stopCount);
    expect(meta.routes.length).toBe(manifest.routeCount);
    expect(meta.stops.every((s) => s.name !== '')).toBe(true);
    expect(meta.routes.every((r) => r.shortName !== '' || r.longName !== '')).toBe(true);
  });

  it('every day file is sound and fits the shared numbering, with meta and trails', async () => {
    const manifest = load();
    const meta = decodeMeta(await gunzip(read(manifest.meta.path)));
    const trails = decodeTrails(await gunzip(read(manifest.trails?.path ?? TRAILS_FILE_NAME)));
    expect(checkDataset(manifest, meta, trails)).toEqual([]);
    // Consecutive dates (a build of N days lists N of them).
    manifest.days.forEach((day, i) => {
      expect(day.date).toBe(addDays(manifest.days[0]?.date ?? '', i));
    });
    for (const day of manifest.days) {
      const bytes = read(day.file.path);
      expect(bytes.length, day.file.path).toBeLessThanOrEqual(MAX_DAY_BYTES);
      const tt = decodeTimetable(await gunzip(bytes));
      expect(tt.date).toBe(isoToDateNumber(day.date));
      expect(tt.stopCount, day.date).toBe(meta.stops.length);
      expect(checkTimetable(tt), day.date).toEqual([]);
      expect(checkDataset(manifest, meta, trails, tt), day.date).toEqual([]);
      for (let s = 0; s < tt.stopCount; s += 997) {
        expect(tt.stopLat[s]).toBeCloseTo(meta.stops[s]?.lat ?? NaN, 3);
        expect(tt.stopLon[s]).toBeCloseTo(meta.stops[s]?.lon ?? NaN, 3);
      }
    }
  });
});
