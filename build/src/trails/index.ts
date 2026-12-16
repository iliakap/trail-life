// The trail build (DESIGN step 3, MVP cut): OSM hiking relations + SRTM elevation + the stops
// of this build run's meta.json.gz -> trails.bin.gz.
//
// Call buildTrails() right after meta.json.gz is written (it needs the stop numbering and
// coordinates of the same run), or use the CLI (cli.ts).
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import {
  encodeTrails,
  checkTrails,
  TRAILS_FILE_NAME,
  type Meta,
  type Trails,
} from '@trail-transit/shared';
import { ensureOsmExtract, readHikingRelations, type HikingRelationsResult } from '../osm.ts';
import { assembleTrails, type AssembleResult, type TrailStats } from './assemble.ts';
import { Dem, ensureDemTiles } from './dem.ts';

export type BuildTrailsOptions = {
  /** This build run's meta: stop numbering id, stop count and coordinates. */
  meta: Pick<Meta, 'numbering' | 'stops'>;
  /** Cache folder: reads/writes geofabrik/, reads dem/ (downloading missing tiles). */
  cacheDir: string;
  /** Where trails.bin.gz is written. */
  outDir: string;
  /** Download the OSM extract even if the cached one is fresh. */
  refresh?: boolean;
  log?: (msg: string) => void;
};

export type FileSizes = {
  raw: number;
  gzip: number;
  /** Gzipped size of each part encoded on its own (they don't add up exactly). */
  geometryGzip: number;
  accessPointsGzip: number;
  sectionsGzip: number;
};

export type BuildTrailsResult = {
  path: string;
  trails: Trails;
  stats: TrailStats;
  sizes: FileSizes;
  seconds: number;
};

export function gzipTrails(trails: Trails): { raw: Uint8Array; gz: Uint8Array } {
  const raw = encodeTrails(trails);
  return { raw, gz: gzipSync(raw, { level: 9 }) };
}

/** Sizes of the whole file and of its parts, to see where the bytes go. */
export function trailFileSizes(trails: Trails): FileSizes {
  const whole = gzipTrails(trails);
  const part = (t: Partial<Trails>) =>
    gzipTrails({ ...trails, pieces: [], accessPoints: [], sections: [], ...t }).gz.length;
  return {
    raw: whole.raw.length,
    gzip: whole.gz.length,
    geometryGzip: part({ pieces: trails.pieces }),
    accessPointsGzip: part({ accessPoints: trails.accessPoints }),
    sectionsGzip: part({ sections: trails.sections }),
  };
}

/** Read OSM + elevation for the trail build (shared by buildTrails and the dev scripts). */
export async function loadTrailInputs(options: {
  cacheDir: string;
  refresh?: boolean;
  log?: (msg: string) => void;
}): Promise<{ osm: HikingRelationsResult; dem: Dem }> {
  const log = options.log ?? (() => undefined);
  const pbf = await ensureOsmExtract({
    cacheDir: options.cacheDir,
    log,
    ...(options.refresh === undefined ? {} : { refresh: options.refresh }),
  });
  const osm = await readHikingRelations(pbf, { log });
  const demDir = join(options.cacheDir, 'dem');
  await ensureDemTiles(demDir, undefined, log);
  return { osm, dem: new Dem(demDir) };
}

export async function buildTrails(options: BuildTrailsOptions): Promise<BuildTrailsResult> {
  const t0 = performance.now();
  const log = options.log ?? (() => undefined);
  const { osm, dem } = await loadTrailInputs(options);
  log(
    `OSM: ${String(osm.relations.length)} hiking relations; ${String(osm.stats.missingWays)} way members and ` +
      `${String(osm.stats.missingNodes)} nodes outside the extract, ${String(osm.stats.duplicateWays)} repeated ways`,
  );
  const result: AssembleResult = assembleTrails(
    osm.relations,
    { numbering: options.meta.numbering, stops: options.meta.stops },
    dem,
    { log },
  );
  const problems = checkTrails(result.trails);
  if (problems.length > 0) throw new Error(`trails: checkTrails failed:\n${problems.join('\n')}`);
  const { gz } = gzipTrails(result.trails);
  mkdirSync(options.outDir, { recursive: true });
  const path = join(options.outDir, TRAILS_FILE_NAME);
  writeFileSync(path, gz);
  const sizes = trailFileSizes(result.trails);
  const seconds = (performance.now() - t0) / 1000;
  log(`trails: wrote ${path}, ${(gz.length / 1e6).toFixed(2)} MB gzip [${seconds.toFixed(1)} s]`);
  return { path, trails: result.trails, stats: result.stats, sizes, seconds };
}

export { assembleTrails } from './assemble.ts';
export type { TrailStats } from './assemble.ts';
