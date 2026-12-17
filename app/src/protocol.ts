// The message API between the main thread and the data worker (plain postMessage with
// discriminated unions). Only small values cross the thread boundary: the timetable index
// (Maps, typed arrays) stays in the worker. Step 5 (search) builds on this file.
import type { Manifest, SearchParams, SearchResult } from '@trail-transit/shared';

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
  /** A newer request of the same type came in first, so this one was skipped. Not shown. */
  | 'cancelled'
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

// Search inputs and results: defined in shared/search.ts (the pure search, also run in Node).
// Results are plain data: names are resolved in the worker, so meta never crosses threads.
export type {
  Area,
  Relaxation,
  SearchHit,
  SearchLeg,
  SearchParams,
  SearchPlace,
  SearchResult,
  SearchRideLeg,
  SearchStop,
  SearchTimings,
  SearchWalkLeg,
} from '@trail-transit/shared';

/**
 * What the detail view's map needs for one section (read-only geometry, made in the worker so
 * the trail points never cross threads).
 */
export type SectionGeometry = {
  section: number;
  /**
   * The hike's polyline in walking direction, lat, lon, lat, lon, ... (for a loop's seam
   * section, the points across the point where the stored line starts).
   */
  line: Float64Array;
  /** Per point of `line`: meters walked from the section's first point. */
  distM: Float64Array;
  /**
   * Per point of `line`: height relative to the first point, meters, from the piece's climb
   * columns (climb up to the point minus descent, so small wiggles under the climb hysteresis
   * are smoothed away). For the elevation profile.
   */
  elevM: Float64Array;
  /** Coordinates of the asked-for stops. */
  stops: { stop: number; lat: number; lon: number }[];
};

/** Where a ride is in the day's timetable (SearchRideLeg's fields). */
export type RideRef = { pattern: number; fromPos: number; toPos: number };

/**
 * A ride's line along the route shape (shapes.ts legPath), lat, lon, lat, lon, ...: stop pairs
 * with a stored polyline follow it, the others are straight. `shaped`/`straight` count them.
 */
export type RideShape = { line: Float64Array; shaped: number; straight: number };

export type WorkerErrorInfo = { kind: ErrorKind; message: string };

/**
 * Main thread -> worker. `id` pairs a request with its replies. Ids increase; a load or search
 * still queued when a newer one of the same type arrives is answered with a 'cancelled' error
 * instead of being run (a superseded date switch is never downloaded).
 */
export type WorkerRequest =
  /** Must be the first message. The worker resolves every file path against `manifestUrl`. */
  | { type: 'init'; manifestUrl: string; manifest: Manifest; verifyHashes: boolean }
  | { type: 'load'; id: number; date: string }
  | { type: 'search'; id: number; params: SearchParams }
  /** The geometry of `section` and the coordinates of `stops` (stop numbers). Never skipped. */
  | { type: 'sectionGeometry'; id: number; section: number; stops: number[] }
  /** Which of these OSM relation ids the loaded trails still have. Never skipped. */
  | { type: 'knownRelations'; id: number; ids: number[] }
  /**
   * The rides' lines along the route shapes, for the rides of a result of `date` (pattern ids
   * are per day). The first one downloads the shapes file. Never skipped.
   */
  | { type: 'rideShapes'; id: number; date: string; rides: RideRef[] };

/** Worker -> main thread. */
export type WorkerResponse =
  | { type: 'progress'; id: number; progress: LoadProgress }
  | { type: 'loaded'; id: number; summary: LoadSummary }
  | { type: 'searchResult'; id: number; result: SearchResult }
  | { type: 'sectionGeometry'; id: number; geometry: SectionGeometry }
  | { type: 'knownRelations'; id: number; ids: number[] }
  /** One per ride asked for; null when it can't be drawn (another day is loaded now). */
  | { type: 'rideShapes'; id: number; shapes: (RideShape | null)[] }
  | { type: 'error'; id: number; error: WorkerErrorInfo };
