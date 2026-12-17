// OpenStreetMap input for the trail build (TECH_DESIGN §3 "Trails", step 3).
//
// - ensureOsmExtract(): download Geofabrik's Israel and Palestine extract into
//   <cacheDir>/geofabrik/, reusing a copy younger than OSM_MAX_AGE_HOURS. Checked against
//   Geofabrik's .md5 file. Never uses the Overpass server (TECH_DESIGN §3, "About Overpass").
// - readHikingRelations(): every `route=hiking` relation with the geometry of its way members,
//   read from the .osm.pbf with osm-pbf-parser-node (pure JS, streaming) in three passes:
//   relations (which ways), ways (which nodes), nodes (coordinates). The result is cached next
//   to the extract as JSON, keyed by the extract's size and mtime, so re-runs skip the parse.
//   It's written via a temp file and rename; an unreadable cache counts as a miss.
// - readTrailFeatures(): built-up land (for the nature score, TECH_DESIGN §6.4) and the named
//   streams, valleys, peaks, viewpoints and settlements (for generated names, §6.3), in three
//   more passes, cached the same way in its own file.
import { createHash } from 'node:crypto';
import {
  createReadStream,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
} from 'node:fs';
import { open, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { OSMTransform } from 'osm-pbf-parser-node';
import type { SourceInfo } from '@trail-transit/shared';
import { fetchStreaming } from './http.ts';

export const GEOFABRIK_URL =
  'https://download.geofabrik.de/asia/israel-and-palestine-latest.osm.pbf';
const PBF_NAME = 'israel-and-palestine-latest.osm.pbf';
const RELATIONS_CACHE_NAME = 'israel-and-palestine-latest.hiking.json';
const RELATIONS_CACHE_VERSION = 1;
/** Reuse a downloaded extract younger than this unless asked to refresh. */
export const OSM_MAX_AGE_HOURS = 20;

type Log = (msg: string) => void;

/** One way member of a relation, in member order. Coordinates in WGS84 degrees. */
export type OsmWay = {
  id: number;
  role: string;
  lat: number[];
  lon: number[];
};

export type HikingRelation = {
  id: number;
  tags: Record<string, string>;
  /** Way members with geometry, in member order. Ways missing from the extract are left out. */
  ways: OsmWay[];
};

export type HikingRelationsResult = {
  relations: HikingRelation[];
  stats: {
    /** Way members whose way isn't in the extract. */
    missingWays: number;
    /** Node references whose node isn't in the extract (the way is split there). */
    missingNodes: number;
    /** Members that are relations or nodes (not used). */
    otherMembers: number;
    /** Ways listed more than once in the same relation (used once). */
    duplicateWays: number;
  };
};

/** Geofabrik's .md5 file: small, so one deadline covers the whole request. */
const MD5_TIMEOUT_MS = 30_000;
const DOWNLOAD_ATTEMPTS = 4;

const waitBeforeRetry = (attempt: number) =>
  new Promise((r) => setTimeout(r, 5000 * 2 ** (attempt - 1)));

async function fetchText(url: string, log: Log, attempts = DOWNLOAD_ATTEMPTS): Promise<string> {
  for (let i = 1; ; i++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(MD5_TIMEOUT_MS) });
      if (!res.ok) throw new Error(`${url}: HTTP ${String(res.status)} ${res.statusText}`);
      return await res.text();
    } catch (e) {
      if (i >= attempts) throw e instanceof Error ? e : new Error(String(e));
      log(`${url}: failed (${String(e)}), retrying`);
      await waitBeforeRetry(i);
    }
  }
}

export type Downloaded = {
  /** MD5 of the bytes written. */
  md5: string;
  /** HTTP Last-Modified as ISO 8601, if sent. */
  updatedAt?: string;
};

/**
 * Download `url` to `dest` via a .part file. Any failure (connection, status, a stalled or
 * broken body, a short file) retries the whole download, up to DOWNLOAD_ATTEMPTS times.
 */
