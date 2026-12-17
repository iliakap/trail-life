// The trail build (TECH_DESIGN step 3, MVP cut): OSM hiking relations + SRTM elevation + the stops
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
  type SourceInfo,
  type Trails,
} from '@trail-transit/shared';
import {
  ensureOsmExtract,
  readHikingRelations,
  readTrailFeatures,
  type HikingRelationsResult,
} from '../osm.ts';
import { assembleTrails, type AssembleResult, type TrailStats } from './assemble.ts';
import { Dem, demSource, ensureDemTiles } from './dem.ts';
import { BuiltUpLand, LARGE_LANDUSE_KM2 } from './landuse.ts';
import { NameFeatureIndex } from './names.ts';

export type BuildTrailsOptions = {
  /** This build run's meta: stop numbering id, stop count and coordinates. */
  meta: Pick<Meta, 'numbering' | 'stops'>;
  /** Cache folder: reads/writes geofabrik/, reads dem/ (downloading missing tiles). */
  cacheDir: string;
  /** Where trails.bin.gz is written. */
  outDir: string;
  /** Download the OSM extract even if the cached one is fresh. */
  refresh?: boolean;
  /**
   * Boardable departures per stop over the run's days (departures.ts), to choose which stops a
   * crowded access point keeps. Left out: the nearest MAX_STOPS_PER_ACCESS.
   */
  stopDepartures?: ArrayLike<number>;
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
  /** The bytes written to `path` (gzipped), for the manifest. */
  gz: Uint8Array;
  /** For manifest.sources. */
  sources: { osm: SourceInfo; srtm: SourceInfo };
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
}): Promise<{
  osm: HikingRelationsResult;
  dem: Dem;
  /** Built-up land, for natureShare (TECH_DESIGN §6.4). */
  builtUp: BuiltUpLand;
  /** Named features, for generated names (TECH_DESIGN §6.3). */
  nameFeatures: NameFeatureIndex;
  sources: { osm: SourceInfo; srtm: SourceInfo };
}> {
  const log = options.log ?? (() => undefined);
  const extract = await ensureOsmExtract({
    cacheDir: options.cacheDir,
    log,
    ...(options.refresh === undefined ? {} : { refresh: options.refresh }),
  });
  const osm = await readHikingRelations(extract.path, { log });
  const features = await readTrailFeatures(extract.path, { log });
  const demDir = join(options.cacheDir, 'dem');
  await ensureDemTiles(demDir, undefined, log);
  return {
    osm,
    dem: new Dem(demDir),
    builtUp: new BuiltUpLand(features, landuseThreshold()),
    nameFeatures: new NameFeatureIndex(features),
    sources: { osm: extract.source, srtm: demSource(demDir) },
  };
}

/**
 * The oversized land use threshold (km²): LARGE_LANDUSE_KM2, or TRAIL_LARGE_LANDUSE_KM2 for
 * tuning it.
 */
function landuseThreshold(): number {
  const v = Number(process.env.TRAIL_LARGE_LANDUSE_KM2);
  return v > 0 ? v : LARGE_LANDUSE_KM2;
}

export async function buildTrails(options: BuildTrailsOptions): Promise<BuildTrailsResult> {
  const t0 = performance.now();
  const log = options.log ?? (() => undefined);
  const { osm, dem, builtUp, nameFeatures, sources } = await loadTrailInputs(options);
  log(
    `nature: ${String(builtUp.oversized)} built-up land use polygons over ` +
      `${String(landuseThreshold())} km² treated like place polygons`,
  );
  log(
    `OSM: ${String(osm.relations.length)} hiking relations; ${String(osm.stats.missingWays)} way members and ` +
      `${String(osm.stats.missingNodes)} nodes outside the extract, ${String(osm.stats.duplicateWays)} repeated ways`,
  );
  const result: AssembleResult = assembleTrails(
    osm.relations,
    { numbering: options.meta.numbering, stops: options.meta.stops },
    dem,
    {
      log,
      builtUp,
      nameFeatures,
      ...(options.stopDepartures === undefined ? {} : { stopDepartures: options.stopDepartures }),
    },
  );
  const { nameLevels: nl, nameLevelsEn: ne, natureSections: ns } = result.stats;
  log(
    `trails: names ${String(nl.osm)} from OSM, generated ${String(nl.stream)} stream/valley, ` +
      `${String(nl.peak)} peak/viewpoint, ${String(nl.settlement)} settlement, ${String(nl.ref)} ref ` +
      `(English: ${String(ne.stream)}, ${String(ne.peak)}, ${String(ne.settlement)}, ${String(ne.ref)}); ` +
      `sections by natureShare: ${String(ns.under50)} < 0.5, ${String(ns.under80)} < 0.8, ${String(ns.atLeast80)} ≥ 0.8`,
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
  return { path, gz, sources, trails: result.trails, stats: result.stats, sizes, seconds };
}

export { assembleTrails } from './assemble.ts';
export { addBoardableDepartures } from './departures.ts';
export type { TrailStats } from './assemble.ts';
