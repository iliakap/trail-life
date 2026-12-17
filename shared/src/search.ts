/* eslint-disable @typescript-eslint/no-non-null-assertion --
   Hot loops over typed arrays whose indexes are in range by construction (prepareTrails,
   checkTrails, checkDataset); `!` costs nothing at run time. */
// One search (TECH_DESIGN §6.1), pure and DOM-free: the app's worker and Node tests call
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
//    and the best by score (sectionScore(), TECH_DESIGN §6.4), then the larger margin.
//    (Choosing each end alone, as sectionTiming() does, can pick a stop whose walk pushes the
//    hike out of range where another fits: Azrieli, Thursday, home by 23:00, 50 pieces vs 64.)
//    With an area (SearchParams.area, the results map), only the sections whose start access
//    point is in it go on (the focus lookup still sees them all).
//    Then one result per trail (OSM relation; a relation can be split into several pieces),
//    its best section by score; the top `limit`, ranked. Each result also carries up to
//    MAX_OTHER_OPTIONS other sections of the same trail, on other stretches (otherOptions).
// 6. Rebuild and tighten the journeys of those results only, and resolve names from meta.
// Steps 1–4 don't depend on the area, limit or focus: the last search's are kept per day and
// reused when only those change (panning the map: a few ms instead of ~200 ms).
//
// Score (TECH_DESIGN §6.4, first version):
//   nature × min(1, hike / desired) × hike / (hike + travel out + travel back),
//   desired = the middle of the hiking range.
// `nature` is the section's natureShare from the trails file: the share of its trail outside
// built-up land in OSM (TECH_DESIGN §6.4). Sections under MIN_NATURE_SHARE are left out of the
// search altogether (TECH_DESIGN §6.4's default), not just ranked low: the share is measured from
// land use, so a section under it really is mostly town.
// A trails file without natureShare (built before it existed) gets a stop-density proxy
// instead: 1 − the share of the section's trail with at least BUILT_UP_MIN_STOPS stops within
// BUILT_UP_RADIUS_M (dense stops ≈ built-up land), floored at NATURE_FLOOR so mostly urban
// sections sink but aren't hidden (the proxy wrongly sinks trails like the Haifa Wadis, so it
// mustn't hide them). Both are worked out once per trails load (prepareTrails).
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
import {
  buildStopGrid,
  stopsNear,
  stopsNearPoint,
  type TimetableIndex,
} from './timetable-index.ts';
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
/** Most other sections of the same trail kept with a result (SearchHit.otherOptions). */
export const MAX_OTHER_OPTIONS = 5;
/** Trails past `limit` that are also built and rescored before the cut (see searchHikes). */
export const RESCORE_EXTRA_TRAILS = 5;
/**
 * Another section of the same trail is an "other option" only if at most this share of it
 * (or of a chosen one, whichever is shorter) runs over a stretch already chosen.
 */
export const OTHER_OPTION_MAX_OVERLAP = 0.5;

/**
 * Sections with a natureShare (from the build's land use) below this are left out (TECH_DESIGN
 * §6.4: "sections under 50% nature are left out by default"). prepareTrails can lower it.
 */
export const MIN_NATURE_SHARE = 0.5;
// The stop-density proxy for trails files without natureShare (see the header).
/** A trail point is "built-up" when at least BUILT_UP_MIN_STOPS stops are this close, meters. */
export const BUILT_UP_RADIUS_M = 400;
export const BUILT_UP_MIN_STOPS = 4;
/** The proxy never goes below this, so a fully urban section still ranks (last). */
export const NATURE_FLOOR = 0.1;

/** Search inputs (TECH_DESIGN §1, §6.1). Times are minutes after midnight of `date`. */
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
  /**
   * Personal pace (TECH_DESIGN Q10): scales every hiking minute (the walks to and from the trail and
   * the trail, Naismith × factor). 1.2 = "I take 20% longer". Default 1 (plain Naismith).
   */
  speedFactor?: number;
  /** Be home by this time. Default: no deadline within the service day. */
  homeBy?: number;
  /** Most results. Default DEFAULT_RESULT_LIMIT. */
  limit?: number;
  /**
   * Also look for this stretch of a trail (a favourite): the result's `focusHit` is the best
   * feasible section covering it, wherever its trail ranks and even when it is not among a
   * trail's otherOptions. See FOCUS_MIN_OVERLAP.
   */
  focus?: Stretch;
  /**
   * Only hikes that start in this box (degrees, WGS84; edges inclusive): a section is eligible
   * when its start access point (where the walker joins the trail, `startLat`/`startLon` of the
   * hit) lies inside. Applied per section before each trail's best section and its otherOptions
   * are chosen, so a long trail shows up in every area its sections start in, as its best
   * section starting there. The feasible counts and `relaxations` are of the area too; `focus` /
   * `focusHit` is not limited to it. Leave it out for the whole country. A search that differs
   * from the one before only in `area` and `limit` (and `focus`) reuses its RAPTOR runs and
   * section scan (see searchHikes).
   */
  area?: Area;
};

/** A lat/lon box, degrees (WGS84), edges inclusive. */
export type Area = { south: number; west: number; north: number; east: number };

/** The point is in the box (edges included). */
export function inArea(area: Area, lat: number, lon: number): boolean {
  return lat >= area.south && lat <= area.north && lon >= area.west && lon <= area.east;
}