export async function downloadFile(url: string, dest: string, log: Log): Promise<Downloaded> {
  const part = `${dest}.part`;
  for (let attempt = 1; ; attempt++) {
    try {
      const { res, body } = await fetchStreaming(url);
      const expected = Number(res.headers.get('content-length') ?? NaN);
      const hash = createHash('md5');
      let bytes = 0;
      const file = await open(part, 'w');
      try {
        for await (const chunk of body) {
          hash.update(chunk);
          bytes += chunk.length;
          await file.write(chunk);
        }
      } finally {
        await file.close();
      }
      if (Number.isFinite(expected) && bytes !== expected)
        throw new Error(`${url}: got ${String(bytes)} of ${String(expected)} bytes`);
      renameSync(part, dest);
      const lm = res.headers.get('last-modified');
      const updatedAt =
        lm && !Number.isNaN(Date.parse(lm)) ? new Date(lm).toISOString() : undefined;
      return { md5: hash.digest('hex'), ...(updatedAt ? { updatedAt } : {}) };
    } catch (e) {
      await rm(part, { force: true });
      if (attempt >= DOWNLOAD_ATTEMPTS) throw e instanceof Error ? e : new Error(String(e));
      log(`download failed (${String(e)}), retrying`);
      await waitBeforeRetry(attempt);
    }
  }
}

export type OsmExtract = {
  path: string;
  /** For manifest.sources.osm. */
  source: SourceInfo;
};

type Sidecar = { url: string; fetchedAt: string; updatedAt?: string; md5: string; bytes: number };

/** What we know about a cached extract: its sidecar if it matches, else the file's own times. */
function cachedSource(path: string): SourceInfo {
  const st = statSync(path);
  try {
    const side = JSON.parse(readFileSync(`${path}.json`, 'utf8')) as Sidecar;
    if (side.bytes === st.size)
      return {
        url: side.url,
        fetchedAt: side.fetchedAt,
        ...(side.updatedAt ? { updatedAt: side.updatedAt } : {}),
      };
  } catch {
    // No sidecar (an extract downloaded before sidecars existed) or a broken one.
  }
  return { url: GEOFABRIK_URL, fetchedAt: st.mtime.toISOString() };
}

/**
 * A fresh Geofabrik extract in `<cacheDir>/geofabrik/`, downloading it when missing, older
 * than OSM_MAX_AGE_HOURS, or when `refresh` is set. The download is checked against
 * Geofabrik's `.md5` file and the PBF header; a `.json` sidecar keeps when it was fetched and
 * the server's Last-Modified.
 */
export async function ensureOsmExtract(options: {
  cacheDir: string;
  refresh?: boolean;
  log?: Log;
}): Promise<OsmExtract> {
  const log = options.log ?? (() => undefined);
  const dir = join(options.cacheDir, 'geofabrik');
  mkdirSync(dir, { recursive: true });
  const path = join(dir, PBF_NAME);
  if (existsSync(path) && !options.refresh) {
    const ageH = (Date.now() - statSync(path).mtimeMs) / 3.6e6;
    if (ageH < OSM_MAX_AGE_HOURS) {
      log(`OSM extract: reusing ${path} (${ageH.toFixed(1)} h old)`);
      return { path, source: cachedSource(path) };
    }
  }
  log(`OSM extract: downloading ${GEOFABRIK_URL}`);
  const expectedMd5 = (await fetchText(`${GEOFABRIK_URL}.md5`, log)).trim().split(/\s+/)[0] ?? '';
  const tmp = `${path}.new`;
  const { md5, updatedAt } = await downloadFile(GEOFABRIK_URL, tmp, log);
  if (expectedMd5 !== '' && md5 !== expectedMd5) {
    await rm(tmp, { force: true });
    throw new Error(`OSM extract: MD5 ${md5} doesn't match Geofabrik's ${expectedMd5}`);
  }
  checkPbfHeader(tmp);
  renameSync(tmp, path);
  const source: SourceInfo = {
    url: GEOFABRIK_URL,
    fetchedAt: new Date().toISOString(),
    ...(updatedAt ? { updatedAt } : {}),
  };
  const sidecar: Sidecar = { ...source, md5, bytes: statSync(path).size };
  await writeFile(`${path}.json`, JSON.stringify(sidecar, null, 2));
  log(`OSM extract: ${(sidecar.bytes / 1e6).toFixed(1)} MB, MD5 ok`);
  return { path, source };
}

