/* eslint-disable @typescript-eslint/no-non-null-assertion --
   Hot loops over typed arrays whose indexes are in range by construction (prepareTrails,
   checkTrails, checkDataset); `!` costs nothing at run time. */
// One search (DESIGN §6.1), pure and DOM-free: the app's worker and Node tests call
// searchHikes() with the same inputs and get the same result.
//
// 1. Origin stops: every stop within ORIGIN_RADIUS_M of the origin, with its walk.
// 2. Forward RAPTOR from them at the earliest departure, backward RAPTOR to them by the
//    "home by" time (default: the last time in the day file; the app's form defaults to
//    23:00), up to 4 rides, 2 min transfers.
//    Backward also runs to the even hours before that (a fixed 2-hour grid from 24:00 at
//    the latest), down to 14:00 (searchRuns()).
// 3. Per stop, pick the journey that decides feasibility (chooseJourneys): over the ride
//    counts k whose journey is within the transport limit, the fastest; then the best over the
//    runs (mergeChoices). A journey with fewer rides at most FEWER_RIDES_SLACK_MINUTES slower is
//    preferred only for the results shown, and only where the hike still fits (step 6).
//    The transport limit can't be checked on RAPTOR's best label alone: best − home is the
//    duration of the earliest-arrival journey, which boards the earliest vehicle on every leg
//    and may then wait at a change, and a journey with more rides can be faster but over the
//    limit where one with fewer rides isn't. So every ride count is tried, and the transport
//    time of a journey is measured after *tightening* it (tightenOut / tightenBack): the same
//    lines and the same arrival, every ride moved to the latest trip that still connects
//    (mirrored for the way home). The earlier deadlines catch stops whose last journey home of
//    the day is slow (night services) though an earlier one is within the limit.
//    Measured from Azrieli, Thursday 2026-12-17, 08:00, ≤ 2 h, hiking 3–6 h (pieces with a
//    feasible section): best label only 28, any ride count 36, tightened 39, plus the extra
//    deadlines 53; an oracle with departures and deadlines every 10 minutes 55; no limit 85.
// 4–5. Per section, every start stop × end stop pair of its two access points (scanSections):
//    keep the pairs with the hike (walks included) in the hiking-time range and margin ≥ 0,
//    and the best by score = hike / (hike + travel out + travel back), then the larger margin.
//    (Choosing each end alone, as sectionTiming() does, can pick a stop whose walk pushes the
//    hike out of range where another fits: Azrieli, Thursday, home by 23:00, 50 pieces vs 64.)
//    Then one section per trail piece, the best by score; the top `limit`, ranked.
// 6. Rebuild and tighten the journeys of those results only, and resolve names from meta.
import { DEFAULT_MAX_RIDES, DEFAULT_TRANSFER_MINUTES } from './raptor.ts';
import {
  backward,
  forward,
  journey,
  UNREACHED_BACKWARD,
  UNREACHED_FORWARD,
  type Leg,
  type RaptorResult,
  type RideLeg,
  type Seed,
} from './raptor.ts';
import { routeDisplayName, type Meta } from './meta.ts';
import { WALK_DETOUR, WALK_METERS_PER_MINUTE } from './geo.ts';
import { stopsNear, type TimetableIndex } from './timetable-index.ts';
import { NO_DROPOFF, NO_PICKUP, type Timetable } from './timetable.ts';
import { weekdayOf } from './time.ts';
import { naismithMinutes, pieceLapPoint, pieceLengthM, type Trails } from './trails.ts';

/** Stops this close to the origin (straight line) can start and end the journey, meters. */
export const ORIGIN_RADIUS_M = 1000;
/** A journey with fewer rides is preferred when it's at most this much slower, minutes. */
export const FEWER_RIDES_SLACK_MINUTES = 5;
/** Results whose margin is under this get the "last bus" warning, minutes. */
export const LAST_BUS_WARNING_MINUTES = 60;
/** Default number of results. */
export const DEFAULT_RESULT_LIMIT = 50;

/** Search inputs (DESIGN §1, §6.1). Times are minutes after midnight of `date`. */
export type SearchParams = {
  /** ISO service day, one of the manifest's days. */
  date: string;
  origin: { lat: number; lon: number };
  /** Earliest time you can leave home. */
  earliestDeparture: number;
  /** Most transport time each way (walks to and from the stops near home included), minutes. */
  maxTransportMinutes: number;
  /** Allowed hiking time (Naismith, walks between stops and trail included), minutes. */
  hikeMinutes: { min: number; max: number };
  /** Be home by this time. Default: no deadline within the service day. */
  homeBy?: number;
  /** Most results. Default DEFAULT_RESULT_LIMIT. */
  limit?: number;
};

/**
 * How the transport limit is applied. Only for measuring (app/scripts/search-bench.ts); the
 * app always uses the default, 'extraRuns'.
 * - 'best': the fastest journey only, untightened (best − home ≤ limit).
 * - 'anyRides': any ride count k whose untightened journey is within the limit.
 * - 'tightened': any ride count k whose tightened journey is within the limit.
 * - 'extraRuns': 'tightened', over a few more RAPTOR runs (searchRuns()).
 */
export type TransportLimitMode = 'best' | 'anyRides' | 'tightened' | 'extraRuns';

/**
 * Extra forward runs, minutes after the earliest departure ('extraRuns'). None: measured from
 * Azrieli, a run an hour later found more sections but no more pieces, for ~20 ms.
 */
export const EXTRA_DEPARTURE_OFFSETS: readonly number[] = [];
/**
 * Extra backward runs ('extraRuns'): deadlines on a fixed grid of every EXTRA_DEADLINE_STEP
 * minutes after midnight (even hours) before "home by", from at most this...
 */
