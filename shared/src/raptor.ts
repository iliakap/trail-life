/* eslint-disable @typescript-eslint/no-non-null-assertion --
   Hot loops over typed arrays: every index is in range by construction of the timetable and
   index (see checkTimetable), and `!` costs nothing at run time. */
// RAPTOR (Delling, Pajor, Werneck 2012) over one service day (TECH_DESIGN §6.1, §6.2).
//
// forward():  earliest arrival at every stop, leaving the access stops at the given times.
// backward(): latest departure from every stop that still reaches the egress stops in time.
//
// Rules, identical in both directions (backward is the exact mirror of forward):
// - Round k = at most k rides. Round 0 holds the access (forward) / egress (backward) times.
// - Changing vehicles needs `transferMinutes` (default 2). It's not added before the first ride.
//   It is added after a walking transfer, on top of the walk.
// - At most one walking transfer after each ride (forward) / before each ride (backward).
//   So a forward journey can end with a walk from the last stop it rode to, and a backward one
//   can start with a walk to the first stop it rides from. Access/egress walks from the origin
//   are the caller's job (pass them in as access/egress times).
//   Walks start from each stop's best *ride* time of the round, even when that ride doesn't
//   improve the stop's own label (which may come from a walk): the round-k label of a stop is
//   the best over (a) at most k-1 rides, (b) k rides ending with a ride, and (c) k rides then
//   one walk from the best k-ride arrival at a neighbour.
// - Pickup/drop-off rules: no boarding at NO_PICKUP stops, no getting off at NO_DROPOFF stops.
// - Per-ride-count results: rounds[k][s] is the best time at s using at most k rides, and it
//   only differs from rounds[k-1][s] when k rides are strictly better than k-1 (Pareto on
//   time × rides). journey() can rebuild the journey for any of those ride counts.
// - Home times: homeRounds[k][s] is when the journey behind rounds[k][s] leaves home (forward)
//   or gets home (backward), using each seed's walkMinutes. So the transport time of a stop is
//   best[s] − home[s] (forward) or home[s] − best[s] (backward) without rebuilding journeys.
// - Ties: when two journeys with the same ride count reach a stop at the same time, the one
//   with the later home time (forward) / earlier home time (backward) is kept, i.e. the
//   shorter one, whatever order patterns and stops are scanned in. Boarding (forward) or
//   leaving (backward) the same trip at another stop counts as such a journey.
// - Trips past midnight on the same service day are fine (times > 1440). One day only.
import { NO_DROPOFF, NO_PICKUP } from './timetable.ts';
import type { TimetableIndex } from './timetable-index.ts';

export const DEFAULT_MAX_RIDES = 4;
export const DEFAULT_TRANSFER_MINUTES = 2;
/** Label of a stop forward RAPTOR didn't reach. */
export const UNREACHED_FORWARD = 0x7fffffff;
/** Label of a stop backward RAPTOR didn't reach. */
export const UNREACHED_BACKWARD = -0x7fffffff;

export type RaptorOptions = {
  /** Most rides (vehicles) in a journey. Default 4. */
  maxRides?: number;
  /** Minutes needed to change vehicles. Default 2. */
  transferMinutes?: number;
};

/** A stop and a time: journey ends. */
export type StopTime = { stop: number; time: number };

/**
 * An access (forward) or egress (backward) point: be at `stop` at `time`. `walkMinutes` is the
 * walk between home and the stop (default 0), used only for the home times: forward, the time
 * is normally departure + walkMinutes; backward, deadline − walkMinutes.
 */
export type Seed = { stop: number; time: number; walkMinutes?: number };

export type Direction = 'forward' | 'backward';

/** How a stop's label was set in a round. */
const VIA_NONE = 0; // carried over from the round before
const VIA_RIDE = 1;
const VIA_WALK = 2;
const VIA_SEED = 3; // round 0: access or egress

/** Home time placeholder while the label still comes straight from a seed. */
const HOME_AT_SEED = -0x80000000;

