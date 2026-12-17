// `manifest.json`: the entry point to the data (TECH_DESIGN §4). Plain JSON, not gzipped, served
// next to the data files. The app reads it first and then only uses the paths it lists.
//
// - Paths are relative to the manifest's own URL. The app must take them from the manifest and
//   never build file names itself, so the build is free to add content hashes to names. The
//   default names are below ({@link dayFileName} etc.).
// - `sha256` and `bytes` describe the file exactly as served (the gzipped bytes). The service
//   worker can use the hash as a cache key.
// - `days` is sorted by date, one entry per service day with a timetable.
// - `numbering` is the stop numbering id (numbering.ts), equal to meta.numbering, every
//   timetable's numbering and trails.bin's numbering.
// - `stopCount`/`routeCount` must equal meta.stops.length / meta.routes.length and every
//   timetable's stopCount / routeCount (the shared numbering, TECH_DESIGN §4).
// - `shapes` (shapes.ts) is optional: builds before it have none, and the app then draws
//   transit legs as straight lines. It is fetched only when a detail view opens.
import { sha256Hex, utf8Decode, utf8Encode } from './gzip.ts';
import { NUMBERING_ID_PATTERN } from './numbering.ts';
import { arr, FormatError, int, obj, optStr, str } from './validate.ts';

export const MANIFEST_VERSION = 1;

export const MANIFEST_FILE_NAME = 'manifest.json';
export const META_FILE_NAME = 'meta.json.gz';
export const TRAILS_FILE_NAME = 'trails.bin.gz';
// SHAPES_FILE_NAME is in shapes.ts.
/** Default timetable file name for an ISO date: "2026-12-15" -> "tt-20261215.bin.gz". */
export function dayFileName(isoDate: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) throw new Error(`bad ISO date "${isoDate}"`);
  return `tt-${isoDate.replaceAll('-', '')}.bin.gz`;
}

export type DataFile = {
  /** Path relative to manifest.json. */
  path: string;
  /** SHA-256 of the served (gzipped) bytes, lowercase hex. */
  sha256: string;
  /** Size of the served bytes. */
  bytes: number;
};

export type SourceInfo = {
  /** Where it was downloaded from. */
  url: string;
  /** The source's own version: HTTP Last-Modified or the file's timestamp, ISO 8601. */
  updatedAt?: string;
  /** When we downloaded it, ISO 8601. */
  fetchedAt: string;
  /** SHA-256 of the downloaded file, if known. */
  sha256?: string;
};

export type Manifest = {
  version: typeof MANIFEST_VERSION;
  /** When the build finished, ISO 8601 UTC ("2026-12-15T05:12:00Z"). Shown in the About sheet. */
  builtAt: string;
  /** Data sources by name. Well-known keys: "gtfs", "osm", "srtm". */
  sources: Record<string, SourceInfo>;
  /** Stop numbering id, 16 hex digits. */
  numbering: string;
  stopCount: number;
  routeCount: number;
  /** One timetable per service day, sorted by date. `date` is ISO "YYYY-MM-DD". */
  days: { date: string; file: DataFile }[];
  meta: DataFile;
  /** Absent until the trail build has run. */
  trails?: DataFile;
  /** Route shapes for the detail map (shapes.ts), shared by all days. Absent in older builds. */
  shapes?: DataFile;
};

export function encodeManifest(m: Manifest): Uint8Array {
  return utf8Encode(`${JSON.stringify(m, null, 2)}\n`);
}

export function decodeManifest(bytes: Uint8Array): Manifest {
  return parseManifest(JSON.parse(utf8Decode(bytes)));
}

function numberingId(v: unknown, path: string): string {
  const id = str(v, path);
  if (!NUMBERING_ID_PATTERN.test(id)) throw new FormatError(`${path}: expected 16 hex digits`);
  return id;
}

function dataFile(v: unknown, path: string): DataFile {
  const o = obj(v, path);
  const sha256 = str(o.sha256, `${path}.sha256`);
  if (!/^[0-9a-f]{64}$/.test(sha256))
    throw new FormatError(`${path}.sha256: expected 64 hex digits`);
  return { path: str(o.path, `${path}.path`), sha256, bytes: int(o.bytes, `${path}.bytes`) };
}

/** Check a parsed manifest's shape. Throws FormatError. */
export function parseManifest(json: unknown): Manifest {
  const m = obj(json, 'manifest');
  if (m.version !== MANIFEST_VERSION)
    throw new FormatError(
      `manifest.version: expected ${String(MANIFEST_VERSION)}, got ${String(m.version)}`,
    );
  const sources: Record<string, SourceInfo> = {};
  for (const [key, v] of Object.entries(obj(m.sources, 'manifest.sources'))) {
    const p = `manifest.sources.${key}`;
    const o = obj(v, p);
    let s: SourceInfo = {
      url: str(o.url, `${p}.url`),
      fetchedAt: str(o.fetchedAt, `${p}.fetchedAt`),
    };
    const updatedAt = optStr(o.updatedAt, `${p}.updatedAt`);
    if (updatedAt !== undefined) s = { ...s, updatedAt };
    const sha256 = optStr(o.sha256, `${p}.sha256`);
    if (sha256 !== undefined) s = { ...s, sha256 };
    sources[key] = s;
  }
  let prev = '';
  const days = arr(m.days, 'manifest.days').map((d, i) => {
    const p = `manifest.days[${String(i)}]`;
    const o = obj(d, p);
    const date = str(o.date, `${p}.date`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new FormatError(`${p}.date: expected YYYY-MM-DD`);
    if (date <= prev) throw new FormatError(`${p}.date: days must be sorted and unique`);
    prev = date;
    return { date, file: dataFile(o.file, `${p}.file`) };
  });
  const out: Manifest = {
    version: MANIFEST_VERSION,
    builtAt: str(m.builtAt, 'manifest.builtAt'),
    sources,
    numbering: numberingId(m.numbering, 'manifest.numbering'),
    stopCount: int(m.stopCount, 'manifest.stopCount'),
    routeCount: int(m.routeCount, 'manifest.routeCount'),
    days,
    meta: dataFile(m.meta, 'manifest.meta'),
  };
  if (m.trails !== undefined) out.trails = dataFile(m.trails, 'manifest.trails');
  if (m.shapes !== undefined) out.shapes = dataFile(m.shapes, 'manifest.shapes');
  return out;
}

/** Describe served bytes for the manifest. */
export async function describeFile(path: string, servedBytes: Uint8Array): Promise<DataFile> {
  return { path, sha256: await sha256Hex(servedBytes), bytes: servedBytes.length };
}