export const EXTRA_DEADLINE_LATEST = 24 * 60;
/** ...down to this (or the earliest departure + the shortest hike, if later). */
export const EXTRA_DEADLINE_EARLIEST = 14 * 60;
/** The grid: every 2 hours (hourly found ~3% more sections for ~2× the search time). */
export const EXTRA_DEADLINE_STEP = 120;

/**
 * The departures and deadlines RAPTOR runs from/to. The first of each is the search's own
 * (earliest departure, home by): "home by" itself is always the main deadline. With
 * 'extraRuns', also the even hours before "home by" (a fixed 2-hour grid: 24:00 at the
 * latest, then 22:00, 20:00, … down to 14:00, or the earliest departure + the shortest hike if
 * later): an earlier deadline finds journeys home within the transport limit where the last
 * one of the day is slow (night services, long waits). The grid is fixed, so an earlier "home
 * by" runs a subset of a later one's extra deadlines (exactly a subset when it's an even hour;
 * an odd hour adds its own main run). Each run costs about 25 ms in Node (Azrieli).
 */
export function searchRuns(
  params: SearchParams,
  homeBy: number,
  mode: TransportLimitMode,
): { departures: number[]; deadlines: number[] } {
  const d0 = params.earliestDeparture;
  if (mode !== 'extraRuns') return { departures: [d0], deadlines: [homeBy] };
  const deadlines = [homeBy];
  const lowest = Math.max(EXTRA_DEADLINE_EARLIEST, d0 + params.hikeMinutes.min);
  const top = Math.min(EXTRA_DEADLINE_LATEST, homeBy - 1);
  const step = EXTRA_DEADLINE_STEP;
  for (let d = Math.floor(top / step) * step; d >= lowest; d -= step) deadlines.push(d);
  return { departures: [d0, ...EXTRA_DEPARTURE_OFFSETS.map((m) => d0 + m)], deadlines };
}

export type SearchOptions = {
  transportLimit?: TransportLimitMode;
  maxRides?: number;
  transferMinutes?: number;
};

/** A stop as shown in results. */
export type SearchStop = {
  stop: number;
  /** Hebrew name (meta). */
  name: string;
  nameEn?: string;
  city: string;
  /** Number on the sign, "" if none. */
  code: string;
};

/** Where a walk starts or ends. */
export type SearchPlace = { kind: 'origin' } | { kind: 'trail' } | ({ kind: 'stop' } & SearchStop);

export type SearchWalkLeg = {
  kind: 'walk';
  from: SearchPlace;
  to: SearchPlace;
  departure: number;
  arrival: number;
  minutes: number;
  /** Walking distance, meters. */
  meters: number;
};

export type SearchRideLeg = {
  kind: 'ride';
  /** Line to show: the line number, or the long name for trains (routeDisplayName). */
  line: string;
  /** Route long name (Hebrew). */
  longName: string;
  /** GTFS route_type: 2 rail, 3 bus, 0 light rail, ... */
  routeType: number;
  /** Operator name (English when known). */
  agency: string;
  from: SearchStop;
  to: SearchStop;
  departure: number;
  arrival: number;
  /** Stops ridden past (alighting stop included). */
  stopCount: number;
};

export type SearchLeg = SearchWalkLeg | SearchRideLeg;

/**
 * One result (one trail piece, its best section). Times are minutes after midnight of the
 * service day, possibly fractional (walks at Naismith pace): round them for display.
 *
 * Itinerary, in order: legsOut (home → start stop), walk start stop → trail
 * (walkToTrailMinutes), the trail (trailStart … trailStart + trailMinutes), walk trail → end
 * stop (walkFromTrailMinutes), wait, legsBack (end stop → home). legsOut begins with the walk
 * from home and legsBack ends with the walk home.
 */
export type SearchHit = {
  /** Index into trails.sections / trails.pieces. */
  section: number;
  piece: number;
  relationId: number;
  /** Piece names (trails.ts); generated names must be marked in the UI. */
  name: string;
  nameGenerated: boolean;
  nameEn?: string;
  nameEnGenerated: boolean;
  colour: string;
  /** The piece is a closed loop; pieceLengthM is then one lap. */
  isLoop: boolean;
  pieceLengthM: number;
  /** Trail length and climb of the section, meters. */
  trailM: number;
  climbM: number;
  /** Naismith time of the trail itself, minutes. */
  trailMinutes: number;
  /** Naismith time of the hike, walks between stops and trail included, minutes. */
  hikeMinutes: number;
  walkToTrailM: number;
  walkToTrailMinutes: number;
  walkFromTrailM: number;
  walkFromTrailMinutes: number;
  startStop: SearchStop;
  endStop: SearchStop;
  /** Leave home (the tightened journey's first departure − the walk to its stop). */
  leaveHome: number;
  /** Arrival at the start stop. */
  arriveStart: number;
  /** On the trail: arriveStart + walkToTrailMinutes. */
  trailStart: number;
  /** Expected arrival at the end stop at Naismith pace: arriveStart + hikeMinutes. */
  arriveEnd: number;
  /** Latest time to leave the trail and still catch lastRideHome. */
  trailEnd: number;
  /**
   * The latest departure from the end stop that still gets home in time: legsBack[1] leaves
   * then, a ride or a short walk to the stop of the first ride. (When the end stop is within
   * walking distance of home, ridesBack = 0: the latest time to walk home.)
   */
  lastRideHome: number;
  /** Home arrival when taking lastRideHome (ridesBack = 0: walking home straight away). */
  homeArrival: number;
  /**
   * Home arrival (≈) when leaving the end stop as soon as the hike is done (arriveEnd), on the
   * same stops as legsBack, each ride on the first trip between them to connect, whatever its
   * line (arrivalViaSameStops). ≤ homeArrival.
   */
  homeIfLeaveAfterHike: number;
  /** lastRideHome − arriveEnd, minutes (≥ 0). */
  margin: number;
  /** Transport minutes: arriveStart − leaveHome; homeArrival − lastRideHome (ridesBack = 0: the walk). */
  travelOutMinutes: number;
  travelBackMinutes: number;
  /** hike / (hike + travel out + travel back): the MVP ranking. */
  score: number;
  ridesOut: number;
  ridesBack: number;
  /** Display names of the lines, in travel order. */
  linesOut: string[];
  linesBack: string[];
  legsOut: SearchLeg[];
  legsBack: SearchLeg[];
  /** margin < LAST_BUS_WARNING_MINUTES. */
  lastBusWarning: boolean;
  /** The day is a Friday: label the warning "before Shabbat". */
  isFriday: boolean;
};

