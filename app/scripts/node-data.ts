// Read a built data folder (dist/data) in Node, for tests and dev scripts.
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { gunzipSync } from 'node:zlib';
import {
  buildIndex,
  decodeManifest,
  decodeMeta,
  decodeTimetable,
  decodeTrails,
  MANIFEST_FILE_NAME,
  prepareTrails,
  type Manifest,
  type SearchContext,
} from '@trail-transit/shared';

/** TRAIL_DATA_DIR, or <repo>/dist/data. */
export function dataDir(): string {
  return resolve(process.env.TRAIL_DATA_DIR ?? join(import.meta.dirname, '../../dist/data'));
}

/** The manifest of a data folder, or undefined when there's no built data there. */
export function readManifest(dir = dataDir()): Manifest | undefined {
  const path = join(dir, MANIFEST_FILE_NAME);
  if (!existsSync(path)) return undefined;
  return decodeManifest(readFileSync(path));
}

/** Read one file of a data folder as served (gzipped files stay gzipped). */
export function readDataFile(dir: string, path: string): Uint8Array {
  return new Uint8Array(readFileSync(join(dir, path)));
}

/** Decode and index one day of a data folder, as the app's engine does. */
export function loadSearchContext(dir: string, manifest: Manifest, date: string): SearchContext {
  const read = (p: string) => new Uint8Array(gunzipSync(readFileSync(join(dir, p))));
  const day = manifest.days.find((d) => d.date === date);
  if (!day) throw new Error(`${date} is not in ${dir}`);
  if (!manifest.trails) throw new Error(`no trails in ${dir}`);
  const meta = decodeMeta(read(manifest.meta.path));
  const trails = decodeTrails(read(manifest.trails.path));
  const tt = decodeTimetable(read(day.file.path));
  return { meta, trails: prepareTrails(trails, meta.stops), index: buildIndex(tt) };
}
