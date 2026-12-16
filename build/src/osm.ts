// OpenStreetMap input for the trail build (DESIGN §3 "Trails", step 3).
//
// - ensureOsmExtract(): download Geofabrik's Israel and Palestine extract into
//   <cacheDir>/geofabrik/, reusing a copy younger than OSM_MAX_AGE_HOURS. Checked against
//   Geofabrik's .md5 file. Never uses the Overpass server (DESIGN §3, "About Overpass").
// - readHikingRelations(): every `route=hiking` relation with the geometry of its way members,
//   read from the .osm.pbf with osm-pbf-parser-node (pure JS, streaming) in three passes:
//   relations (which ways), ways (which nodes), nodes (coordinates). The result is cached next
//   to the extract as JSON, keyed by the extract's size and mtime, so re-runs skip the parse.
//   It's written via a temp file and rename; an unreadable cache counts as a miss.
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
type RawWay = { type: 'way'; id: number; refs: number[] };
type RawNode = { type: 'node'; id: number; lat: number; lon: number };
type RawItem = RawRelation | RawWay | RawNode | { type?: undefined };

/** Stream every item of a PBF through `onItem`. */
async function scan(
  path: string,
  withTags: { node: boolean; way: boolean; relation: boolean },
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