export type SearchTimings = {
  raptor: number;
  choose: number;
  sections: number;
  results: number;
  total: number;
};

export type SearchResult = {
  date: string;
  hits: SearchHit[];
  /** Stops within ORIGIN_RADIUS_M of the origin (0: nothing can be found). */
  originStops: number;
  /** Feasible sections before grouping, and the pieces they're on. */
  feasibleSections: number;
  feasiblePieces: number;
  /** The "home by" time used (the day's last time when none was given). */
  homeBy: number;
  /** Time spent in searchHikes, ms. */
  elapsedMs: number;
  timings: SearchTimings;
};

// ---------------------------------------------------------------------------------------------
// Trails as typed arrays (once per trails load)

/** Trails in typed arrays for the section scan. Built once per trails load (prepareTrails). */
export type PreparedTrails = {
  trails: Trails;
  /** Access point a's stops are apStop[apStart[a] .. apStart[a+1]), nearest first. */
  apStart: Uint32Array;
  apStop: Uint32Array;
  apWalkM: Float64Array;
  /** naismithMinutes(apWalkM, 0). */
  apWalkMin: Float64Array;
  secFrom: Uint32Array;
  secTo: Uint32Array;
  secTrailM: Float64Array;
  secClimbM: Float64Array;
  secPiece: Uint32Array;
  /** Every stop used by an access point, once, ascending. */
  accessStops: Uint32Array;
  pieceLengthM: Float64Array;
  pieceIsLoop: Uint8Array;
};

export function prepareTrails(trails: Trails): PreparedTrails {
  const A = trails.accessPoints.length;
  const apStart = new Uint32Array(A + 1);
  let n = 0;
  trails.accessPoints.forEach((a, i) => {
    apStart[i] = n;
    n += a.stops.length;
  });
  apStart[A] = n;
  const apStop = new Uint32Array(n);
  const apWalkM = new Float64Array(n);
  const apWalkMin = new Float64Array(n);
  const used = new Uint8Array(trails.stopCount);
  let k = 0;
  for (const a of trails.accessPoints)
    for (const s of a.stops) {
      apStop[k] = s.stop;
      apWalkM[k] = s.walkM;
      apWalkMin[k] = naismithMinutes(s.walkM, 0);
      used[s.stop] = 1;
      k++;
    }
  const stops: number[] = [];
  used.forEach((u, s) => {
    if (u) stops.push(s);
  });
  const N = trails.sections.length;
  const secFrom = new Uint32Array(N);
  const secTo = new Uint32Array(N);
  const secTrailM = new Float64Array(N);
  const secClimbM = new Float64Array(N);
  const secPiece = new Uint32Array(N);
  trails.sections.forEach((s, i) => {
    secFrom[i] = s.from;
    secTo[i] = s.to;
    secTrailM[i] = s.trailM;
    secClimbM[i] = s.climbM;
    secPiece[i] = trails.accessPoints[s.from]!.piece;
  });
  const pieceLength = new Float64Array(trails.pieces.length);
  const pieceIsLoop = new Uint8Array(trails.pieces.length);
  trails.pieces.forEach((p, i) => {
    pieceLength[i] = pieceLengthM(p);
    pieceIsLoop[i] = pieceLapPoint(p) > 0 ? 1 : 0;
  });
  return {
    trails,
    apStart,
    apStop,
    apWalkM,
    apWalkMin,
    secFrom,
    secTo,
    secTrailM,
    secClimbM,
    secPiece,
    accessStops: Uint32Array.from(stops),
    pieceLengthM: pieceLength,
    pieceIsLoop,
  };
}

// ---------------------------------------------------------------------------------------------
// Section scan

/** Per-stop times of one direction: time at the stop and home time (unreached: UNREACHED_*). */
export type StopTimes = { time: ArrayLike<number>; home: ArrayLike<number> };

/** Per section, the stop pair chosen by scanSections (−1 / NaN where none fits). */
export type SectionScan = {
  /** Start and end stop, as indices into PreparedTrails.apStop. */
  fromIdx: Int32Array;
  toIdx: Int32Array;
  /** naismithMinutes(trailM + walk from the start stop + walk to the end stop, climbM). */
  hike: Float64Array;
  /** out.time is the arrival at the start stop, back.time the departure from the end stop:
   * back.time[to] − out.time[from] − hike. */
  margin: Float64Array;
  /** hike / (hike + travel out + travel back). */
  score: Float64Array;
  /** Sections with a pair that fits. */
  feasible: number;
};

/**
 * For every section, the best start stop × end stop pair (each access point has up to ~10
 * stops): of the pairs with the hike within [hikeMin, hikeMax] (walks count as hiking, Q11)
 * and margin ≥ 0, the best score, then the larger margin, then the first (stops are stored
 * nearest first). Per-stop times are each stop's own (after the transport limit and the
 * journey choice). Not sectionTiming()'s rule, which picks each end alone for the margin and
 * so can pick a stop whose walk pushes the hike out of range when another stop fits.
 */