/** Per-round back-pointers for rebuilding journeys. */
type RoundTrace = {
  via: Uint8Array;
  /**
   * Best ride of the round at each stop: [pattern, trip, boardPos, alightPos] at s*4, valid when
   * rideTime[s] is reached. Set even when the ride didn't improve the stop's label.
   */
  ride: Int32Array;
  /** Time at the stop by that ride (arrival forward, departure backward); unreached if none. */
  rideTime: Int32Array;
  /** Home time of the journey behind that ride. */
  rideHome: Int32Array;
  /** For stops whose label came from a walk this round: the stop at the other end. */
  walkOther: Int32Array;
  walkMinutes: Uint16Array;
};

export type RaptorResult = {
  direction: Direction;
  /** Best time per stop over all rounds: earliest arrival (forward) / latest departure (backward). */
  best: Int32Array;
  /** rounds[k][s]: best time at s with at most k rides. rounds[0] = access/egress times. */
  rounds: Int32Array[];
  /**
   * Home time of the journey behind rounds[k][s] (the one journey() rebuilds): forward, when it
   * leaves home (first ride's departure − the seed's walkMinutes; for a seed stop itself,
   * its time − walkMinutes); backward, when it gets home (last ride's arrival + walkMinutes).
   * Equals `unreached` where rounds[k][s] does.
   */
  homeRounds: Int32Array[];
  /** Home time for `best`: homeRounds[last]. */
  home: Int32Array;
  /** UNREACHED_FORWARD or UNREACHED_BACKWARD. */
  unreached: number;
  /** Back-pointers, parallel to rounds. Internal to journey(). */
  readonly trace: readonly RoundTrace[];
};

export type RideLeg = {
  kind: 'ride';
  /** Index into meta.routes. */
  route: number;
  pattern: number;
  trip: number;
  fromStop: number;
  toStop: number;
  /** Positions of fromStop/toStop in the pattern. */
  fromPos: number;
  toPos: number;
  departure: number;
  arrival: number;
};

export type WalkLeg = {
  kind: 'walk';
  fromStop: number;
  toStop: number;
  departure: number;
  arrival: number;
  minutes: number;
};

export type Leg = RideLeg | WalkLeg;

/**
 * A rebuilt journey, legs in travel order. Waiting between legs is implicit (a ride's departure
 * can be later than the previous leg's arrival).
 *
 * Forward: `from` is the access stop and the access time, `to` is the stop asked for and its
 * arrival time. Backward: `from` is the stop asked for and its latest departure, `to` is the
 * egress stop and its egress time (the deadline there). `home` is homeRounds[rides][stop].
 */
export type Journey = {
  direction: Direction;
  rides: number;
  from: StopTime;
  to: StopTime;
  home: number;
  legs: Leg[];
};

function newTrace(S: number, withRides: boolean, unreached: number): RoundTrace {
  const n = withRides ? S : 0;
  return {
    via: new Uint8Array(S),
    ride: new Int32Array(n * 4),
    rideTime: new Int32Array(n).fill(unreached),
    rideHome: new Int32Array(n),
    walkOther: new Int32Array(n),
    walkMinutes: new Uint16Array(n),
  };
}

type Search = {
  forward: boolean;
  unreached: number;
  label0: Int32Array;
  home0: Int32Array;
  seedWalk: Int32Array;
  trace0: RoundTrace;
  marked: number[];
};

function seed(ix: TimetableIndex, points: readonly Seed[], forward: boolean): Search {
  const S = ix.tt.stopCount;
  const unreached = forward ? UNREACHED_FORWARD : UNREACHED_BACKWARD;
  const label0 = new Int32Array(S).fill(unreached);
  const home0 = new Int32Array(S).fill(unreached);
  const seedWalk = new Int32Array(S);
  const trace0 = newTrace(S, false, unreached);
  const marked: number[] = [];
  for (const { stop, time, walkMinutes = 0 } of points) {
    if (!(stop >= 0 && stop < S)) throw new RangeError(`stop ${String(stop)} out of range`);
    if (!Number.isInteger(time)) throw new RangeError(`time ${String(time)} is not whole minutes`);
    if (!Number.isInteger(walkMinutes) || walkMinutes < 0)
      throw new RangeError(`walkMinutes ${String(walkMinutes)} is not whole minutes`);
    const better = forward ? time < label0[stop]! : time > label0[stop]!;
    if (better) {
      if (trace0.via[stop] === VIA_NONE) marked.push(stop);
      label0[stop] = time;
      home0[stop] = HOME_AT_SEED;
      seedWalk[stop] = walkMinutes;
      trace0.via[stop] = VIA_SEED;
    }
  }
  return { forward, unreached, label0, home0, seedWalk, trace0, marked };
}