/** Throws unless the file starts with an OSM PBF "OSMHeader" blob. */
function checkPbfHeader(path: string): void {
  const head = readFileSync(path).subarray(0, 64);
  if (!head.subarray(4, 40).toString('latin1').includes('OSMHeader'))
    throw new Error(`${path} is not an OSM PBF file`);
}

type RawRelation = {
  type: 'relation';
  id: number;
  members: { type: string; ref: number; role: string }[];
  tags?: Record<string, string>;
};
type RawWay = { type: 'way'; id: number; refs: number[]; tags?: Record<string, string> };
type RawNode = {
  type: 'node';
  id: number;
  lat: number;
  lon: number;
  tags?: Record<string, string>;
};
type RawItem = RawRelation | RawWay | RawNode | { type?: undefined };

/** Stream every item of a PBF through `onItem`. withTags: all tags, none, or these keys. */
async function scan(
  path: string,
  withTags: { node: boolean | string[]; way: boolean | string[]; relation: boolean | string[] },
  onItem: (item: RawItem) => void,
): Promise<void> {
  await pipeline(
    createReadStream(path, { highWaterMark: 1 << 20 }),
    new OSMTransform({ withTags, withInfo: false }),
    new Writable({
      objectMode: true,
      write(items: RawItem[], _enc, next) {
        for (const item of items) onItem(item);
        next();
      },
    }),
  );
}

/** Is this relation a marked hiking route? */
export function isHikingRelation(tags: Record<string, string> | undefined): boolean {
  return tags?.type === 'route' && tags.route === 'hiking';
}

/**
 * Read every `route=hiking` relation and its ways' geometry from an .osm.pbf file. Ways that
 * lose nodes outside the extract are split there (each run of ≥ 2 known nodes is kept as its
 * own way). Cached as JSON next to the extract.
 */