export function scanSections(
  prep: PreparedTrails,
  out: StopTimes,
  back: StopTimes,
  hikeMin: number,
  hikeMax: number,
): SectionScan {
  const { apStart, apStop, apWalkM, secFrom, secTo, secTrailM, secClimbM } = prep;
  const N = secFrom.length;
  const A = apStart.length - 1;
  const K = apStop.length;
  // The usable stops of each access point, compacted, with their times.
  const fromList = new Int32Array(K);
  const fromStart = new Uint32Array(A + 1);
  const toList = new Int32Array(K);
  const toStart = new Uint32Array(A + 1);
  const outT = new Float64Array(K);
  const outTravel = new Float64Array(K);
  const backT = new Float64Array(K);
  const backTravel = new Float64Array(K);
  let nf = 0;
  let nt = 0;
  for (let a = 0; a < A; a++) {
    fromStart[a] = nf;
    toStart[a] = nt;
    for (let k = apStart[a]!; k < apStart[a + 1]!; k++) {
      const s = apStop[k]!;
      const e = out.time[s]!;
      if (e !== UNREACHED_FORWARD) {
        fromList[nf++] = k;
        outT[k] = e;
        outTravel[k] = e - out.home[s]!;
      }
      const l = back.time[s]!;
      if (l !== UNREACHED_BACKWARD) {
        toList[nt++] = k;
        backT[k] = l;
        backTravel[k] = back.home[s]! - l;
      }
    }
  }
  fromStart[A] = nf;
  toStart[A] = nt;

  const fromIdx = new Int32Array(N).fill(-1);
  const toIdx = new Int32Array(N).fill(-1);
  const hike = new Float64Array(N).fill(NaN);
  const margin = new Float64Array(N).fill(NaN);
  const score = new Float64Array(N).fill(NaN);
  let feasible = 0;
  for (let i = 0; i < N; i++) {
    const a = secFrom[i]!;
    const b = secTo[i]!;
    const f0 = fromStart[a]!;
    const f1 = fromStart[a + 1]!;
    const t0 = toStart[b]!;
    const t1 = toStart[b + 1]!;
    if (f0 === f1 || t0 === t1) continue;
    const trailM = secTrailM[i]!;
    const climbM = secClimbM[i]!;
    let bestScore = -Infinity;
    let bestMargin = -Infinity;
    let bestHike = NaN;
    let bf = -1;
    let bt = -1;
    for (let x = f0; x < f1; x++) {
      const kf = fromList[x]!;
      const wf = apWalkM[kf]!;
      const e = outT[kf]!;
      const tout = outTravel[kf]!;
      for (let y = t0; y < t1; y++) {
        const kt = toList[y]!;
        const h = naismithMinutes(trailM + wf + apWalkM[kt]!, climbM);
        if (h < hikeMin || h > hikeMax) continue;
        const m = backT[kt]! - e - h;
        if (m < 0) continue;
        const sc = h / (h + tout + backTravel[kt]!);
        if (sc > bestScore || (sc === bestScore && m > bestMargin)) {
          bestScore = sc;
          bestMargin = m;
          bestHike = h;
          bf = kf;
          bt = kt;
        }
      }
    }
    if (bf < 0) continue;
    feasible++;
    fromIdx[i] = bf;
    toIdx[i] = bt;
    hike[i] = bestHike;
    margin[i] = bestMargin;
    score[i] = bestScore;
  }
  return { fromIdx, toIdx, hike, margin, score, feasible };
}

// ---------------------------------------------------------------------------------------------
// Tightening

/**
 * Latest departures on the same lines: given a forward journey's legs (travel order) that
 * reach their last stop at `arrival`, move every ride to the latest trip of its pattern that
 * still connects, working back from the end. Walks follow the ride before them at once.
 * Returns new legs; the arrival is unchanged.
 */
export function tightenOut(
  ix: TimetableIndex,
  legs: readonly Leg[],
  arrival: number,
  transferMinutes = DEFAULT_TRANSFER_MINUTES,
): Leg[] {
  const { tt } = ix;
  const out: Leg[] = legs.slice();
  let need = arrival;
  for (let i = out.length - 1; i >= 0; i--) {
    const leg = out[i]!;
    if (leg.kind === 'walk') {
      need -= leg.minutes;
      continue;
    }
    const trip = latestTripArrivingBy(tt, leg, need);
    const tb = tt.tripTimeStart[trip]!;
    const dep = tt.times[tb + leg.fromPos]!;
    out[i] = { ...leg, trip, departure: dep, arrival: tt.times[tb + leg.toPos]! };
    need = dep - (i > 0 ? transferMinutes : 0);
  }
  retimeWalks(out);
  return out;
}

/**
 * Earliest arrivals on the same lines: given a backward journey's legs (travel order) that
 * leave their first stop at `departure`, move every ride to the earliest trip of its pattern
 * that still connects. Returns new legs; the departure is unchanged.
 */
export function tightenBack(
  ix: TimetableIndex,
  legs: readonly Leg[],
  departure: number,
  transferMinutes = DEFAULT_TRANSFER_MINUTES,
): Leg[] {
  const { tt } = ix;
  const out: Leg[] = legs.slice();
  let ready = departure;
  let rode = false;
  for (let i = 0; i < out.length; i++) {
    const leg = out[i]!;
    if (leg.kind === 'walk') {
      out[i] = { ...leg, departure: ready, arrival: ready + leg.minutes };
      ready += leg.minutes;
      continue;
    }
    const trip = earliestTripLeavingAt(tt, leg, ready + (rode ? transferMinutes : 0));
    const tb = tt.tripTimeStart[trip]!;
    const arr = tt.times[tb + leg.toPos]!;
    out[i] = { ...leg, trip, departure: tt.times[tb + leg.fromPos]!, arrival: arr };
    ready = arr;
    rode = true;
  }
  return out;
}

/**
 * Home time (at the last leg's end) when leaving at `departure` and riding between the same
 * stops as `legs` (a backward journey's legs, travel order): each ride on the first trip, of
 * any line, from its boarding stop to its alighting stop that connects; walks as they are.
 * Unlike tightenBack this isn't held to the pattern or the route: the late trips between two
 * stops are often a pattern or route of their own (night trains), and holding to it would
 * mean waiting for the night. Never later than the legs' own arrival.
 */