/** Replace HOME_AT_SEED by the seed's own home time in every round. */
function finish(
  direction: Direction,
  s: Search,
  best: Int32Array,
  rounds: Int32Array[],
  homeRounds: Int32Array[],
  trace: RoundTrace[],
): RaptorResult {
  const sign = s.forward ? -1 : 1;
  for (const home of homeRounds)
    for (let i = 0; i < home.length; i++)
      if (home[i] === HOME_AT_SEED) home[i] = s.label0[i]! + sign * s.seedWalk[i]!;
  return {
    direction,
    best,
    rounds,
    homeRounds,
    home: homeRounds[homeRounds.length - 1]!,
    unreached: s.unreached,
    trace,
  };
}

/** Earliest arrival at every stop, leaving each access stop at (or after) its time. */
export function forward(
  ix: TimetableIndex,
  access: readonly Seed[],
  options: RaptorOptions = {},
): RaptorResult {
  const { tt } = ix;
  const {
    patternStopStart,
    patternStops,
    patternStopFlags,
    patternTripStart,
    tripTimeStart,
    times,
  } = tt;
  const S = tt.stopCount;
  const P = patternStopStart.length - 1;
  const maxRides = options.maxRides ?? DEFAULT_MAX_RIDES;
  const transfer = options.transferMinutes ?? DEFAULT_TRANSFER_MINUTES;
  const UNREACHED = UNREACHED_FORWARD;

  const sr = seed(ix, access, true);
  const best = sr.label0.slice();
  const rounds = [sr.label0];
  const homeRounds = [sr.home0];
  const trace = [sr.trace0];
  let marked = sr.marked;
  const isMarked = new Uint8Array(S);
  const queuePos = new Int32Array(P).fill(-1);
  const queue: number[] = [];

  for (let k = 1; k <= maxRides && marked.length > 0; k++) {
    const prev = rounds[k - 1]!;
    const prevHome = homeRounds[k - 1]!;
    const label = prev.slice();
    const home = prevHome.slice();
    const tr = newTrace(S, true, UNREACHED);
    const slack = k === 1 ? 0 : transfer;

    // Patterns through the stops improved last round, from the earliest such position.
    queue.length = 0;
    for (const s of marked) {
      isMarked[s] = 0;
      for (let i = ix.stopPatStart[s]!; i < ix.stopPatStart[s + 1]!; i++) {
        const p = ix.stopPatPattern[i]!;
        const pos = ix.stopPatPos[i]!;
        const q = queuePos[p]!;
        if (q === -1) {
          queue.push(p);
          queuePos[p] = pos;
        } else if (pos < q) queuePos[p] = pos;
      }
    }

    const improved: number[] = [];
    const rode: number[] = []; // stops with a ride time this round: where walks start
    for (const p of queue) {
      const base = patternStopStart[p]!;
      const n = patternStopStart[p + 1]! - base;
      const t0 = patternTripStart[p]!;
      const t1 = patternTripStart[p + 1]!;
      let trip = -1;
      let tripBase = 0;
      let boardPos = -1;
      let tripHome = 0;
      for (let pos = queuePos[p]!; pos < n; pos++) {
        const s = patternStops[base + pos]!;
        const flags = patternStopFlags[base + pos]!;
        if (trip >= 0 && (flags & NO_DROPOFF) === 0) {
          const t = times[tripBase + pos]!;
          // Ties (same time) go to the later home: the shorter journey, whatever the scan order.
          if (t < tr.rideTime[s]! || (t === tr.rideTime[s] && tripHome > tr.rideHome[s]!)) {
            if (tr.rideTime[s] === UNREACHED) rode.push(s);
            tr.rideTime[s] = t;
            tr.rideHome[s] = tripHome;
            tr.ride[s * 4] = p;
            tr.ride[s * 4 + 1] = trip;
            tr.ride[s * 4 + 2] = boardPos;
            tr.ride[s * 4 + 3] = pos;
            // A tie only replaces a label set this round (k rides), never one with fewer.
            if (t < best[s]! || (t === best[s] && tr.via[s] !== VIA_NONE && tripHome > home[s]!)) {
              label[s] = best[s] = t;
              home[s] = tripHome;
              tr.via[s] = VIA_RIDE;
              if (isMarked[s] === 0) {
                isMarked[s] = 1;
                improved.push(s);
              }
            }
          }
        }
        const ready = prev[s]!;
        if (ready !== UNREACHED && (flags & NO_PICKUP) === 0) {
          const need = ready + slack;
          if (trip === -1 || need <= times[tripBase + pos]!) {
            // Earliest trip at or after `need`. Trips are FIFO, so binary search; only trips
            // before the current one can be better.
            let lo = t0;
            const end = trip === -1 ? t1 : trip;
            let hi = end;
            while (lo < hi) {
              const mid = (lo + hi) >>> 1;
              if (times[tripTimeStart[mid]! + pos]! >= need) hi = mid;
              else lo = mid + 1;
            }
            if (lo < end) {
              trip = lo;
              tripBase = tripTimeStart[lo]!;
              boardPos = pos;
              const h = prevHome[s]!;
              tripHome = h === HOME_AT_SEED ? times[tripBase + pos]! - sr.seedWalk[s]! : h;
            } else if (trip >= 0) {
              // The same trip can be boarded here too: keep whichever boarding leaves home later.
              const h0 = prevHome[s]!;
              const h = h0 === HOME_AT_SEED ? times[tripBase + pos]! - sr.seedWalk[s]! : h0;
              if (h > tripHome) {
                boardPos = pos;
                tripHome = h;
              }
            }
          }
        }
      }
      queuePos[p] = -1;
    }

    // One walking transfer after the ride, from each stop's best ride arrival.
    for (const s of rode) {
      const arrived = tr.rideTime[s]!;
      for (let i = ix.footStart[s]!; i < ix.footStart[s + 1]!; i++) {
        const q = ix.footTo[i]!;
        const t = arrived + ix.footMinutes[i]!;
        if (
          t < best[q]! ||
          (t === best[q] && tr.via[q] !== VIA_NONE && tr.rideHome[s]! > home[q]!)
        ) {
          label[q] = best[q] = t;
          home[q] = tr.rideHome[s]!;
          tr.via[q] = VIA_WALK;
          tr.walkOther[q] = s;
          tr.walkMinutes[q] = ix.footMinutes[i]!;
          if (isMarked[q] === 0) {
            isMarked[q] = 1;
            improved.push(q);
          }
        }
      }
    }
    marked = improved;
    rounds.push(label);
    homeRounds.push(home);
    trace.push(tr);
  }
  for (const s of marked) isMarked[s] = 0;
  return finish('forward', sr, best, rounds, homeRounds, trace);
}