/**
 * A hike's place on a trail, stable across data builds (unlike section indices): the OSM
 * relation, the piece of it (its first point and length; a relation can have several pieces,
 * each with distances from 0), and where the section starts and ends along the piece (distM,
 * meters, in walking direction: end < start walks backward). On a loop (loopM = one lap, else
 * 0) positions run on past the lap on the repeated stretch, so compare them modulo the lap.
 */
export type Stretch = {
  relationId: number;
  pieceLat: number;
  pieceLon: number;
  pieceLengthM: number;
  loopM: number;
  startAlongM: number;
  endAlongM: number;
};

/** The least overlap, of the shorter stretch, for a section to count as a focus stretch. */
export const FOCUS_MIN_OVERLAP = 0.5;
/** How far a piece's first point and length may differ between builds, degrees / meters. */
const PIECE_START_TOLERANCE_DEG = 0.003;
const PIECE_LENGTH_TOLERANCE_M = 200;

/** Both stretches are on the same piece of the same relation (within the build tolerance). */
export function samePiece(a: Stretch, b: Stretch): boolean {
  return (
    a.relationId === b.relationId &&
    Math.abs(a.pieceLat - b.pieceLat) <= PIECE_START_TOLERANCE_DEG &&
    Math.abs(a.pieceLon - b.pieceLon) <= PIECE_START_TOLERANCE_DEG &&
    Math.abs(a.pieceLengthM - b.pieceLengthM) <= PIECE_LENGTH_TOLERANCE_M
  );
}

/**
 * How much of the shorter of two stretches' ground the other covers, 0..1 (direction ignored;
 * the pieces must match, else 0). Positions are compared round a loop's lap, so a stretch
 * across the loop's start overlaps what it covers on both sides of it.
 */
export function stretchOverlap(a: Stretch, b: Stretch): number {
  if (!samePiece(a, b)) return 0;
  const aLo = Math.min(a.startAlongM, a.endAlongM);
  const aHi = Math.max(a.startAlongM, a.endAlongM);
  const bLo = Math.min(b.startAlongM, b.endAlongM);
  const bHi = Math.max(b.startAlongM, b.endAlongM);
  const shorter = Math.min(aHi - aLo, bHi - bLo);
  if (shorter <= 0) return 0;
  const lap = a.loopM;
  const shifts = lap > 0 ? [-2 * lap, -lap, 0, lap, 2 * lap] : [0];
  let best = 0;
  for (const d of shifts) best = Math.max(best, Math.min(aHi, bHi + d) - Math.max(aLo, bLo + d));
  return Math.min(1, best / shorter);
}

/** A hit's stretch. */
export function hitStretch(h: SearchHit): Stretch {
  return {
    relationId: h.relationId,
    pieceLat: h.pieceLat,
    pieceLon: h.pieceLon,
    pieceLengthM: h.pieceLengthM,
    loopM: h.isLoop ? h.pieceLengthM : 0,
    startAlongM: h.startAlongM,
    endAlongM: h.endAlongM,
  };
}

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
  /**
   * Reuse the last search's RAPTOR runs and section scan when only area, limit or focus
   * differ (searchHikes). Default true; false always computes them and keeps nothing.
   */
  reuse?: boolean;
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
  /** Operator name in Hebrew (meta), '' when unknown. */
  agencyHe: string;
  from: SearchStop;
  to: SearchStop;
  departure: number;
  arrival: number;
  /** Stops ridden past (alighting stop included). */
  stopCount: number;
  /**
   * Where the ride is in the day's timetable: its pattern (an index into that day file only,
   * pattern ids differ between days) and the positions of the boarding and alighting stops in
   * it. The detail map draws the ride along the route shape through those stops (shapes.ts).
   */
  pattern: number;
  fromPos: number;
  toPos: number;
};

export type SearchLeg = SearchWalkLeg | SearchRideLeg;

/**
 * One result (one trail, i.e. one OSM relation: its best section). Times are minutes after midnight of the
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
  /**
   * Where the section starts and ends along its piece (distM of its access points, meters, in
   * walking direction) and the piece's first point: a Stretch (hitStretch), stable across data
   * builds unlike `section`. Identifies a hike for favourites (app/src/ui/personal.ts).
   */
  startAlongM: number;
  endAlongM: number;
  pieceLat: number;
  pieceLon: number;
  /**
   * Where the hike starts: the section's start access point on the trail (the map pin, and
   * what SearchParams.area is tested against), degrees.
   */
  startLat: number;
  startLon: number;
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
   * line (arrivalViaSameStops). ≤ homeArrival. The legs are legsAfterHike.
   */
  homeIfLeaveAfterHike: number;
  /** lastRideHome − arriveEnd, minutes (≥ 0). */
  margin: number;
  /** Transport minutes: arriveStart − leaveHome; homeArrival − lastRideHome (ridesBack = 0: the walk). */
  travelOutMinutes: number;
  travelBackMinutes: number;
  /** The score (header) of the journeys shown: from travelOutMinutes and travelBackMinutes. */
  score: number;
  /**
   * Share of the section's trail outside built-up land, 0..1: the trails file's natureShare,
   * or for an older file without it the stop-density proxy (header) before NATURE_FLOOR.
   */
  natureShare: number;
  ridesOut: number;
  ridesBack: number;
  /** Display names of the lines, in travel order. */
  linesOut: string[];
  linesBack: string[];
  legsOut: SearchLeg[];
  legsBack: SearchLeg[];
  /**
   * The earliest way home when leaving as soon as the hike is done: legsBack's stops, each ride
   * on the first trip between them that connects (any line). Ends at homeIfLeaveAfterHike.
   */
  legsAfterHike: SearchLeg[];
  /**
   * Other sections of the same trail on other stretches, best first (at most
   * MAX_OTHER_OPTIONS; empty in an option itself). For the detail view.
   */
  otherOptions: SearchHit[];
  /** margin < LAST_BUS_WARNING_MINUTES. */
  lastBusWarning: boolean;
  /** The day is a Friday: label the warning "before Shabbat". */
  isFriday: boolean;
};

