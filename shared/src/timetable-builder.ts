// Turn plain trips into a Timetable: group them into FIFO patterns (TECH_DESIGN §5.1).
// Used by the timetable build (step 2) and by tests and sample data.
import type { Timetable } from './timetable.ts';

export type TripInput = {
  /** Index into the route table (meta.routes). */
  route: number;
  /** Stop numbers in visiting order (already sorted by stop_sequence). */
  stops: readonly number[];
  /**
   * Minutes after midnight of the service day, one per stop. Rounded to whole minutes, and made
   * non-decreasing along the trip (a time earlier than the one before is raised to it: the MOT
   * feed has a few trips that go back a minute).
   */
  times: readonly number[];
  /** NO_PICKUP | NO_DROPOFF per stop; all zero when omitted. */
  flags?: readonly number[];
};

export type TimetableInput = {
  /** Service day, YYYYMMDD. */
  date: number;
  /** Stop numbering id (numbering.ts). */
  numbering: string;
  /** Coordinates for every stop of the shared numbering. */
  stopLat: ArrayLike<number>;
  stopLon: ArrayLike<number>;
  routeCount: number;
  trips: readonly TripInput[];
};

/**
 * Build a timetable. Trips with the same stops and flags form a group; each group is sorted by
 * time and split into as few FIFO patterns as a greedy pass gives (a trip joins the first
 * pattern whose last trip it doesn't overtake at any stop). Trips with fewer than two stops are
 * dropped. The output is deterministic for a given input order.
 */
export function buildTimetable(input: TimetableInput): Timetable {
  const { trips } = input;
  const stopCount = input.stopLat.length;
  if (input.stopLon.length !== stopCount) throw new Error('stopLat and stopLon differ in length');

  const groups = new Map<string, number[]>();
  const clean: number[][] = [];
  trips.forEach((trip, i) => {
    let last = 0;
    clean.push(
      trip.times.map((x) => {
        if (!(x >= 0 && x <= 0xffff)) throw new Error(`trip ${String(i)}: bad time ${String(x)}`);
        last = Math.max(last, Math.round(x));
        return last;
      }),
    );
    const n = trip.stops.length;
    if (trip.times.length !== n || (trip.flags && trip.flags.length !== n))
      throw new Error(`trip ${String(i)}: stops, times and flags differ in length`);
    if (n < 2) return;
    for (const s of trip.stops)
      if (!(s >= 0 && s < stopCount)) throw new Error(`trip ${String(i)}: bad stop ${String(s)}`);
    if (!(trip.route >= 0 && trip.route < input.routeCount))
      throw new Error(`trip ${String(i)}: bad route ${String(trip.route)}`);
    const key = `${trip.stops.join('.')}|${trip.stops.map((_, j) => trip.flags?.[j] ?? 0).join('.')}`;
    const g = groups.get(key);
    if (g) g.push(i);
    else groups.set(key, [i]);
  });

  const timeAt = (t: number, i: number) => clean[t]?.[i] ?? 0;
  const patterns: number[][] = [];
  for (const g of groups.values()) {
    const n = trips[g[0] ?? 0]?.stops.length ?? 0;
    g.sort((a, b) => {
      for (let i = 0; i < n; i++) {
        const d = timeAt(a, i) - timeAt(b, i);
        if (d !== 0) return d;
      }
      return a - b;
    });
    const split: number[][] = [];
    for (const t of g) {
      const fits = split.find((p) => {
        const last = p[p.length - 1] ?? 0;
        for (let i = 0; i < n; i++) if (timeAt(last, i) > timeAt(t, i)) return false;
        return true;
      });
      if (fits) fits.push(t);
      else split.push([t]);
    }
    patterns.push(...split);
  }

  let nPatternStops = 0;
  let nTrips = 0;
  let nTimes = 0;
  for (const p of patterns) {
    const n = trips[p[0] ?? 0]?.stops.length ?? 0;
    nPatternStops += n;
    nTrips += p.length;
    nTimes += n * p.length;
  }
  const tt: Timetable = {
    date: input.date,
    numbering: input.numbering,
    stopCount,
    routeCount: input.routeCount,
    stopLat: Float32Array.from(input.stopLat),
    stopLon: Float32Array.from(input.stopLon),
    patternStopStart: new Uint32Array(patterns.length + 1),
    patternStops: new Uint32Array(nPatternStops),
    patternStopFlags: new Uint8Array(nPatternStops),
    patternTripStart: new Uint32Array(patterns.length + 1),
    tripTimeStart: new Uint32Array(nTrips),
    tripRoute: new Uint32Array(nTrips),
    times: new Uint16Array(nTimes),
  };
  let ps = 0;
  let tr = 0;
  let tm = 0;
  patterns.forEach((p, pi) => {
    const first = trips[p[0] ?? 0];
    if (!first) return;
    tt.patternStopStart[pi] = ps;
    tt.patternTripStart[pi] = tr;
    first.stops.forEach((s, i) => {
      tt.patternStops[ps] = s;
      tt.patternStopFlags[ps++] = first.flags?.[i] ?? 0;
    });
    for (const t of p) {
      const trip = trips[t];
      if (!trip) continue;
      tt.tripTimeStart[tr] = tm;
      tt.tripRoute[tr++] = trip.route;
      for (const time of clean[t] ?? []) tt.times[tm++] = time;
    }
  });
  tt.patternStopStart[patterns.length] = ps;
  tt.patternTripStart[patterns.length] = tr;
  return tt;
}