/** Latest departure from every stop that still reaches an egress stop by its time. */
export function backward(
  ix: TimetableIndex,
  egress: readonly Seed[],
  options: RaptorOptions = {},
): RaptorResult {
  const { tt } = ix;
  const {
    patternStopStart,
    patternStops,
    patternStopFlags,
    patternTripStart,
    tripTimeStart,
    times,
  } = tt;
  const S = tt.stopCount;
  const P = patternStopStart.length - 1;
  const maxRides = options.maxRides ?? DEFAULT_MAX_RIDES;
  const transfer = options.transferMinutes ?? DEFAULT_TRANSFER_MINUTES;
  const UNREACHED = UNREACHED_BACKWARD;

  const sr = seed(ix, egress, false);
  const best = sr.label0.slice();
  const rounds = [sr.label0];
  const homeRounds = [sr.home0];
  const trace = [sr.trace0];
  let marked = sr.marked;
  const isMarked = new Uint8Array(S);
  const queuePos = new Int32Array(P).fill(-1);
  const queue: number[] = [];

  for (let k = 1; k <= maxRides && marked.length > 0; k++) {
    const prev = rounds[k - 1]!;
    const prevHome = homeRounds[k - 1]!;
    const label = prev.slice();
    const home = prevHome.slice();
    const tr = newTrace(S, true, UNREACHED);
    const slack = k === 1 ? 0 : transfer;

    // Patterns through the stops improved last round, from the latest such position.
    queue.length = 0;
    for (const s of marked) {
      isMarked[s] = 0;
      for (let i = ix.stopPatStart[s]!; i < ix.stopPatStart[s + 1]!; i++) {
        const p = ix.stopPatPattern[i]!;
        const pos = ix.stopPatPos[i]!;
        const q = queuePos[p]!;
        if (q === -1) {
          queue.push(p);
          queuePos[p] = pos;
        } else if (pos > q) queuePos[p] = pos;
      }
    }

    const improved: number[] = [];
    const rode: number[] = [];
    for (const p of queue) {
      const base = patternStopStart[p]!;
      const t0 = patternTripStart[p]!;
      const t1 = patternTripStart[p + 1]!;
      let trip = -1;
      let tripBase = 0;
      let alightPos = -1;
      let tripHome = 0;
      for (let pos = queuePos[p]!; pos >= 0; pos--) {
        const s = patternStops[base + pos]!;
        const flags = patternStopFlags[base + pos]!;
        if (trip >= 0 && (flags & NO_PICKUP) === 0) {
          const t = times[tripBase + pos]!;
          // Ties (same time) go to the earlier home: the shorter journey.
          if (t > tr.rideTime[s]! || (t === tr.rideTime[s] && tripHome < tr.rideHome[s]!)) {
            if (tr.rideTime[s] === UNREACHED) rode.push(s);
            tr.rideTime[s] = t;
            tr.rideHome[s] = tripHome;
            tr.ride[s * 4] = p;
            tr.ride[s * 4 + 1] = trip;
            tr.ride[s * 4 + 2] = pos;
            tr.ride[s * 4 + 3] = alightPos;
            if (t > best[s]! || (t === best[s] && tr.via[s] !== VIA_NONE && tripHome < home[s]!)) {
              label[s] = best[s] = t;
              home[s] = tripHome;
              tr.via[s] = VIA_RIDE;
              if (isMarked[s] === 0) {
                isMarked[s] = 1;
                improved.push(s);
              }
            }
          }
        }
        const ready = prev[s]!;
        if (ready !== UNREACHED && (flags & NO_DROPOFF) === 0) {
          const need = ready - slack;
          if (trip === -1 || times[tripBase + pos]! <= need) {
            // Latest trip at or before `need`; only trips after the current one can be better.
            const start = trip === -1 ? t0 : trip + 1;
            let lo = start;
            let hi = t1;
            while (lo < hi) {
              const mid = (lo + hi) >>> 1;
              if (times[tripTimeStart[mid]! + pos]! <= need) lo = mid + 1;
              else hi = mid;
            }
            if (lo - 1 >= start) {
              trip = lo - 1;
              tripBase = tripTimeStart[trip]!;
              alightPos = pos;
              const h = prevHome[s]!;
              tripHome = h === HOME_AT_SEED ? times[tripBase + pos]! + sr.seedWalk[s]! : h;
            } else if (trip >= 0) {
              // The same trip can be left here too: keep whichever gets home earlier.
              const h0 = prevHome[s]!;
              const h = h0 === HOME_AT_SEED ? times[tripBase + pos]! + sr.seedWalk[s]! : h0;
              if (h < tripHome) {
                alightPos = pos;
                tripHome = h;
              }
            }
          }
        }
      }
      queuePos[p] = -1;
    }

    // One walking transfer before the ride, to each stop's best ride departure.
    for (const s of rode) {
      const departs = tr.rideTime[s]!;
      for (let i = ix.footStart[s]!; i < ix.footStart[s + 1]!; i++) {
        const q = ix.footTo[i]!;
        const t = departs - ix.footMinutes[i]!;
        if (
          t > best[q]! ||
          (t === best[q] && tr.via[q] !== VIA_NONE && tr.rideHome[s]! < home[q]!)
        ) {
          label[q] = best[q] = t;
          home[q] = tr.rideHome[s]!;
          tr.via[q] = VIA_WALK;
          tr.walkOther[q] = s;
          tr.walkMinutes[q] = ix.footMinutes[i]!;
          if (isMarked[q] === 0) {
            isMarked[q] = 1;
            improved.push(q);
          }
        }
      }
    }
    marked = improved;
    rounds.push(label);
    homeRounds.push(home);
    trace.push(tr);
  }
  for (const s of marked) isMarked[s] = 0;
  return finish('backward', sr, best, rounds, homeRounds, trace);
}