export async function readHikingRelations(
  pbfPath: string,
  options: { log?: Log; useCache?: boolean } = {},
): Promise<HikingRelationsResult> {
  const log = options.log ?? (() => undefined);
  const st = statSync(pbfPath);
  const cachePath = join(pbfPath, '..', RELATIONS_CACHE_NAME);
  const key = `${String(RELATIONS_CACHE_VERSION)}:${String(st.size)}:${String(st.mtimeMs)}`;
  if (options.useCache !== false && existsSync(cachePath)) {
    let cached: { key: string; result: HikingRelationsResult } | undefined;
    try {
      cached = JSON.parse(readFileSync(cachePath, 'utf8')) as typeof cached;
    } catch (e) {
      log(`OSM: ignoring unreadable cache ${cachePath} (${String(e)})`);
    }
    if (cached?.key === key) {
      log(`OSM: ${String(cached.result.relations.length)} hiking relations from ${cachePath}`);
      return cached.result;
    }
  }

  const t0 = performance.now();
  const secs = () => ((performance.now() - t0) / 1000).toFixed(1);
  const rawRelations: RawRelation[] = [];
  await scan(pbfPath, { node: false, way: false, relation: true }, (item) => {
    if (item.type === 'relation' && isHikingRelation(item.tags)) rawRelations.push(item);
  });
  const wayIds = new Set<number>();
  for (const r of rawRelations) for (const m of r.members) if (m.type === 'way') wayIds.add(m.ref);
  log(
    `OSM pass 1 (relations): ${String(rawRelations.length)} hiking relations, ${String(wayIds.size)} ways [${secs()} s]`,
  );

  const wayRefs = new Map<number, number[]>();
  const nodeIds = new Set<number>();
  await scan(pbfPath, { node: false, way: false, relation: false }, (item) => {
    if (item.type === 'way' && wayIds.has(item.id)) {
      wayRefs.set(item.id, item.refs);
      for (const n of item.refs) nodeIds.add(n);
    }
  });
  log(
    `OSM pass 2 (ways): ${String(wayRefs.size)} ways, ${String(nodeIds.size)} nodes [${secs()} s]`,
  );

  const nodes = new Map<number, [number, number]>();
  await scan(pbfPath, { node: false, way: false, relation: false }, (item) => {
    if (item.type === 'node' && nodeIds.has(item.id)) nodes.set(item.id, [item.lat, item.lon]);
  });
  log(`OSM pass 3 (nodes): ${String(nodes.size)} nodes [${secs()} s]`);

  let missingWays = 0;
  let missingNodes = 0;
  let otherMembers = 0;
  let duplicateWays = 0;
  const relations: HikingRelation[] = rawRelations.map((r) => {
    const ways: OsmWay[] = [];
    const seen = new Set<number>();
    for (const m of r.members) {
      if (m.type !== 'way') {
        otherMembers++;
        continue;
      }
      if (seen.has(m.ref)) {
        duplicateWays++;
        continue;
      }
      seen.add(m.ref);
      const refs = wayRefs.get(m.ref);
      if (!refs) {
        missingWays++;
        continue;
      }
      let run: OsmWay = { id: m.ref, role: m.role, lat: [], lon: [] };
      const flush = () => {
        if (run.lat.length >= 2) ways.push(run);
        run = { id: m.ref, role: m.role, lat: [], lon: [] };
      };
      for (const ref of refs) {
        const p = nodes.get(ref);
        if (!p) {
          missingNodes++;
          flush();
          continue;
        }
        run.lat.push(p[0]);
        run.lon.push(p[1]);
      }
      flush();
    }
    return { id: r.id, tags: r.tags ?? {}, ways };
  });
  relations.sort((a, b) => a.id - b.id);
  const result: HikingRelationsResult = {
    relations,
    stats: { missingWays, missingNodes, otherMembers, duplicateWays },
  };
  // Via a temp file, so an interrupted write never leaves a half-written cache behind.
  const tmp = `${cachePath}.${String(process.pid)}.tmp`;
  await writeFile(tmp, JSON.stringify({ key, result }));
  renameSync(tmp, cachePath);
  log(
    `OSM: read ${String(relations.length)} hiking relations [${secs()} s], cached in ${cachePath}`,
  );
  return result;
}

// ---------------------------------------------------------------------------------------------
// Features around the trails: built-up land (nature score, TECH_DESIGN §6.4) and named features for
// generated trail names (TECH_DESIGN §6.3).

const FEATURES_CACHE_NAME = 'israel-and-palestine-latest.features.json';
const FEATURES_CACHE_VERSION = 5;

/** `landuse` values that count as built-up land (TECH_DESIGN §6.4). */
export const BUILT_UP_LANDUSE: ReadonlySet<string> = new Set([
  'residential',
  'commercial',
  'industrial',
  'retail',
]);
/**
 * `place` values whose polygons count as built-up land (TECH_DESIGN §6.4 "place polygons"): the
 * settlement kinds, not island, locality, region and the like.
 */
export const BUILT_UP_PLACE: ReadonlySet<string> = new Set([
  'city',
  'town',
  'village',
  'hamlet',
  'suburb',
  'quarter',
  'neighbourhood',
  'city_block',
  'borough',
]);
/** `waterway` values used for names (TECH_DESIGN §6.3, step 1). */
export const NAMED_WATERWAYS: ReadonlySet<string> = new Set(['stream', 'river', 'wadi']);
/** `place` values of the settlements used for names (TECH_DESIGN §6.3 step 3, plus hamlet). */
export const NAMED_SETTLEMENTS: ReadonlySet<string> = new Set([
  'city',
  'town',
  'village',
  'hamlet',
  'kibbutz',
  'moshav',
]);

/** A feature's names: `name`, and `name:he` / `name:en` when tagged. */
export type FeatureNames = { name: string; he?: string; en?: string };