export function arrivalViaSameStops(
  ix: TimetableIndex,
  legs: readonly Leg[],
  departure: number,
  transferMinutes = DEFAULT_TRANSFER_MINUTES,
): number {
  let ready = departure;
  let rode = false;
  for (const leg of legs) {
    if (leg.kind === 'walk') {
      ready += leg.minutes;
      continue;
    }
    const at = earliestBetween(ix, leg.fromStop, leg.toStop, ready + (rode ? transferMinutes : 0));
    // The leg's own trip connects (every earlier leg got no later), so `at` is never worse.
    ready = Math.min(at, leg.arrival);
    rode = true;
  }
  return ready;
}

/** Earliest arrival at `to` on any trip leaving `from` at `ready` or later (Infinity: none). */
function earliestBetween(ix: TimetableIndex, from: number, to: number, ready: number): number {
  const { tt } = ix;
  let best = Infinity;
  for (let i = ix.stopPatStart[from]!; i < ix.stopPatStart[from + 1]!; i++) {
    const p = ix.stopPatPattern[i]!;
    const t0 = tt.patternTripStart[p]!;
    const t1 = tt.patternTripStart[p + 1]!;
    if (t0 === t1) continue;
    const base = tt.patternStopStart[p]!;
    const fromPos = ix.stopPatPos[i]!;
    if (tt.patternStopFlags[base + fromPos]! & NO_PICKUP) continue;
    const n = tt.patternStopStart[p + 1]! - base;
    let toPos = -1;
    for (let k = fromPos + 1; k < n; k++)
      if (tt.patternStops[base + k] === to && !(tt.patternStopFlags[base + k]! & NO_DROPOFF)) {
        toPos = k;
        break;
      }
    if (toPos < 0) continue;
    // FIFO: the first trip leaving at `ready` or later arrives first.
    let lo = t0;
    let hi = t1;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (tt.times[tt.tripTimeStart[mid]! + fromPos]! >= ready) hi = mid;
      else lo = mid + 1;
    }
    if (lo < t1) best = Math.min(best, tt.times[tt.tripTimeStart[lo]! + toPos]!);
  }
  return best;
}

/** Walks start when the leg before them ends (forward legs only start with a ride). */
function retimeWalks(legs: Leg[]): void {
  for (let i = 1; i < legs.length; i++) {
    const leg = legs[i]!;
    if (leg.kind !== 'walk') continue;
    const dep = legs[i - 1]!.arrival;
    legs[i] = { ...leg, departure: dep, arrival: dep + leg.minutes };
  }
}

function latestTripArrivingBy(tt: Timetable, leg: RideLeg, need: number): number {
  let lo = leg.trip; // the original trip connects, and trips are FIFO
  let hi = tt.patternTripStart[leg.pattern + 1]!;
  while (lo + 1 < hi) {
    const mid = (lo + hi) >>> 1;
    if (tt.times[tt.tripTimeStart[mid]! + leg.toPos]! <= need) lo = mid;
    else hi = mid;
  }
  return lo;
}

function earliestTripLeavingAt(tt: Timetable, leg: RideLeg, ready: number): number {
  let lo = tt.patternTripStart[leg.pattern]!;
  let hi = leg.trip; // the original trip connects
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (tt.times[tt.tripTimeStart[mid]! + leg.fromPos]! >= ready) hi = mid;
    else lo = mid + 1;
  }
  return lo;
}

// ---------------------------------------------------------------------------------------------
// Choosing a journey per stop

/** The journey chosen at each stop (only the stops asked for; the rest are unreached). */
export type StopChoice = {
  /** Arrival (forward) / departure (backward) of the chosen journey; unreached if none. */
  time: Int32Array;
  /** Its ride count. */
  rides: Int8Array;
  /** When it leaves home (forward) / gets home (backward), after tightening when used. */
  home: Int32Array;
  /** Which RAPTOR run it comes from (index into the runs merged by mergeChoices). */
  run: Uint8Array;
};

/**
 * Merge `from` (run number `run`) into `into` at `stops`: take its journey where it's better
 * (earlier arrival forward, later departure backward), or as good with fewer rides.
 */
export function mergeChoices(
  into: StopChoice,
  from: StopChoice,
  run: number,
  stops: ArrayLike<number>,
  isForward: boolean,
): void {
  for (let i = 0; i < stops.length; i++) {
    const s = stops[i]!;
    const t = from.time[s]!;
    if (from.rides[s]! < 0) continue;
    const cur = into.time[s]!;
    const better =
      into.rides[s]! < 0 ||
      (isForward ? t < cur : t > cur) ||
      (t === cur && from.rides[s]! < into.rides[s]!);
    if (!better) continue;
    into.time[s] = t;
    into.rides[s] = from.rides[s]!;
    into.home[s] = from.home[s]!;
    into.run[s] = run;
  }
}

/** A journey to a stop: its ride count, its time at the stop and its home time. */
export type JourneyOption = { rides: number; time: number; home: number };

/**
 * The journeys at stop `s` (one per ride count that improves on fewer rides, fewest rides
 * first) whose transport time is within `limit`: measured after tightening, or as found with
 * mode 'anyRides'.
 */
export function journeyOptions(
  ix: TimetableIndex,
  r: RaptorResult,
  s: number,
  originWalk: Int32Array,
  limit: number,
  mode: TransportLimitMode,
  transferMinutes = DEFAULT_TRANSFER_MINUTES,
): JourneyOption[] {
  const out: JourneyOption[] = [];
  const fwd = r.direction === 'forward';
  for (let k = 0; k < r.rounds.length; k++) {
    const t = r.rounds[k]![s]!;
    if (t === r.unreached || (k > 0 && t === r.rounds[k - 1]![s])) continue;
    let h = r.homeRounds[k]![s]!;
    if (mode !== 'anyRides' && k > 0) h = tightenedHome(ix, r, s, k, originWalk, transferMinutes);
    if (fwd ? t - h > limit : h - t > limit) continue;
    out.push({ rides: k, time: t, home: h });
  }
  return out;
}