/** One input relaxed (the rest as searched) and the number of trails that would then fit. */
export type Relaxation =
  | { kind: 'transport'; maxTransportMinutes: number; trails: number }
  | { kind: 'hikeRange'; hikeMinutes: { min: number; max: number }; trails: number }
  | { kind: 'homeBy'; homeBy: number; trails: number }
  | { kind: 'departure'; earliestDeparture: number; trails: number };

export type SearchTimings = {
  /**
   * True when RAPTOR, the journey choice and the section scan were reused from the search
   * before (same inputs but area / limit / focus); raptor, choose and part of sections are 0.
   */
  reused: boolean;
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
  /**
   * Feasible sections before grouping, and the pieces and trails (relations) they're on; with
   * params.area, only the sections starting in it.
   */
  feasibleSections: number;
  feasiblePieces: number;
  feasibleTrails: number;
  /**
   * Only when nothing fits (hits empty, origin stops found): how many trails would fit with
   * one input relaxed at a time, for the empty state's suggestions.
   */
  relaxations?: Relaxation[];
  /** With params.focus: the best feasible section covering it, if there is one. */
  focusHit?: SearchHit;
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
  /** Trail (OSM relation) of each piece, numbered 0.. in order of first appearance. */
  pieceTrail: Uint32Array;
  trailCount: number;
  /**
   * Where each section starts (its `from` access point on the trail), degrees; NaN when the
   * trails have no pieces (hand-made test trails).
   */
  secStartLat: Float64Array;
  secStartLon: Float64Array;
  /** Where each section runs on its piece: from secLoM to secHiM along it (distM), meters. */
  secLoM: Float64Array;
  secHiM: Float64Array;
  /** True when the nature figures come from the trails file's natureShare, false: the proxy. */
  natureFromLandUse: boolean;
  /** The section's natureShare, or the proxy's 1 − built-up share (header), 0..1. */
  secNatureShare: Float64Array;
  /**
   * The score's nature factor. From natureShare: the share, or 0 below minNatureShare (the
   * section is left out: scanSections skips nature 0). Proxy: max(NATURE_FLOOR, share).
   */
  secNature: Float64Array;
};

/** Stop coordinates (meta.stops), for the nature proxy. */
export type StopCoords = readonly { lat: number; lon: number }[];

/**
 * Per piece, the prefix count of its points that are "built-up" (≥ BUILT_UP_MIN_STOPS stops
 * within BUILT_UP_RADIUS_M): built[p][j] = built-up points among points 0 .. j−1.
 * The nature proxy for files without natureShare (header). About 50 ms in Node for the country.
 */
function builtUpPrefix(trails: Trails, stops: StopCoords): Uint32Array[] {
  const lat = Float64Array.from(stops, (s) => s.lat);
  const lon = Float64Array.from(stops, (s) => s.lon);
  const grid = buildStopGrid(lat, lon);
  return trails.pieces.map((p) => {
    const n = p.points.lat.length;
    const pre = new Uint32Array(n + 1);
    for (let i = 0; i < n; i++) {
      const near = stopsNearPoint(
        grid,
        lat,
        lon,
        p.points.lat[i]!,
        p.points.lon[i]!,
        BUILT_UP_RADIUS_M,
      );
      pre[i + 1] = pre[i]! + (near.length >= BUILT_UP_MIN_STOPS ? 1 : 0);
    }
    return pre;
  });
}

/**
 * `stops` (meta.stops) are used only for the nature proxy, when the file has no natureShare.
 * `minNatureShare` (default MIN_NATURE_SHARE): sections with a lower natureShare are left out.
 */