/**
 * Green land (TECH_DESIGN §6.4 as decided 2026-12-17, "green inside towns"): inside a settlement place
 * polygon (or an oversized built-up land use polygon, see trails/landuse.ts), a point on green
 * land counts as nature. leisure=park and landuse=grass (lawns) are not green (city parks such as
 * Yarkon Park stay urban); normal-sized built-up land use always wins.
 */
export const GREEN_LANDUSE: ReadonlySet<string> = new Set([
  'forest',
  'meadow',
  'orchard',
  'vineyard',
  'farmland',
]);
export const GREEN_NATURAL: ReadonlySet<string> = new Set([
  'wood',
  'scrub',
  'grassland',
  'heath',
  'wetland',
  'bare_rock',
]);
export const GREEN_BOUNDARY: ReadonlySet<string> = new Set(['protected_area', 'national_park']);

/** 'landuse': built-up land use; 'place': a settlement place polygon; 'green': green land. */
export type AreaKind = 'landuse' | 'place' | 'green';

/**
 * An area: a closed way, or a multipolygon relation's member ways (outer and inner, not joined
 * into rings). Each ring is flat [lat0, lon0, lat1, lon1, …]. Together the rings of an area
 * close up, so the even-odd rule over all their segments tells inside from outside. `kind` (on
 * built-up areas): built-up land use, or a settlement place polygon.
 */
export type BuiltUpArea = { rings: number[][]; kind?: 'landuse' | 'place' };

/** A named stream or valley line, flat [lat0, lon0, …] (OSM often splits one into many ways). */
export type NamedLine = { kind: 'stream' | 'valley'; names: FeatureNames; coords: number[] };

export type NamedPoint = {
  kind: 'peak' | 'viewpoint' | 'settlement';
  names: FeatureNames;
  lat: number;
  lon: number;
};

export type TrailFeatures = {
  builtUp: BuiltUpArea[];
  /** Green land areas (GREEN_*) near settlement place polygons (only used inside them). */
  green: BuiltUpArea[];
  lines: NamedLine[];
  points: NamedPoint[];
  stats: {
    /** Built-up multipolygon relations left out (multipolygonProblem), in all and by reason. */
    skippedMultipolygons: number;
    missing: number;
    noOuter: number;
    open: number;
  };
};

type Tags = Readonly<Record<string, string | undefined>>;

function featureNames(tags: Tags | undefined): FeatureNames | undefined {
  const get = (k: string) => {
    const v = tags?.[k]?.trim();
    return v === undefined || v === '' ? undefined : v;
  };
  const he = get('name:he');
  const en = get('name:en');
  const name = get('name') ?? he ?? en;
  if (name === undefined) return undefined;
  return { name, ...(he === undefined ? {} : { he }), ...(en === undefined ? {} : { en }) };
}

/**
 * What kind of land an area's tags make it: explicit built-up land use first, then green land,
 * then a settlement place polygon. Undefined: none of these.
 */
export function areaKind(t: Tags | undefined): AreaKind | undefined {
  if (BUILT_UP_LANDUSE.has(t?.landuse ?? '')) return 'landuse';
  if (
    GREEN_LANDUSE.has(t?.landuse ?? '') ||
    GREEN_NATURAL.has(t?.natural ?? '') ||
    t?.leisure === 'nature_reserve' ||
    GREEN_BOUNDARY.has(t?.boundary ?? '')
  )
    return 'green';
  if (BUILT_UP_PLACE.has(t?.place ?? '')) return 'place';
  return undefined;
}

/** Bounding box of flat [lat, lon, …] rings. */
function ringsBox(rings: readonly number[][]) {
  let minLat = Infinity;
  let maxLat = -Infinity;
  let minLon = Infinity;
  let maxLon = -Infinity;
  for (const r of rings)
    for (let i = 0; i + 1 < r.length; i += 2) {
      const la = r[i] ?? 0;
      const lo = r[i + 1] ?? 0;
      minLat = Math.min(minLat, la);
      maxLat = Math.max(maxLat, la);
      minLon = Math.min(minLon, lo);
      maxLon = Math.max(maxLon, lo);
    }
  return { minLat, maxLat, minLon, maxLon };
}