/**
 * For each of `stops`, the journey that decides feasibility: the fastest within `limit`
 * transport minutes (per `mode`), fewer rides on a tie. (Preferring fewer rides when a little
 * slower is done per result in buildHit, only where the hike still fits.) With `beat`, stops
 * where this run can't do better than `beat` are skipped (left unreached), which saves the
 * tightening when merging several runs.
 */
export function chooseJourneys(
  ix: TimetableIndex,
  r: RaptorResult,
  stops: ArrayLike<number>,
  originWalk: Int32Array,
  limit: number,
  mode: TransportLimitMode,
  transferMinutes = DEFAULT_TRANSFER_MINUTES,
  beat?: StopChoice,
): StopChoice {
  const S = ix.tt.stopCount;
  const fwd = r.direction === 'forward';
  const time = new Int32Array(S).fill(r.unreached);
  const rides = new Int8Array(S).fill(-1);
  const home = new Int32Array(S).fill(r.unreached);
  for (let i = 0; i < stops.length; i++) {
    const s = stops[i]!;
    const bestT = r.best[s]!;
    if (bestT === r.unreached) continue;
    if (beat && beat.rides[s]! >= 0 && (fwd ? bestT > beat.time[s]! : bestT < beat.time[s]!))
      continue;
    if (mode === 'best') {
      const h = r.home[s]!;
      if (fwd ? bestT - h > limit : h - bestT > limit) continue;
      time[s] = bestT;
      home[s] = h;
      rides[s] = r.rounds.findIndex((l) => l[s] === bestT);
      continue;
    }
    // The last option is the fastest (each improves on fewer rides).
    const o = journeyOptions(ix, r, s, originWalk, limit, mode, transferMinutes).at(-1);
    if (!o) continue;
    time[s] = o.time;
    home[s] = o.home;
    rides[s] = o.rides;
  }
  return { time, rides, home, run: new Uint8Array(S) };
}

/** Home time of the tightened journey behind rounds[k][s]. */
function tightenedHome(
  ix: TimetableIndex,
  r: RaptorResult,
  s: number,
  k: number,
  originWalk: Int32Array,
  transferMinutes: number,
): number {
  const j = journey(ix, r, s, k)!;
  if (j.legs.length === 0) return j.home;
  if (r.direction === 'forward') {
    const legs = tightenOut(ix, j.legs, j.to.time, transferMinutes);
    const first = legs[0] as RideLeg;
    return first.departure - originWalk[first.fromStop]!;
  }
  const legs = tightenBack(ix, j.legs, j.from.time, transferMinutes);
  const last = legs[legs.length - 1] as RideLeg;
  return last.arrival + originWalk[last.toStop]!;
}

// ---------------------------------------------------------------------------------------------
// The search

/** Everything a search needs; the app keeps one per loaded day. */
export type SearchContext = {
  index: TimetableIndex;
  meta: Meta;
  trails: PreparedTrails;
};

const dayEnds = new WeakMap<Timetable, number>();

/** The last time in a day file: the default "home by". */
export function dayEnd(tt: Timetable): number {
  let end = dayEnds.get(tt);
  if (end === undefined) {
    end = 0;
    for (const t of tt.times) if (t > end) end = t;
    dayEnds.set(tt, end);
  }
  return end;
}

const now = () => performance.now();

