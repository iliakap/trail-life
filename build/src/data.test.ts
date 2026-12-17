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
  decodeShapes,
  decodeTimetable,
  fastMeters,
  legPath,
  decodeTrails,
  gunzip,
  isoToDateNumber,
  MANIFEST_FILE_NAME,
  sha256Hex,
  SHAPES_FILE_NAME,
  TRAILS_FILE_NAME,
} from '@trail-transit/shared';
import { testDataDir } from './cache.ts';
import { addDays } from './timetable.ts';

const dir = testDataDir();
const present = existsSync(join(dir, MANIFEST_FILE_NAME));
const MAX_DAY_BYTES = 5_000_000;
/** The shapes file is one download for every day (TECH_DESIGN §5.3): keep it well under 2 MB. */
const MAX_SHAPES_BYTES = 2_000_000;

const read = (path: string) => new Uint8Array(readFileSync(join(dir, path)));

describe.skipIf(!present)(`built data in ${dir}`, () => {
  // Read lazily: describe bodies run even when skipped.
  const load = () => decodeManifest(read(MANIFEST_FILE_NAME));

  it('has the files the manifest lists, with matching hashes', async () => {
    const manifest = load();
    expect(manifest.days.length).toBeGreaterThan(0);
    expect(manifest.trails?.path).toBe(TRAILS_FILE_NAME);
    expect(Object.keys(manifest.sources).sort()).toEqual(['gtfs', 'osm', 'srtm']);
    expect(manifest.shapes?.path).toBe(SHAPES_FILE_NAME);
    const files = [manifest.meta, ...manifest.days.map((d) => d.file)];
    if (manifest.trails) files.push(manifest.trails);
    if (manifest.shapes) files.push(manifest.shapes);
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

  it('the shapes fit the numbering and draw most patterns, starting and ending at their stops', async () => {
    const manifest = load();
    const meta = decodeMeta(await gunzip(read(manifest.meta.path)));
    const file = manifest.shapes;
    if (!file) throw new Error('no shapes in the manifest');
    expect(file.bytes).toBeLessThanOrEqual(MAX_SHAPES_BYTES);
    const shapes = decodeShapes(await gunzip(read(file.path)));
    expect(checkDataset(manifest, meta, undefined, undefined, shapes)).toEqual([]);
    const day = manifest.days[0];
    if (!day) throw new Error('no days');
    const tt = decodeTimetable(await gunzip(read(day.file.path)));
    const stopLat = meta.stops.map((s) => s.lat);
    const stopLon = meta.stops.map((s) => s.lon);
    const P = tt.patternStopStart.length - 1;
    let full = 0;
    for (let p = 0; p < P; p++) {
      const stops = tt.patternStops.subarray(tt.patternStopStart[p], tt.patternStopStart[p + 1]);
      const path = legPath(shapes, stops, stopLat, stopLon);
      if (path.straight > 0) continue;
      full++;
      // A ride drawn along shapes starts near its first stop and ends near its last.
      const n = path.line.length;
      const a = stops[0] ?? 0;
      const b = stops[stops.length - 1] ?? 0;
      const near = (i: number, s: number) =>
        fastMeters(path.line[i] ?? 0, path.line[i + 1] ?? 0, stopLat[s] ?? 0, stopLon[s] ?? 0);
      expect(near(0, a), `pattern ${String(p)}`).toBeLessThan(150);
      expect(near(n - 2, b), `pattern ${String(p)}`).toBeLessThan(150);
    }
    // 95% on 2026-12-17 (trains have no shapes in the feed).
    expect(full / P).toBeGreaterThan(0.9);
  });
});