function lineKind(t: Tags | undefined): NamedLine['kind'] | undefined {
  if (NAMED_WATERWAYS.has(t?.waterway ?? '')) return 'stream';
  if (t?.natural === 'valley') return 'valley';
  return undefined;
}

function pointKind(t: Tags | undefined): NamedPoint['kind'] | undefined {
  if (t?.natural === 'peak') return 'peak';
  if (t?.tourism === 'viewpoint') return 'viewpoint';
  if (NAMED_SETTLEMENTS.has(t?.place ?? '')) return 'settlement';
  return undefined;
}

const NAME_KEYS = ['name', 'name:he', 'name:en'];
const FEATURE_KEYS = [
  'landuse',
  'place',
  'waterway',
  'natural',
  'leisure',
  'boundary',
  ...NAME_KEYS,
];
const r5 = (v: number) => Math.round(v * 1e5) / 1e5;

/**
 * Read built-up land (closed ways and multipolygon relations tagged
 * `landuse=residential|commercial|industrial|retail` or a settlement `place`), green land near
 * the place polygons (GREEN_*; multipolygon or boundary relations), and the named
 * features for generated names (streams and valleys as lines, also from waterway relations;
 * peaks, viewpoints and settlements as nodes) from an .osm.pbf, in three passes like
 * readHikingRelations. Cached as JSON next to the extract, keyed by its size and mtime.
 */
