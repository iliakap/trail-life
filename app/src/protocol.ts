// The message API between the main thread and the data worker (plain postMessage with
// discriminated unions). Only small values cross the thread boundary: the timetable index
// (Maps, typed arrays) stays in the worker. Step 5 (search) builds on this file.
import type { Manifest } from '@trail-transit/shared';

/** Why a load failed; the UI shows a different hint for each. */
export type ErrorKind =
  /** The server or network failed (fetch rejected, HTTP error status). */
  | 'network'
  /** A file's SHA-256 differs from the manifest (stale cache, partial upload). */
  | 'hash'
  /** A file is corrupt or has an unsupported version (gunzip / decode failed). */
  | 'format'
  /** Files from different builds: checkDataset() reported a numbering or count mismatch. */
  | 'consistency'
  | 'unknown';

export type LoadStage = 'meta' | 'trails' | 'day' | 'check' | 'index';

/** Progress of one download or processing stage. `total` is null when the size is unknown. */
export type LoadProgress = {
  stage: LoadStage;
  /** Bytes received so far (download stages), 0 for 'check' and 'index'. */
  loaded: number;
  total: number | null;
  /** True once this stage has finished. */
  done: boolean;
};

/** Milliseconds. meta and trails are 0 when they were already loaded. */
export type LoadTimings = {
  meta: number;
  trails: number;
  day: number;
  check: number;
  index: number;
  total: number;
};

/** What a successful load() reports: small, plain numbers. */
export type LoadSummary = {
  date: string;
  stopCount: number;
  routeCount: number;
  patternCount: number;
  tripCount: number;
  /** Trail data; all 0 when the manifest has no trails file yet. */
  pieceCount: number;
  accessPointCount: number;
  sectionCount: number;
  hasTrails: boolean;
  /** True when meta and trails were kept from an earlier load and only the day was fetched. */
  reusedStatic: boolean;
  /** Bytes downloaded by this load (the gzipped files as served). */
  downloadedBytes: number;
  timings: LoadTimings;
};

/** Step 5 search inputs (DESIGN §1, §6.1). Times are minutes after midnight of `date`. */
export type SearchParams = {
  /** ISO service day, one of the manifest's days. */
  date: string;
  origin: { lat: number; lon: number };
  /** Earliest time you can leave. */
  earliestDeparture: number;
  /** Most transport time each way, minutes. */
  maxTransportMinutes: number;
  /** Allowed hiking time (Naismith estimate), minutes. */
  hikeMinutes: { min: number; max: number };
};

/** One hike found by a search. Placeholder: step 5 adds the journey and ranking fields. */
export type SearchHit = {
  /** Index into trails.sections. */
  section: number;
};

export type SearchResult = {
  hits: SearchHit[];
  /** Worker time spent, ms. */
  elapsedMs: number;
};

export type WorkerErrorInfo = { kind: ErrorKind; message: string };

/** Main thread -> worker. `id` pairs a request with its replies. */
export type WorkerRequest =
  /** Must be the first message. The worker resolves every file path against `manifestUrl`. */
  | { type: 'init'; manifestUrl: string; manifest: Manifest; verifyHashes: boolean }
  | { type: 'load'; id: number; date: string }
  | { type: 'search'; id: number; params: SearchParams };

/** Worker -> main thread. */
export type WorkerResponse =
  | { type: 'progress'; id: number; progress: LoadProgress }
  | { type: 'loaded'; id: number; summary: LoadSummary }
  | { type: 'searchResult'; id: number; result: SearchResult }
  | { type: 'error'; id: number; error: WorkerErrorInfo };
