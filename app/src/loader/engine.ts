// The data pipeline, with no worker or DOM specifics so it also runs in Node tests:
// fetch -> (check sha256) -> gunzip -> decode -> checkDataset -> build the TimetableIndex.
// worker/data.worker.ts wraps one DataEngine; the index it builds never leaves the worker.
import {
  buildIndex,
  checkDataset,
  decodeManifest,
  decodeMeta,
  decodeShapes,
  decodeTimetable,
  decodeTrails,
  FormatError,
  gunzip,
  legPath,
  patternCount,
  prepareTrails,
  searchHikes,
  sha256Hex,
  tripCount,
  type DataFile,
  type Manifest,
  type Meta,
  type Timetable,
  type TimetableIndex,
  type PreparedTrails,
  type Shapes,
  type Trails,
} from '@trail-transit/shared';
import type {
  ErrorKind,
  LoadProgress,
  LoadStage,
  LoadSummary,
  RideRef,
  RideShape,
  SearchParams,
  SearchResult,
  SectionGeometry,
  WorkerErrorInfo,
} from '../protocol.ts';
import { sectionGeometry } from './geometry.ts';
import { dataFileUrl } from './urls.ts';

/** An error with a kind the UI can explain. */
export class LoadError extends Error {
  readonly kind: ErrorKind;
  constructor(kind: ErrorKind, message: string) {
    super(message);
    this.name = 'LoadError';
    this.kind = kind;
  }
}

export function toErrorInfo(e: unknown): WorkerErrorInfo {
  if (e instanceof LoadError) return { kind: e.kind, message: e.message };
  if (e instanceof FormatError) return { kind: 'format', message: e.message };
  return { kind: 'unknown', message: e instanceof Error ? e.message : String(e) };
}

export type EngineOptions = {
  /** URL of manifest.json; data file paths are relative to it. */
  manifestUrl: string;
  manifest: Manifest;
  /** Check each file's SHA-256 against the manifest (a few ms per MB). */
  verifyHashes: boolean;
  /** Defaults to the global fetch. Tests pass a fake. */
  fetch?: typeof fetch;
};

export type ProgressFn = (p: LoadProgress) => void;

/**
 * Fetch and parse manifest.json (main thread). Checks the manifest version. `fresh` bypasses
 * every cache (the browser's and the service worker's stale answer): used after a hash error,
 * which means the manifest in hand is older than the files on the server.
 */
export async function fetchManifest(
  manifestUrl: string,
  fetchFn: typeof fetch = fetch,
  fresh = false,
): Promise<Manifest> {
  let bytes: Uint8Array;
  try {
    // The query is ignored by the server and passed through by the service worker; it keeps
    // any intermediate cache from answering.
    const url = fresh ? `${manifestUrl}?fresh=${String(Date.now())}` : manifestUrl;
    const res = await fetchFn(url, { cache: fresh ? 'no-store' : 'no-cache' });
    if (!res.ok) throw new LoadError('network', `${manifestUrl}: HTTP ${String(res.status)}`);
    bytes = new Uint8Array(await res.arrayBuffer());
  } catch (e) {
    if (e instanceof LoadError) throw e;
    throw new LoadError('network', `${manifestUrl}: ${e instanceof Error ? e.message : String(e)}`);
  }
  try {
    return decodeManifest(bytes);
  } catch (e) {
    throw new LoadError('format', `manifest.json: ${e instanceof Error ? e.message : String(e)}`);
  }
}

const now = () => performance.now();

export class DataEngine {
  readonly #opts: EngineOptions;
  readonly #fetch: typeof fetch;
  #meta: Meta | undefined;
  #trails: Trails | undefined;
  /** The trails as typed arrays for the search, made once when they load. */
  #prepared: PreparedTrails | undefined;
  #index: TimetableIndex | undefined;
  #date: string | undefined;
  #summary: LoadSummary | undefined;
  /** Route shapes: fetched on the first rideShapes() (a detail view), never by load(). */
  #shapes: Promise<Shapes | undefined> | undefined;

  constructor(opts: EngineOptions) {
    this.#opts = opts;
    // Not `fetch` itself: calling it as a method (this.#fetch(...)) would throw "Illegal invocation".
    this.#fetch = opts.fetch ?? ((input, init) => fetch(input, init));
  }