export async function readTrailFeatures(
  pbfPath: string,
  options: { log?: Log; useCache?: boolean } = {},
): Promise<TrailFeatures> {
  const log = options.log ?? (() => undefined);
  const st = statSync(pbfPath);
  const cachePath = join(pbfPath, '..', FEATURES_CACHE_NAME);
  const key = `${String(FEATURES_CACHE_VERSION)}:${String(st.size)}:${String(st.mtimeMs)}`;
  const summary = (f: TrailFeatures) =>
    `${String(f.builtUp.length)} built-up areas ` +
    `(${String(f.builtUp.filter((a) => a.kind === 'place').length)} place polygons), ` +
    `${String(f.green.length)} green areas near them, ${String(f.lines.length)} named lines, ` +
    `${String(f.points.length)} named points; ${String(f.stats.skippedMultipolygons)} area ` +
    `relations left out (${String(f.stats.missing)} with missing members, ` +
    `${String(f.stats.noOuter)} without outer members, ${String(f.stats.open)} not closing into rings)`;
  if (options.useCache !== false && existsSync(cachePath)) {
    let cached: { key: string; result: TrailFeatures } | undefined;
    try {
      cached = JSON.parse(readFileSync(cachePath, 'utf8')) as typeof cached;
    } catch (e) {
      log(`OSM features: ignoring unreadable cache ${cachePath} (${String(e)})`);
    }
    if (cached?.key === key) {
      log(`OSM features: ${summary(cached.result)} from ${cachePath}`);
      return cached.result;
    }
  }

  const t0 = performance.now();
  const secs = () => ((performance.now() - t0) / 1000).toFixed(1);
  type Owner = { area?: AreaKind; line?: NamedLine['kind']; names?: FeatureNames };
  const classify = (t: Tags | undefined, closed: boolean): Owner | undefined => {
    const area = closed ? areaKind(t) : undefined;
    const kind = lineKind(t);
    const names = kind ? featureNames(t) : undefined;
    if (!area && !names) return undefined;
    return { ...(area ? { area } : {}), ...(kind && names ? { line: kind, names } : {}) };
  };

  const rels: (Owner & { members: { ref: number; role: string }[] })[] = [];
  const memberWays = new Set<number>();
  await scan(pbfPath, { node: false, way: false, relation: ['type', ...FEATURE_KEYS] }, (item) => {
    if (item.type !== 'relation') return;
    const t = item.tags;
    // A waterway or valley relation (type=waterway, or a multilinestring) is fine for a line;
    // only multipolygons (and, for protected areas, boundary relations) are areas.
    // (Administrative boundary relations with a place tag are municipal areas, not
    // settlements: a boundary relation counts only as green land.)
    const boundary = t?.type === 'boundary' && areaKind(t) === 'green';
    const owner = classify(t, t?.type === 'multipolygon' || boundary);
    if (!owner) return;
    const members = item.members
      .filter((m) => m.type === 'way')
      .map((m) => ({ ref: m.ref, role: m.role }));
    for (const w of members) memberWays.add(w.ref);
    rels.push({ ...owner, members });
  });
  log(
    `OSM features pass 1 (relations): ${String(rels.length)} relations, ${String(memberWays.size)} member ways [${secs()} s]`,
  );

  const wayRefs = new Map<number, number[]>();
  const ownWays: (Owner & { refs: number[] })[] = [];
  await scan(pbfPath, { node: false, way: FEATURE_KEYS, relation: false }, (item) => {
    if (item.type !== 'way') return;
    if (memberWays.has(item.id)) wayRefs.set(item.id, item.refs);
    if (!item.tags) return;
    const closed = item.refs.length >= 4 && item.refs[0] === item.refs[item.refs.length - 1];
    const owner = classify(item.tags, closed);
    if (owner) ownWays.push({ ...owner, refs: item.refs });
  });
  // Every node needed, sorted and unique, for a binary search (a Set or Map of millions of node
  // ids would take far more memory).
  const all: number[] = [];
  for (const refs of wayRefs.values()) for (const r of refs) all.push(r);
  for (const w of ownWays) for (const r of w.refs) all.push(r);
  const sorted = Float64Array.from(all).sort();
  let u = 0;
  for (let i = 0; i < sorted.length; i++) {
    const v = sorted[i] ?? 0;
    if (u === 0 || v !== sorted[u - 1]) sorted[u++] = v;
  }
  const ids = sorted.subarray(0, u);
  log(
    `OSM features pass 2 (ways): ${String(wayRefs.size)} member ways, ${String(ownWays.length)} tagged ways, ` +
      `${String(ids.length)} nodes [${secs()} s]`,
  );

  const indexOf = (id: number): number => {
    let lo = 0;
    let hi = ids.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const v = ids[mid] ?? 0;
      if (v === id) return mid;
      if (v < id) lo = mid + 1;
      else hi = mid - 1;
    }
    return -1;
  };
  const nodeLat = new Float64Array(ids.length).fill(NaN);
  const nodeLon = new Float64Array(ids.length).fill(NaN);
  const points: NamedPoint[] = [];
  await scan(
    pbfPath,
    { node: ['natural', 'tourism', 'place', ...NAME_KEYS], way: false, relation: false },
    (item) => {
      if (item.type !== 'node') return;
      const k = indexOf(item.id);
      if (k >= 0) {
        nodeLat[k] = item.lat;
        nodeLon[k] = item.lon;
      }
      if (!item.tags) return;
      const kind = pointKind(item.tags);
      const names = kind ? featureNames(item.tags) : undefined;
      if (kind && names) points.push({ kind, names, lat: r5(item.lat), lon: r5(item.lon) });
    },
  );
  log(`OSM features pass 3 (nodes): ${String(points.length)} named points [${secs()} s]`);

  /** A way's coordinates, flat; nodes outside the extract are left out. */
  const coordsOf = (refs: readonly number[]): number[] => {
    const out: number[] = [];
    for (const r of refs) {
      const k = indexOf(r);
      if (k < 0) continue;
      const la = nodeLat[k] ?? NaN;
      if (Number.isNaN(la)) continue;
      out.push(r5(la), r5(nodeLon[k] ?? NaN));
    }
    return out;
  };
  const builtUp: BuiltUpArea[] = [];
  const green: BuiltUpArea[] = [];
  const lines: NamedLine[] = [];
  const add = (owner: Owner, rings: number[][]) => {
    if (rings.length === 0) return;
    if (owner.area === 'green') green.push({ rings });
    else if (owner.area) builtUp.push({ rings, kind: owner.area });
    if (owner.line && owner.names)
      for (const coords of rings) lines.push({ kind: owner.line, names: owner.names, coords });
  };
  for (const w of ownWays)
    add(
      w,
      [coordsOf(w.refs)].filter((c) => c.length >= 4),
    );
  const skipped: Record<MultipolygonProblem, number> = { missing: 0, noOuter: 0, open: 0 };
  for (const r of rels) {
    const ringsOf = (members: readonly { ref: number }[]) =>
      members
        .map((m) => wayRefs.get(m.ref))
        .filter((refs): refs is number[] => refs !== undefined)
        .map(coordsOf)
        .filter((c) => c.length >= 4);
    let owner: Owner = r;
    if (r.area) {
      const problem = multipolygonProblem(
        r.members.map((m) => ({ role: m.role, refs: wayRefs.get(m.ref) })),
        (id) => {
          const k = indexOf(id);
          return k >= 0 && !Number.isNaN(nodeLat[k] ?? NaN);
        },
      );
      if (problem) {
        skipped[problem]++;
        owner = { ...(r.line ? { line: r.line } : {}), ...(r.names ? { names: r.names } : {}) };
      }
    }
    add(owner, ringsOf(r.members));
  }
  // Green land matters only inside settlement place polygons and oversized built-up land use
  // (trails/landuse.ts): keep the green areas whose bounding box meets the box of a place
  // polygon or of a land use polygon with a box over 1 km² (a coarse grid of those boxes).
  const placeCells = new Set<number>();
  for (const a of builtUp) {
    const b = ringsBox(a.rings);
    // 1° of latitude ≈ 111 km; of longitude ≈ 94 km at 32°N.
    const boxKm2 = (b.maxLat - b.minLat) * 111 * (b.maxLon - b.minLon) * 94;
    if (a.kind === 'place' || boxKm2 > 1)
      for (let i = Math.floor(b.minLat / 0.05); i <= Math.floor(b.maxLat / 0.05); i++)
        for (let j = Math.floor(b.minLon / 0.05); j <= Math.floor(b.maxLon / 0.05); j++)
          placeCells.add(i * 100_000 + j);
  }
  const nearPlaces = green.filter((a) => {
    const b = ringsBox(a.rings);
    for (let i = Math.floor(b.minLat / 0.05); i <= Math.floor(b.maxLat / 0.05); i++)
      for (let j = Math.floor(b.minLon / 0.05); j <= Math.floor(b.maxLon / 0.05); j++)
        if (placeCells.has(i * 100_000 + j)) return true;
    return false;
  });
  const result: TrailFeatures = {
    builtUp,
    green: nearPlaces,
    lines,
    points,
    stats: {
      skippedMultipolygons: skipped.missing + skipped.noOuter + skipped.open,
      ...skipped,
    },
  };
  const tmp = `${cachePath}.${String(process.pid)}.tmp`;
  await writeFile(tmp, JSON.stringify({ key, result }));
  renameSync(tmp, cachePath);
  log(`OSM features: ${summary(result)} [${secs()} s], cached in ${cachePath}`);
  return result;
}

export type MultipolygonProblem = 'missing' | 'noOuter' | 'open';

/**
 * Why a built-up multipolygon can't be used as an area, or undefined when it can: a member way
 * (or one of its nodes) is missing from the extract, it has no outer members (role "outer" or
 * none), or its member ways don't close into rings (some way end node is shared by an odd number
 * of way ends). The even-odd test in landuse.ts would read any of these as wrong land.
 */
export function multipolygonProblem(
  members: readonly { role: string; refs: readonly number[] | undefined }[],
  hasNode: (id: number) => boolean,
): MultipolygonProblem | undefined {
  if (members.length === 0) return 'missing';
  const degree = new Map<number, number>();
  let outer = 0;
  for (const m of members) {
    if (!m.refs || m.refs.length < 2 || !m.refs.every(hasNode)) return 'missing';
    if (m.role === 'outer' || m.role === '') outer++;
    for (const end of [m.refs[0] ?? -1, m.refs[m.refs.length - 1] ?? -1])
      degree.set(end, (degree.get(end) ?? 0) + 1);
  }
  if (outer === 0) return 'noOuter';
  for (const d of degree.values()) if (d % 2 !== 0) return 'open';
  return undefined;
}