export function searchHikes(
  ctx: SearchContext,
  params: SearchParams,
  options: SearchOptions = {},
): SearchResult {
  const t0 = now();
  const { index: ix, trails: prep } = ctx;
  const { trails } = prep;
  const raptorOptions = {
    maxRides: options.maxRides ?? DEFAULT_MAX_RIDES,
    transferMinutes: options.transferMinutes ?? DEFAULT_TRANSFER_MINUTES,
  };
  const transfer = raptorOptions.transferMinutes;
  const homeBy = params.homeBy ?? dayEnd(ix.tt);
  const limit = params.maxTransportMinutes;
  const timings: SearchTimings = { raptor: 0, choose: 0, sections: 0, results: 0, total: 0 };
  const empty = (originStops: number): SearchResult => {
    timings.total = now() - t0;
    return {
      date: params.date,
      hits: [],
      originStops,
      feasibleSections: 0,
      feasiblePieces: 0,
      homeBy,
      elapsedMs: timings.total,
      timings,
    };
  };

  // 1. Origin stops.
  const near = stopsNear(ix, params.origin.lat, params.origin.lon, ORIGIN_RADIUS_M).sort(
    (a, b) => a.stop - b.stop,
  );
  if (near.length === 0) return empty(0);
  const originWalk = new Int32Array(ix.tt.stopCount);
  for (const n of near) originWalk[n.stop] = n.minutes;

  // 2–3. RAPTOR both ways (one or a few runs each), and a journey per access stop within the
  // transport limit.
  const mode = options.transportLimit ?? 'extraRuns';
  const { departures, deadlines } = searchRuns(params, homeBy, mode);
  const outs: RaptorResult[] = [];
  const backs: RaptorResult[] = [];
  let fwd: StopChoice | undefined;
  let bwd: StopChoice | undefined;
  let t = now();
  for (const d of departures) {
    t = now();
    const seeds: Seed[] = near.map((n) => ({
      stop: n.stop,
      time: d + n.minutes,
      walkMinutes: n.minutes,
    }));
    const r = forward(ix, seeds, raptorOptions);
    outs.push(r);
    timings.raptor += now() - t;
    t = now();
    const c = chooseJourneys(ix, r, prep.accessStops, originWalk, limit, mode, transfer, fwd);
    if (fwd) mergeChoices(fwd, c, outs.length - 1, prep.accessStops, true);
    else fwd = c;
    timings.choose += now() - t;
  }
  for (const d of deadlines) {
    t = now();
    const seeds: Seed[] = near.map((n) => ({
      stop: n.stop,
      time: d - n.minutes,
      walkMinutes: n.minutes,
    }));
    const r = backward(ix, seeds, raptorOptions);
    backs.push(r);
    timings.raptor += now() - t;
    t = now();
    const c = chooseJourneys(ix, r, prep.accessStops, originWalk, limit, mode, transfer, bwd);
    if (bwd) mergeChoices(bwd, c, backs.length - 1, prep.accessStops, false);
    else bwd = c;
    timings.choose += now() - t;
  }
  if (!fwd || !bwd) throw new Error('searchHikes: no RAPTOR runs');

  // 4–5. Sections: hiking range, margin, then the best per piece.
  t = now();
  const scan = scanSections(prep, fwd, bwd, params.hikeMinutes.min, params.hikeMinutes.max);
  const { secPiece } = prep;
  const P = trails.pieces.length;
  const pieceBest = new Int32Array(P).fill(-1);
  const pieceScore = new Float64Array(P);
  const feasibleSections = scan.feasible;
  for (let i = 0; i < scan.fromIdx.length; i++) {
    if (scan.fromIdx[i]! < 0) continue;
    const score = scan.score[i]!;
    const p = secPiece[i]!;
    // Ties keep the lower section index (sections are scanned in order).
    if (pieceBest[p] === -1 || score > pieceScore[p]!) {
      pieceBest[p] = i;
      pieceScore[p] = score;
    }
  }
  const ranked: number[] = [];
  for (let p = 0; p < P; p++) if (pieceBest[p]! >= 0) ranked.push(p);
  const feasiblePieces = ranked.length;
  ranked.sort((a, b) => pieceScore[b]! - pieceScore[a]! || pieceBest[a]! - pieceBest[b]!);
  timings.sections = now() - t;

  // 6. Journeys and names for the results shown.
  t = now();
  const isFriday = weekdayOf(params.date) === 5;
  const hits = ranked.slice(0, params.limit ?? DEFAULT_RESULT_LIMIT).map((p) => {
    const i = pieceBest[p]!;
    const fi = scan.fromIdx[i]!;
    const ti = scan.toIdx[i]!;
    return buildHit({
      ctx,
      outs,
      backs,
      fwd,
      bwd,
      originWalk,
      near,
      transfer,
      limit,
      mode,
      section: i,
      fi,
      ti,
      hikeMinutes: scan.hike[i]!,
      score: pieceScore[p]!,
      isFriday,
    });
  });
  timings.results = now() - t;
  timings.total = now() - t0;
  return {
    date: params.date,
    hits,
    originStops: near.length,
    feasibleSections,
    feasiblePieces,
    homeBy,
    elapsedMs: timings.total,
    timings,
  };
}

type HitInput = {
  ctx: SearchContext;
  outs: RaptorResult[];
  backs: RaptorResult[];
  fwd: StopChoice;
  bwd: StopChoice;
  originWalk: Int32Array;
  near: readonly { stop: number; meters: number; minutes: number }[];
  transfer: number;
  limit: number;
  mode: TransportLimitMode;
  section: number;
  fi: number;
  ti: number;
  hikeMinutes: number;
  score: number;
  isFriday: boolean;
};