export function isReached(r: RaptorResult, stop: number): boolean {
  return r.best[stop] !== r.unreached;
}

/**
 * The Pareto set at a stop: one entry per ride count that strictly improves on fewer rides,
 * fewest rides first (so times get better down the list).
 */
export function paretoAt(r: RaptorResult, stop: number): { rides: number; time: number }[] {
  const out: { rides: number; time: number }[] = [];
  let last = r.unreached;
  r.rounds.forEach((label, k) => {
    const t = label[stop]!;
    if (t !== last) {
      out.push({ rides: k, time: t });
      last = t;
    }
  });
  return out;
}

/**
 * Rebuild the journey behind rounds[rides][stop]. `rides` defaults to the fewest rides that
 * reach the stop's best time. Returns null when the stop isn't reached within that many rides.
 */
export function journey(
  ix: TimetableIndex,
  r: RaptorResult,
  stop: number,
  rides?: number,
): Journey | null {
  const { tt } = ix;
  const fwd = r.direction === 'forward';
  let k = rides ?? r.rounds.findIndex((l) => l[stop] === r.best[stop]);
  k = Math.min(k, r.rounds.length - 1);
  if (k < 0 || r.rounds[k]![stop] === r.unreached) return null;
  const end: StopTime = { stop, time: r.rounds[k]![stop]! };
  const home = r.homeRounds[k]![stop]!;
  const legs: Leg[] = [];
  let s = stop;
  let usedRides = 0;
  for (;;) {
    const tr = r.trace[k]!;
    const via = tr.via[s];
    if (via === VIA_SEED) break;
    if (via === VIA_NONE) {
      if (k === 0) throw new Error('journey: broken trace');
      k--;
      continue;
    }
    if (via === VIA_WALK) {
      const other = tr.walkOther[s]!;
      const minutes = tr.walkMinutes[s]!;
      const t = tr.rideTime[other]!;
      legs.push(
        fwd
          ? {
              kind: 'walk',
              fromStop: other,
              toStop: s,
              departure: t,
              arrival: t + minutes,
              minutes,
            }
          : {
              kind: 'walk',
              fromStop: s,
              toStop: other,
              departure: t - minutes,
              arrival: t,
              minutes,
            },
      );
      s = other;
    }
    const p = tr.ride[s * 4]!;
    const trip = tr.ride[s * 4 + 1]!;
    const fromPos = tr.ride[s * 4 + 2]!;
    const toPos = tr.ride[s * 4 + 3]!;
    const base = tt.patternStopStart[p]!;
    const tb = tt.tripTimeStart[trip]!;
    const fromStop = tt.patternStops[base + fromPos]!;
    const toStop = tt.patternStops[base + toPos]!;
    legs.push({
      kind: 'ride',
      route: tt.tripRoute[trip]!,
      pattern: p,
      trip,
      fromStop,
      toStop,
      fromPos,
      toPos,
      departure: tt.times[tb + fromPos]!,
      arrival: tt.times[tb + toPos]!,
    });
    usedRides++;
    s = fwd ? fromStop : toStop;
    k--;
  }
  const seedEnd: StopTime = { stop: s, time: r.rounds[0]![s]! };
  if (fwd) legs.reverse();
  return {
    direction: r.direction,
    rides: usedRides,
    from: fwd ? seedEnd : end,
    to: fwd ? end : seedEnd,
    home,
    legs,
  };
}