export function prepareTrails(
  trails: Trails,
  stops: StopCoords,
  options: { minNatureShare?: number } = {},
): PreparedTrails {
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
  const accessStops: number[] = [];
  used.forEach((u, s) => {
    if (u) accessStops.push(s);
  });
  const N = trails.sections.length;
  const secFrom = new Uint32Array(N);
  const secTo = new Uint32Array(N);
  const secTrailM = new Float64Array(N);
  const secClimbM = new Float64Array(N);
  const secPiece = new Uint32Array(N);
  const secLoM = new Float64Array(N);
  const secHiM = new Float64Array(N);
  const secStartLat = new Float64Array(N).fill(NaN);
  const secStartLon = new Float64Array(N).fill(NaN);
  const secNatureShare = new Float64Array(N);
  const secNature = new Float64Array(N);
  // The file has natureShare on every section or on none (encodeTrails).
  const natureFromLandUse = trails.sections[0]?.natureShare !== undefined;
  const minNature = options.minNatureShare ?? MIN_NATURE_SHARE;
  const built = natureFromLandUse ? [] : builtUpPrefix(trails, stops);
  trails.sections.forEach((s, i) => {
    secFrom[i] = s.from;
    secTo[i] = s.to;
    secTrailM[i] = s.trailM;
    secClimbM[i] = s.climbM;
    const a = trails.accessPoints[s.from]!;
    const b = trails.accessPoints[s.to]!;
    secPiece[i] = a.piece;
    const lo = Math.min(a.point, b.point);
    const hi = Math.max(a.point, b.point);
    // (Hand-made test trails may leave out the pieces.)
    const pts = trails.pieces[a.piece]?.points;
    secStartLat[i] = pts?.lat[a.point] ?? NaN;
    secStartLon[i] = pts?.lon[a.point] ?? NaN;
    const dist = pts?.distM;
    secLoM[i] = dist?.[lo] ?? 0;
    secHiM[i] = dist?.[hi] ?? s.trailM;
    if (natureFromLandUse) {
      const share = s.natureShare ?? 0;
      secNatureShare[i] = share;
      secNature[i] = share >= minNature && share > 0 ? share : 0;
    } else {
      const pre = built[a.piece];
      const builtShare = pre && hi > lo ? (pre[hi]! - pre[lo]!) / (hi - lo) : 0;
      secNatureShare[i] = 1 - builtShare;
      secNature[i] = Math.max(NATURE_FLOOR, 1 - builtShare);
    }
  });
  const trailOf = new Map<number, number>();
  const pieceTrail = Uint32Array.from(trails.pieces, (p) => {
    let g = trailOf.get(p.relationId);
    if (g === undefined) {
      g = trailOf.size;
      trailOf.set(p.relationId, g);
    }
    return g;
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
    accessStops: Uint32Array.from(accessStops),
    pieceLengthM: pieceLength,
    pieceIsLoop,
    pieceTrail,
    trailCount: trailOf.size,
    secStartLat,
    secStartLon,
    secLoM,
    secHiM,
    natureFromLandUse,
    secNatureShare,
    secNature,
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
  /** sectionScore() of the pair. */
  score: Float64Array;
  /** Sections with a pair that fits. */
  feasible: number;
};

/**
 * The ranking score (TECH_DESIGN §6.4, first version; see the header):
 * nature × min(1, hike / desired) × hike / (hike + travel out + travel back), all in minutes.
 * Hikes shorter than `desired` (the middle of the hiking range) lose in proportion; the travel
 * share favours hikes that are mostly hiking. `nature` is secNature (prepareTrails).
 */
export function sectionScore(
  nature: number,
  hike: number,
  desired: number,
  travelOut: number,
  travelBack: number,
): number {
  return nature * Math.min(1, hike / desired) * (hike / (hike + travelOut + travelBack));
}

/**
 * For every section, the best start stop × end stop pair (each access point has up to ~10
 * stops): of the pairs with the hike within [hikeMin, hikeMax] (walks count as hiking, Q11)
 * and margin ≥ 0, the best score, then the larger margin, then the first (stops are stored
 * nearest first). Sections with secNature 0 (under minNatureShare) are skipped. Per-stop
 * times are each stop's own (after the transport limit and the journey choice). Not
 * sectionTiming()'s rule, which picks each end alone for the margin and so can pick a stop
 * whose walk pushes the hike out of range when another stop fits.
 */
export function scanSections(
  prep: PreparedTrails,
  out: StopTimes,
  back: StopTimes,
  hikeMin: number,
  hikeMax: number,
  speedFactor = 1,
): SectionScan {
  const { apStart, apStop, apWalkM, secFrom, secTo, secTrailM, secClimbM, secNature } = prep;
  const desired = (hikeMin + hikeMax) / 2;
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
    const nature = secNature[i]!;
    if (nature <= 0) continue; // left out: under minNatureShare (prepareTrails)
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
        const h = naismithMinutes(trailM + wf + apWalkM[kt]!, climbM) * speedFactor;
        if (h < hikeMin || h > hikeMax) continue;
        const m = backT[kt]! - e - h;
        if (m < 0) continue;
        const sc = sectionScore(nature, h, desired, tout, backTravel[kt]!);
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
 * mean waiting for the night. Never later than the legs' own arrival. The legs themselves:
 * legsViaSameStops().
 */
export function arrivalViaSameStops(
  ix: TimetableIndex,
  legs: readonly Leg[],
  departure: number,
  transferMinutes = DEFAULT_TRANSFER_MINUTES,
): number {
  const out = legsViaSameStops(ix, legs, departure, transferMinutes);
  let ready = departure;
  for (const leg of out) ready = leg.kind === 'walk' ? ready + leg.minutes : leg.arrival;
  return ready;
}

/**
 * The journey behind arrivalViaSameStops(): `legs` re-timed from `departure`, each ride moved
 * to the first trip between its two stops that connects (any line), or kept when its own trip
 * is earlier; walks start when the leg before them ends (at `departure` for a first walk).
 */
export function legsViaSameStops(
  ix: TimetableIndex,
  legs: readonly Leg[],
  departure: number,
  transferMinutes = DEFAULT_TRANSFER_MINUTES,
): Leg[] {
  const { tt } = ix;
  const out: Leg[] = [];
  let ready = departure;
  let rode = false;
  for (const leg of legs) {
    if (leg.kind === 'walk') {
      out.push({ ...leg, departure: ready, arrival: ready + leg.minutes });
      ready += leg.minutes;
      continue;
    }
    const at = earliestBetween(ix, leg.fromStop, leg.toStop, ready + (rode ? transferMinutes : 0));
    // The leg's own trip connects (every earlier leg got no later), so `at` is never worse.
    if (at && at.arrival <= leg.arrival) {
      const tb = tt.tripTimeStart[at.trip]!;
      out.push({
        ...leg,
        route: tt.tripRoute[at.trip]!,
        pattern: at.pattern,
        trip: at.trip,
        fromPos: at.fromPos,
        toPos: at.toPos,
        departure: tt.times[tb + at.fromPos]!,
        arrival: at.arrival,
      });
      ready = at.arrival;
    } else {
      out.push(leg);
      ready = leg.arrival;
    }
    rode = true;
  }
  return out;
}

type TripBetween = {
  arrival: number;
  pattern: number;
  trip: number;
  fromPos: number;
  toPos: number;
};

/** The trip arriving first at `to` among those leaving `from` at `ready` or later (null: none). */
function earliestBetween(
  ix: TimetableIndex,
  from: number,
  to: number,
  ready: number,
): TripBetween | null {
  const { tt } = ix;
  let best: TripBetween | null = null;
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
    if (lo >= t1) continue;
    const arrival = tt.times[tt.tripTimeStart[lo]! + toPos]!;
    if (!best || arrival < best.arrival) best = { arrival, pattern: p, trip: lo, fromPos, toPos };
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

/** The part of a search that doesn't depend on area, limit or focus (kept by searchHikes). */
type SearchCore = {
  homeBy: number;
  near: { stop: number; meters: number; minutes: number }[];
  originWalk: Int32Array;
  mode: TransportLimitMode;
  raptorOptions: { maxRides: number; transferMinutes: number };
  outs: RaptorResult[];
  backs: RaptorResult[];
  fwd: StopChoice;
  bwd: StopChoice;
  /** Every section, whatever the area. */
  scan: SectionScan;
  /** relaxScans(): one scan per relaxed input (trails: 0 until counted), made when first needed. */
  relaxScans?: { relaxation: Relaxation; scan: SectionScan }[];
};

/**
 * The last search's core per loaded day (keyed by the index, so it goes with the day), and
 * which trails and inputs it was for. Panning the results map reruns the search with only
 * `area` changed: the RAPTOR runs and journey choice (most of a search) are saved.
 */
const lastCore = new WeakMap<
  TimetableIndex,
  { trails: PreparedTrails; key: string; core: SearchCore }
>();

/** Every input the core depends on: all of params and options but area, limit and focus. */
function coreKey(params: SearchParams, options: SearchOptions): string {
  return JSON.stringify([
    params.date,
    params.origin.lat,
    params.origin.lon,
    params.earliestDeparture,
    params.maxTransportMinutes,
    params.hikeMinutes.min,
    params.hikeMinutes.max,
    params.speedFactor ?? 1,
    params.homeBy ?? null,
    options.transportLimit ?? 'extraRuns',
    options.maxRides ?? DEFAULT_MAX_RIDES,
    options.transferMinutes ?? DEFAULT_TRANSFER_MINUTES,
  ]);
}

/** Steps 1–4 up to the section scan (see the header). Null: no stop near the origin. */
function searchCore(
  ctx: SearchContext,
  params: SearchParams,
  options: SearchOptions,
  timings: SearchTimings,
): SearchCore | null {
  const { index: ix, trails: prep } = ctx;
  const raptorOptions = {
    maxRides: options.maxRides ?? DEFAULT_MAX_RIDES,
    transferMinutes: options.transferMinutes ?? DEFAULT_TRANSFER_MINUTES,
  };
  const transfer = raptorOptions.transferMinutes;
  const homeBy = params.homeBy ?? dayEnd(ix.tt);
  const limit = params.maxTransportMinutes;

  // 1. Origin stops.
  const near = stopsNear(ix, params.origin.lat, params.origin.lon, ORIGIN_RADIUS_M).sort(
    (a, b) => a.stop - b.stop,
  );
  if (near.length === 0) return null;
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

  // 4. Sections: hiking range and margin, everywhere (searchHikes applies the area).
  t = now();
  const range = params.hikeMinutes;
  const scan = scanSections(prep, fwd, bwd, range.min, range.max, params.speedFactor);
  timings.sections += now() - t;
  return { homeBy, near, originWalk, mode, raptorOptions, outs, backs, fwd, bwd, scan };
}

/**
 * `scan` with the sections starting outside `area` left out (fromIdx −1, feasible recounted);
 * `scan` itself without an area. Never changes `scan`.
 */
function scanInArea(prep: PreparedTrails, scan: SectionScan, area?: Area): SectionScan {
  if (!area) return scan;
  const fromIdx = scan.fromIdx.slice();
  let feasible = 0;
  for (let i = 0; i < fromIdx.length; i++) {
    if (fromIdx[i]! < 0) continue;
    if (inArea(area, prep.secStartLat[i]!, prep.secStartLon[i]!)) feasible++;
    else fromIdx[i] = -1;
  }
  return { ...scan, fromIdx, feasible };
}

/**
 * Steps 1–6 (see the header). With `options.reuse` (the default), a search whose inputs differ
 * from the last one on the same day and trails only in `area`, `limit` or `focus` reuses its
 * RAPTOR runs, journey choice and section scan (and the relaxations' scans), so only the area
 * filter, grouping and the shown results are redone: what panning the results map needs.
 */
export function searchHikes(
  ctx: SearchContext,
  params: SearchParams,
  options: SearchOptions = {},
): SearchResult {
  const t0 = now();
  const { index: ix, trails: prep } = ctx;
  const { trails } = prep;
  const timings: SearchTimings = {
    reused: false,
    raptor: 0,
    choose: 0,
    sections: 0,
    results: 0,
    total: 0,
  };
  const reuse = options.reuse ?? true;
  const key = coreKey(params, options);
  const kept = reuse ? lastCore.get(ix) : undefined;
  let core: SearchCore | null;
  if (kept?.trails === prep && kept.key === key) {
    core = kept.core;
    timings.reused = true;
  } else {
    core = searchCore(ctx, params, options, timings);
    if (reuse && core) lastCore.set(ix, { trails: prep, key, core });
  }
  if (!core) {
    timings.total = now() - t0;
    return {
      date: params.date,
      hits: [],
      originStops: 0,
      feasibleSections: 0,
      feasiblePieces: 0,
      feasibleTrails: 0,
      homeBy: params.homeBy ?? dayEnd(ix.tt),
      elapsedMs: timings.total,
      timings,
    };
  }
  const { homeBy, near, originWalk, mode, outs, backs, fwd, bwd } = core;
  const all = core.scan;
  const transfer = core.raptorOptions.transferMinutes;
  const limit = params.maxTransportMinutes;
  const range = params.hikeMinutes;

  // 5. The sections starting in the area, then the best per trail (OSM relation).
  let t = now();
  const scan = scanInArea(prep, all, params.area);
  const { secPiece, pieceTrail } = prep;
  const G = prep.trailCount;
  const trailBest = new Int32Array(G).fill(-1);
  const trailScore = new Float64Array(G);
  const pieceSeen = new Uint8Array(trails.pieces.length);
  const feasibleSections = scan.feasible;
  let feasiblePieces = 0;
  for (let i = 0; i < scan.fromIdx.length; i++) {
    if (scan.fromIdx[i]! < 0) continue;
    const score = scan.score[i]!;
    const p = secPiece[i]!;
    if (!pieceSeen[p]) {
      pieceSeen[p] = 1;
      feasiblePieces++;
    }
    const g = pieceTrail[p]!;
    // Ties keep the lower section index (sections are scanned in order).
    if (trailBest[g] === -1 || score > trailScore[g]!) {
      trailBest[g] = i;
      trailScore[g] = score;
    }
  }
  const ranked: number[] = [];
  for (let g = 0; g < G; g++) if (trailBest[g]! >= 0) ranked.push(g);
  const feasibleTrails = ranked.length;
  ranked.sort((a, b) => trailScore[b]! - trailScore[a]! || trailBest[a]! - trailBest[b]!);
  // The scan's score is of the fastest journeys; the hits are rescored from the journeys shown
  // (buildHit). So take a few more than `limit` by the scan's score, rescore them all, sort,
  // and cut to `limit`: a trail just below the cut can move in.
  const limitShown = params.limit ?? DEFAULT_RESULT_LIMIT;
  const shown = ranked.slice(0, limitShown + RESCORE_EXTRA_TRAILS);
  const others = otherOptions(prep, scan, shown, trailBest);
  timings.sections += now() - t;

  // 6. Journeys and names for the results shown (and their other options).
  t = now();
  const isFriday = weekdayOf(params.date) === 5;
  const hitFor = (i: number): SearchHit =>
    buildHit({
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
      fi: all.fromIdx[i]!,
      ti: all.toIdx[i]!,
      hikeMinutes: all.hike[i]!,
      speedFactor: params.speedFactor ?? 1,
      desired: (range.min + range.max) / 2,
      isFriday,
    });
  // Array.sort is stable: ties keep the scan's order.
  const byScore = (a: SearchHit, b: SearchHit) => b.score - a.score;
  const hits = shown
    .map((g, r) => ({ hit: hitFor(trailBest[g]!), r }))
    .sort((a, b) => byScore(a.hit, b.hit))
    .slice(0, limitShown)
    .map(({ hit, r }) => {
      hit.otherOptions = others[r]!.map(hitFor).sort(byScore);
      return hit;
    });
  timings.results = now() - t;
  const focus = params.focus;
  let focusSection = -1;
  if (focus) {
    // Of the feasible sections covering the stretch, anywhere (the area doesn't apply): the
    // same direction first, then the most overlap, then the best score.
    const heading = Math.sign(focus.endAlongM - focus.startAlongM);
    let bestRank = -1;
    for (let i = 0; i < all.fromIdx.length; i++) {
      if (all.fromIdx[i]! < 0) continue;
      const st = sectionStretch(prep, i);
      const share = stretchOverlap(focus, st);
      if (share < FOCUS_MIN_OVERLAP) continue;
      const rank = share + (Math.sign(st.endAlongM - st.startAlongM) === heading ? 1 : 0);
      if (rank > bestRank || (rank === bestRank && all.score[i]! > all.score[focusSection]!)) {
        bestRank = rank;
        focusSection = i;
      }
    }
  }

  const result: SearchResult = {
    date: params.date,
    hits,
    originStops: near.length,
    feasibleSections,
    feasiblePieces,
    feasibleTrails,
    homeBy,
    elapsedMs: 0,
    timings,
  };
  if (focusSection >= 0) result.focusHit = hitFor(focusSection);
  if (hits.length === 0) {
    core.relaxScans ??= relaxScans(ctx, params, core);
    result.relaxations = core.relaxScans.map(({ relaxation, scan: s }) => ({
      ...relaxation,
      trails: trailsIn(prep, scanInArea(prep, s, params.area)),
    }));
  }
  timings.total = now() - t0;
  result.elapsedMs = timings.total;
  return result;
}

/**
 * For each shown trail (rank r: shown[r]), up to MAX_OTHER_OPTIONS more of its feasible
 * sections, best score first, each on a stretch that overlaps no chosen section (the best one
 * included) by more than OTHER_OPTION_MAX_OVERLAP of the shorter of the two. So the reverse
 * direction and other stop choices for the same stretch don't count as other options.
 */
function otherOptions(
  prep: PreparedTrails,
  scan: SectionScan,
  shown: readonly number[],
  trailBest: Int32Array,
): number[][] {
  const { secPiece, pieceTrail, secLoM, secHiM, pieceIsLoop, pieceLengthM: lap } = prep;
  const rankOf = new Int32Array(prep.trailCount).fill(-1);
  shown.forEach((g, r) => {
    rankOf[g] = r;
  });
  const candidates: number[][] = shown.map(() => []);
  for (let i = 0; i < scan.fromIdx.length; i++) {
    if (scan.fromIdx[i]! < 0) continue;
    const g = pieceTrail[secPiece[i]!]!;
    const r = rankOf[g]!;
    if (r >= 0 && trailBest[g] !== i) candidates[r]!.push(i);
  }
  const overlaps = (a: number, b: number): boolean => {
    const p = secPiece[a]!;
    if (secPiece[b] !== p) return false;
    const shorter = Math.min(secHiM[a]! - secLoM[a]!, secHiM[b]! - secLoM[b]!);
    // A loop's sections can sit a lap apart on its repeated stretch: the same ground.
    const shifts = pieceIsLoop[p] ? [-lap[p]!, 0, lap[p]!] : [0];
    return shifts.some(
      (d) =>
        Math.min(secHiM[a]!, secHiM[b]! + d) - Math.max(secLoM[a]!, secLoM[b]! + d) >
        OTHER_OPTION_MAX_OVERLAP * shorter,
    );
  };
  return candidates.map((list, r) => {
    list.sort((a, b) => scan.score[b]! - scan.score[a]! || a - b);
    const chosen = [trailBest[shown[r]!]!];
    for (const i of list) {
      if (chosen.length > MAX_OTHER_OPTIONS) break;
      if (!chosen.some((c) => overlaps(c, i))) chosen.push(i);
    }
    return chosen.slice(1);
  });
}

/** How far relaxScans() relaxes each input, minutes. */
export const RELAX_TRANSPORT_MINUTES = 60;
export const RELAX_HIKE_MINUTES = 60;
export const RELAX_DEPARTURE_MINUTES = 120;
/** The later home-by relaxScans() tries first: midnight. */
export const RELAX_HOME_BY = 24 * 60;

/** How many trails (relations) have a feasible section in `scan`. */
function trailsIn(prep: PreparedTrails, scan: SectionScan): number {
  const seen = new Uint8Array(prep.trailCount);
  let n = 0;
  for (let i = 0; i < scan.fromIdx.length; i++) {
    if (scan.fromIdx[i]! < 0) continue;
    const g = prep.pieceTrail[prep.secPiece[i]!]!;
    if (!seen[g]) {
      seen[g] = 1;
      n++;
    }
  }
  return n;
}

/**
 * For the empty state's suggestions: the section scan with one input relaxed at a time (the
 * caller counts the trails, in the area if there is one). Reuses the search's RAPTOR runs where
 * it can: a longer transport limit only re-chooses the journeys, a wider hiking range only
 * re-scans; a later home-by (midnight, or the end of the day if home-by is already midnight or
 * later) adds one backward run, an earlier departure one forward run.
 */
function relaxScans(
  ctx: SearchContext,
  params: SearchParams,
  x: SearchCore,
): { relaxation: Relaxation; scan: SectionScan }[] {
  const { near, originWalk, mode, raptorOptions } = x;
  const { index: ix, trails: prep } = ctx;
  const stops = prep.accessStops;
  const transfer = raptorOptions.transferMinutes;
  const limit = params.maxTransportMinutes;
  const range = params.hikeMinutes;
  const chooseAll = (runs: RaptorResult[], lim: number, isForward: boolean): StopChoice => {
    let into: StopChoice | undefined;
    runs.forEach((r, k) => {
      const c = chooseJourneys(ix, r, stops, originWalk, lim, mode, transfer, into);
      if (into) mergeChoices(into, c, k, stops, isForward);
      else into = c;
    });
    if (!into) throw new Error('relax: no runs');
    return into;
  };
  const copy = (c: StopChoice): StopChoice => ({
    time: c.time.slice(),
    rides: c.rides.slice(),
    home: c.home.slice(),
    run: c.run.slice(),
  });
  const scan = (f: StopChoice, b: StopChoice, lo: number, hi: number): SectionScan =>
    scanSections(prep, f, b, lo, hi, params.speedFactor);
  const seeds = (time: (walk: number) => number): Seed[] =>
    near.map((n) => ({ stop: n.stop, time: time(n.minutes), walkMinutes: n.minutes }));
  const out: { relaxation: Relaxation; scan: SectionScan }[] = [];

  const maxTransportMinutes = limit + RELAX_TRANSPORT_MINUTES;
  const f1 = chooseAll(x.outs, maxTransportMinutes, true);
  const b1 = chooseAll(x.backs, maxTransportMinutes, false);
  out.push({
    relaxation: { kind: 'transport', maxTransportMinutes, trails: 0 },
    scan: scan(f1, b1, range.min, range.max),
  });

  const hikeMinutes = {
    min: Math.max(0, range.min - RELAX_HIKE_MINUTES),
    max: range.max + RELAX_HIKE_MINUTES,
  };
  out.push({
    relaxation: { kind: 'hikeRange', hikeMinutes, trails: 0 },
    scan: scan(x.fwd, x.bwd, hikeMinutes.min, hikeMinutes.max),
  });

  // Midnight (the form's latest home-by), or the end of the day when that's already passed.
  const dayLast = dayEnd(ix.tt);
  const end = x.homeBy < RELAX_HOME_BY ? Math.min(RELAX_HOME_BY, dayLast) : dayLast;
  if (x.homeBy < end) {
    const r = backward(
      ix,
      seeds((w) => end - w),
      raptorOptions,
    );
    const b = copy(x.bwd);
    const c = chooseJourneys(ix, r, stops, originWalk, limit, mode, transfer, b);
    mergeChoices(b, c, 0, stops, false);
    out.push({
      relaxation: { kind: 'homeBy', homeBy: end, trails: 0 },
      scan: scan(x.fwd, b, range.min, range.max),
    });
  }

  const earliestDeparture = Math.max(0, params.earliestDeparture - RELAX_DEPARTURE_MINUTES);
  if (earliestDeparture < params.earliestDeparture) {
    const r = forward(
      ix,
      seeds((w) => earliestDeparture + w),
      raptorOptions,
    );
    const f = copy(x.fwd);
    const c = chooseJourneys(ix, r, stops, originWalk, limit, mode, transfer, f);
    mergeChoices(f, c, 0, stops, true);
    out.push({
      relaxation: { kind: 'departure', earliestDeparture, trails: 0 },
      scan: scan(f, x.bwd, range.min, range.max),
    });
  }
  return out;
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
  /** SearchParams.speedFactor (1 when unset). */
  speedFactor: number;
  /** The middle of the hiking range (sectionScore's `desired`). */
  desired: number;
  isFriday: boolean;
};

/** Where a section is on its piece (see Stretch). */
export function sectionStretch(prep: PreparedTrails, section: number): Stretch {
  const s = prep.trails.sections[section]!;
  const p = prep.secPiece[section]!;
  const piece = prep.trails.pieces[p]!;
  const at = (ap: number) => piece.points.distM[prep.trails.accessPoints[ap]!.point]!;
  return {
    relationId: piece.relationId,
    pieceLat: piece.points.lat[0]!,
    pieceLon: piece.points.lon[0]!,
    pieceLengthM: prep.pieceLengthM[p]!,
    loopM: prep.pieceIsLoop[p] === 1 ? prep.pieceLengthM[p]! : 0,
    startAlongM: at(s.from),
    endAlongM: at(s.to),
  };
}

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
  const walkToTrailMinutes = prep.apWalkMin[x.fi]! * x.speedFactor;
  const walkFromTrailMinutes = prep.apWalkMin[x.ti]! * x.speedFactor;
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
  const trailMinutes = naismithMinutes(section.trailM, section.climbM) * x.speedFactor;
  const stretch = sectionStretch(prep, x.section);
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
        agencyHe: agency?.name ?? '',
        from: stopInfo(leg.fromStop),
        to: stopInfo(leg.toStop),
        departure: leg.departure,
        arrival: leg.arrival,
        stopCount: leg.toPos - leg.fromPos,
        pattern: leg.pattern,
        fromPos: leg.fromPos,
        toPos: leg.toPos,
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
  // Leaving the end stop as soon as the hike is done, between the same stops (any line).
  const afterLegs = legsViaSameStops(ix, backLegs, arriveEnd, transfer);
  let reachedAfter = arriveEnd;
  for (const l of afterLegs)
    reachedAfter = l.kind === 'walk' ? reachedAfter + l.minutes : l.arrival;
  const homeIfLeaveAfterHike = reachedAfter + x.originWalk[lastStop]!;
  const homeward = (legs: readonly Leg[], reached: number, home: number): SearchLeg[] => [
    {
      kind: 'walk',
      from: { kind: 'trail' },
      to: place(toStop),
      departure: arriveEnd - walkFromTrailMinutes,
      arrival: arriveEnd,
      minutes: walkFromTrailMinutes,
      meters: walkFromTrailM,
    },
    ...convert(legs),
    {
      kind: 'walk',
      from: place(lastStop),
      to: { kind: 'origin' },
      departure: reached,
      arrival: home,
      minutes: x.originWalk[lastStop]!,
      meters: originWalkM(lastStop),
    },
  ];
  const legsBack = homeward(backLegs, reachedLast, homeArrival);
  const legsAfterHike = homeward(afterLegs, reachedAfter, homeIfLeaveAfterHike);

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
    startAlongM: stretch.startAlongM,
    endAlongM: stretch.endAlongM,
    pieceLat: stretch.pieceLat,
    pieceLon: stretch.pieceLon,
    startLat: prep.secStartLat[x.section]!,
    startLon: prep.secStartLon[x.section]!,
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
    // From the journeys shown (the fewer-rides swap and tightening can change the travel time
    // the scan scored), so the ranking and the travel minutes on the card agree.
    score: sectionScore(
      prep.secNature[x.section]!,
      x.hikeMinutes,
      x.desired,
      arriveStart - leaveHome,
      backLegs.length > 0 ? homeArrival - lastRideHome : x.originWalk[lastStop]!,
    ),
    natureShare: prep.secNatureShare[x.section]!,
    ridesOut: outLegs.filter((l) => l.kind === 'ride').length,
    ridesBack: backLegs.filter((l) => l.kind === 'ride').length,
    linesOut: lines(legsOut),
    linesBack: lines(legsBack),
    legsOut,
    legsBack,
    legsAfterHike,
    otherOptions: [],
    lastBusWarning: margin < LAST_BUS_WARNING_MINUTES,
    isFriday: x.isFriday,
  };
  if (piece.nameEn !== undefined) hit.nameEn = piece.nameEn;
  return hit;
}