function buildHit(x: HitInput): SearchHit {
  const { ctx, transfer } = x;
  const { index: ix, meta, trails: prep } = ctx;
  const section = prep.trails.sections[x.section]!;
  const p = prep.secPiece[x.section]!;
  const piece = prep.trails.pieces[p]!;
  const fromStop = prep.apStop[x.fi]!;
  const toStop = prep.apStop[x.ti]!;
  const walkToTrailM = prep.apWalkM[x.fi]!;
  const walkFromTrailM = prep.apWalkM[x.ti]!;
  const walkToTrailMinutes = prep.apWalkMin[x.fi]!;
  const walkFromTrailMinutes = prep.apWalkMin[x.ti]!;
  // The fastest journeys decided feasibility and ranking. Show one with fewer rides instead
  // when it's at most FEWER_RIDES_SLACK_MINUTES slower and the hike still fits.
  const outRun = x.outs[x.fwd.run[fromStop]!]!;
  const backRun = x.backs[x.bwd.run[toStop]!]!;
  let out: JourneyOption = {
    rides: x.fwd.rides[fromStop]!,
    time: x.fwd.time[fromStop]!,
    home: x.fwd.home[fromStop]!,
  };
  let back: JourneyOption = {
    rides: x.bwd.rides[toStop]!,
    time: x.bwd.time[toStop]!,
    home: x.bwd.home[toStop]!,
  };
  if (x.mode !== 'best') {
    const fits = (o: JourneyOption, b: JourneyOption) => b.time - o.time - x.hikeMinutes >= 0;
    const opts = (r: RaptorResult, s: number) =>
      journeyOptions(ix, r, s, x.originWalk, x.limit, x.mode, transfer);
    for (const o of opts(outRun, fromStop)) {
      if (o.rides >= out.rides) break;
      if (o.time <= out.time + FEWER_RIDES_SLACK_MINUTES && fits(o, back)) {
        out = o;
        break;
      }
    }
    for (const b of opts(backRun, toStop)) {
      if (b.rides >= back.rides) break;
      if (b.time >= back.time - FEWER_RIDES_SLACK_MINUTES && fits(out, b)) {
        back = b;
        break;
      }
    }
  }
  const arriveStart = out.time;
  const lastRideHome = back.time;
  const trailMinutes = naismithMinutes(section.trailM, section.climbM);
  const margin = lastRideHome - arriveStart - x.hikeMinutes;

  const stopInfo = (s: number): SearchStop => {
    const m = meta.stops[s]!;
    const info: SearchStop = { stop: s, name: m.name, city: m.city, code: m.code };
    if (m.nameEn !== undefined) info.nameEn = m.nameEn;
    return info;
  };
  const place = (s: number): SearchPlace => ({ kind: 'stop', ...stopInfo(s) });
  // Whole meters: the last digits of Math.cos (in fastMeters) differ between JS engines.
  const originWalkM = (s: number) =>
    Math.round((x.near.find((n) => n.stop === s)?.meters ?? 0) * WALK_DETOUR);
  const convert = (legs: readonly Leg[]): SearchLeg[] =>
    legs.map((leg): SearchLeg => {
      if (leg.kind === 'walk')
        return {
          kind: 'walk',
          from: place(leg.fromStop),
          to: place(leg.toStop),
          departure: leg.departure,
          arrival: leg.arrival,
          minutes: leg.minutes,
          meters: leg.minutes * WALK_METERS_PER_MINUTE, // transfers are stored in minutes only
        };
      const route = meta.routes[leg.route]!;
      const agency = meta.agencies[route.agency];
      return {
        kind: 'ride',
        line: routeDisplayName(route),
        longName: route.longName,
        routeType: route.type,
        agency: agency?.nameEn ?? agency?.name ?? '',
        from: stopInfo(leg.fromStop),
        to: stopInfo(leg.toStop),
        departure: leg.departure,
        arrival: leg.arrival,
        stopCount: leg.toPos - leg.fromPos,
      };
    });

  // Out: home → start stop → trail.
  const jo = journey(ix, outRun, fromStop, out.rides)!;
  const outLegs = jo.legs.length > 0 ? tightenOut(ix, jo.legs, arriveStart, transfer) : [];
  const firstStop = jo.from.stop;
  const firstRide = outLegs[0];
  const leaveHome = firstRide
    ? firstRide.departure - x.originWalk[firstStop]!
    : arriveStart - x.originWalk[firstStop]!;
  const legsOut: SearchLeg[] = [
    {
      kind: 'walk',
      from: { kind: 'origin' },
      to: place(firstStop),
      departure: leaveHome,
      arrival: leaveHome + x.originWalk[firstStop]!,
      minutes: x.originWalk[firstStop]!,
      meters: originWalkM(firstStop),
    },
    ...convert(outLegs),
    {
      kind: 'walk',
      from: place(fromStop),
      to: { kind: 'trail' },
      departure: arriveStart,
      arrival: arriveStart + walkToTrailMinutes,
      minutes: walkToTrailMinutes,
      meters: walkToTrailM,
    },
  ];

  // Back: trail → end stop → home.
  const jb = journey(ix, backRun, toStop, back.rides)!;
  const backLegs = jb.legs.length > 0 ? tightenBack(ix, jb.legs, lastRideHome, transfer) : [];
  const lastStop = jb.to.stop;
  const arriveEnd = arriveStart + x.hikeMinutes;
  // Without a ride (the hike ends near home) walk home at once.
  const reachedLast = backLegs.at(-1)?.arrival ?? arriveEnd;
  const homeArrival = reachedLast + x.originWalk[lastStop]!;
  // Leaving the end stop as soon as the hike is done, on the same lines.
  const homeIfLeaveAfterHike =
    arrivalViaSameStops(ix, backLegs, arriveEnd, transfer) + x.originWalk[lastStop]!;
  const legsBack: SearchLeg[] = [
    {
      kind: 'walk',
      from: { kind: 'trail' },
      to: place(toStop),
      departure: arriveEnd - walkFromTrailMinutes,
      arrival: arriveEnd,
      minutes: walkFromTrailMinutes,
      meters: walkFromTrailM,
    },
    ...convert(backLegs),
    {
      kind: 'walk',
      from: place(lastStop),
      to: { kind: 'origin' },
      departure: reachedLast,
      arrival: homeArrival,
      minutes: x.originWalk[lastStop]!,
      meters: originWalkM(lastStop),
    },
  ];

  const lines = (legs: SearchLeg[]) => legs.flatMap((l) => (l.kind === 'ride' ? [l.line] : []));
  const hit: SearchHit = {
    section: x.section,
    piece: p,
    relationId: piece.relationId,
    name: piece.name,
    nameGenerated: piece.nameGenerated,
    nameEnGenerated: piece.nameEnGenerated,
    colour: piece.colour,
    isLoop: prep.pieceIsLoop[p] === 1,
    pieceLengthM: prep.pieceLengthM[p]!,
    trailM: section.trailM,
    climbM: section.climbM,
    trailMinutes,
    hikeMinutes: x.hikeMinutes,
    walkToTrailM,
    walkToTrailMinutes,
    walkFromTrailM,
    walkFromTrailMinutes,
    startStop: stopInfo(fromStop),
    endStop: stopInfo(toStop),
    leaveHome,
    arriveStart,
    trailStart: arriveStart + walkToTrailMinutes,
    arriveEnd,
    trailEnd: lastRideHome - walkFromTrailMinutes,
    lastRideHome,
    homeArrival,
    homeIfLeaveAfterHike,
    margin,
    travelOutMinutes: arriveStart - leaveHome,
    travelBackMinutes: backLegs.length > 0 ? homeArrival - lastRideHome : x.originWalk[lastStop]!,
    score: x.score,
    ridesOut: outLegs.filter((l) => l.kind === 'ride').length,
    ridesBack: backLegs.filter((l) => l.kind === 'ride').length,
    linesOut: lines(legsOut),
    linesBack: lines(legsBack),
    legsOut,
    legsBack,
    lastBusWarning: margin < LAST_BUS_WARNING_MINUTES,
    isFriday: x.isFriday,
  };
  if (piece.nameEn !== undefined) hit.nameEn = piece.nameEn;
  return hit;
}