  /** The loaded data (inside the worker). */
  get state(): { meta: Meta; trails: Trails | undefined; index: TimetableIndex; date: string } {
    if (!this.#meta || !this.#index || !this.#date) throw new LoadError('unknown', 'No day loaded');
    return { meta: this.#meta, trails: this.#trails, index: this.#index, date: this.#date };
  }

  /** Download one file, check it and unpack it. Reports download progress (not for shapes). */
  async #fetchFile(
    stage: LoadStage | 'shapes',
    file: DataFile,
    onProgress: ProgressFn,
    counter: { bytes: number },
  ): Promise<Uint8Array> {
    const url = dataFileUrl(this.#opts.manifestUrl, file);
    const report = (loaded: number, done: boolean) => {
      if (stage !== 'shapes') onProgress({ stage, loaded, total: file.bytes, done });
    };
    report(0, false);
    let packed: Uint8Array;
    try {
      const res = await this.#fetch(url);
      if (!res.ok) throw new LoadError('network', `${file.path}: HTTP ${String(res.status)}`);
      packed = await readWithProgress(res, (n) => {
        report(n, false);
      });
    } catch (e) {
      if (e instanceof LoadError) throw e;
      throw new LoadError('network', `${file.path}: ${e instanceof Error ? e.message : String(e)}`);
    }
    counter.bytes += packed.length;
    if (this.#opts.verifyHashes) {
      const actual = await sha256Hex(packed);
      if (actual !== file.sha256)
        throw new LoadError(
          'hash',
          `${file.path} has sha256 ${actual.slice(0, 12)}…, manifest says ${file.sha256.slice(0, 12)}…`,
        );
    }
    let raw: Uint8Array;
    try {
      raw = await gunzip(packed);
    } catch (e) {
      throw new LoadError(
        'format',
        `${file.path}: not valid gzip (${e instanceof Error ? e.message : String(e)})`,
      );
    }
    report(packed.length, true);
    return raw;
  }

  #decode<T>(path: string, fn: () => T): T {
    try {
      return fn();
    } catch (e) {
      throw new LoadError('format', `${path}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  #check(meta: Meta, trails: Trails | undefined, day: Timetable | undefined): void {
    const problems = checkDataset(this.#opts.manifest, meta, trails, day);
    if (problems.length > 0) throw new LoadError('consistency', problems.join('; '));
  }

  /** Load meta and trails if needed, then the day. Throws LoadError (or FormatError). */
  async load(date: string, onProgress: ProgressFn): Promise<LoadSummary> {
    const { manifest } = this.#opts;
    const dayEntry = manifest.days.find((d) => d.date === date);
    if (!dayEntry) throw new LoadError('unknown', `${date} is not one of the manifest's days`);
    // Already loaded (e.g. switching away and back before the switch away ran): nothing to do.
    if (this.#date === date && this.#summary)
      return {
        ...this.#summary,
        reusedStatic: true,
        downloadedBytes: 0,
        timings: { meta: 0, trails: 0, day: 0, check: 0, index: 0, total: 0 },
      };
    const t0 = now();
    const counter = { bytes: 0 };
    const timings = { meta: 0, trails: 0, day: 0, check: 0, index: 0, total: 0 };
    const reusedStatic = this.#meta !== undefined;

    if (!this.#meta) {
      let t = now();
      const metaBytes = await this.#fetchFile('meta', manifest.meta, onProgress, counter);
      const parsedMeta = this.#decode(manifest.meta.path, () => decodeMeta(metaBytes));
      timings.meta = now() - t;
      let parsedTrails: Trails | undefined;
      if (manifest.trails) {
        t = now();
        const trailsFile = manifest.trails;
        const trailsBytes = await this.#fetchFile('trails', trailsFile, onProgress, counter);
        parsedTrails = this.#decode(trailsFile.path, () => decodeTrails(trailsBytes));
        timings.trails = now() - t;
      }
      t = now();
      this.#check(parsedMeta, parsedTrails, undefined);
      timings.check += now() - t;
      this.#meta = parsedMeta;
      this.#trails = parsedTrails;
      this.#prepared = prepareTrails(
        parsedTrails ?? {
          numbering: parsedMeta.numbering,
          stopCount: parsedMeta.stops.length,
          pieces: [],
          accessPoints: [],
          sections: [],
        },
        parsedMeta.stops,
      );
    }
    const meta = this.#meta;
    const trails = this.#trails;

    let t = now();
    const dayBytes = await this.#fetchFile('day', dayEntry.file, onProgress, counter);
    const tt = this.#decode(dayEntry.file.path, () => decodeTimetable(dayBytes));
    timings.day = now() - t;

    t = now();
    onProgress({ stage: 'check', loaded: 0, total: null, done: false });
    this.#check(meta, trails, tt);
    timings.check += now() - t;
    onProgress({ stage: 'check', loaded: 0, total: null, done: true });

    t = now();
    onProgress({ stage: 'index', loaded: 0, total: null, done: false });
    const index = buildIndex(tt);
    timings.index = now() - t;
    onProgress({ stage: 'index', loaded: 0, total: null, done: true });

    this.#index = index;
    this.#date = date;
    timings.total = now() - t0;
    this.#summary = {
      date,
      stopCount: tt.stopCount,
      routeCount: tt.routeCount,
      patternCount: patternCount(tt),
      tripCount: tripCount(tt),
      pieceCount: trails?.pieces.length ?? 0,
      accessPointCount: trails?.accessPoints.length ?? 0,
      sectionCount: trails?.sections.length ?? 0,
      hasTrails: trails !== undefined,
      reusedStatic,
      downloadedBytes: counter.bytes,
      timings,
    };
    return this.#summary;
  }

  /** Run a search on the loaded day (shared searchHikes: RAPTOR both ways, every section). */
  search(params: SearchParams): SearchResult {
    if (this.#date !== params.date)
      throw new LoadError('unknown', `Day ${params.date} is not loaded`);
    const { meta, index } = this.state;
    if (!this.#prepared) throw new LoadError('unknown', 'No trails loaded');
    return searchHikes({ meta, index, trails: this.#prepared }, params);
  }

  /** Which of the OSM relations `ids` are in the loaded trails (favourites whose trail is gone). */
  knownRelations(ids: readonly number[]): number[] {
    if (!this.#trails) throw new LoadError('unknown', 'No trails loaded');
    const have = new Set(this.#trails.pieces.map((p) => p.relationId));
    return ids.filter((id) => have.has(id));
  }

  /** The map geometry of a section and some stops' coordinates (detail view). Read-only. */
  sectionGeometry(section: number, stops: readonly number[]): SectionGeometry {
    if (!this.#meta || !this.#trails) throw new LoadError('unknown', 'No trails loaded');
    return sectionGeometry(this.#trails, this.#meta, section, stops);
  }

  /** The shapes file, fetched once (a failed fetch is retried on the next call). */
  #loadShapes(): Promise<Shapes | undefined> {
    const file = this.#opts.manifest.shapes;
    if (!file) return Promise.resolve(undefined);
    this.#shapes ??= (async () => {
      const bytes = await this.#fetchFile('shapes', file, () => undefined, { bytes: 0 });
      const shapes = this.#decode(file.path, () => decodeShapes(bytes));
      const problems = checkDataset(this.#opts.manifest, undefined, undefined, undefined, shapes);
      if (problems.length > 0) throw new LoadError('consistency', problems.join('; '));
      return shapes;
    })().catch((e: unknown) => {
      this.#shapes = undefined;
      throw e;
    });
    return this.#shapes;
  }

  /**
   * The lines of some rides of a result of `date` along the route shapes (detail view): each
   * ride's stops from the day's pattern, joined by the stored stop-pair polylines, straight where
   * a pair has none (or the build had no shapes). Null for every ride when `date` isn't the
   * loaded day (its pattern ids mean nothing in another day file).
   */
  async rideShapes(date: string, rides: readonly RideRef[]): Promise<(RideShape | null)[]> {
    const shapes = await this.#loadShapes();
    if (date !== this.#date || !this.#index || !this.#meta) return rides.map(() => null);
    const { tt } = this.#index;
    const { stopLat, stopLon } = this.#stopCoords(this.#meta);
    const P = tt.patternStopStart.length - 1;
    return rides.map((r) => {
      const base = tt.patternStopStart[r.pattern] ?? 0;
      const n = (tt.patternStopStart[r.pattern + 1] ?? 0) - base;
      if (!(
        r.pattern >= 0 &&
        r.pattern < P &&
        r.fromPos >= 0 &&
        r.fromPos < r.toPos &&
        r.toPos < n
      ))
        return null;
      const stops = tt.patternStops.subarray(base + r.fromPos, base + r.toPos + 1);
      const p = legPath(shapes, stops, stopLat, stopLon);
      return { line: Float64Array.from(p.line), shaped: p.shaped, straight: p.straight };
    });
  }

  #coords: { stopLat: Float64Array; stopLon: Float64Array } | undefined;
  /** meta's stop coordinates (degrees, rounded to 1e-5° like the shapes file expects). */
  #stopCoords(meta: Meta): { stopLat: Float64Array; stopLon: Float64Array } {
    this.#coords ??= {
      stopLat: Float64Array.from(meta.stops, (s) => s.lat),
      stopLon: Float64Array.from(meta.stops, (s) => s.lon),
    };
    return this.#coords;
  }
}

/** Read a response body into one array, reporting the running byte count. */
async function readWithProgress(res: Response, onBytes: (n: number) => void): Promise<Uint8Array> {
  if (!res.body) return new Uint8Array(await res.arrayBuffer());
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    total += value.length;
    onBytes(total);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.length;
  }
  return out;
}
