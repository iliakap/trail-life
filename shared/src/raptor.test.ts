import { describe, expect, it } from 'vitest';
import {
  backward,
  forward,
  isReached,
  journey,
  paretoAt,
  UNREACHED_BACKWARD,
  UNREACHED_FORWARD,
  type Journey,
  type RaptorResult,
} from './raptor.ts';
import { tinyNetwork, type TinyNetwork, type TinyStopTime } from './testing.ts';
import { formatTime } from './time.ts';
import { NO_DROPOFF, NO_PICKUP } from './timetable.ts';
import { buildTimetable } from './timetable-builder.ts';
import { buildIndex } from './timetable-index.ts';

const TRANSFER = 2;

/** Every journey must hang together: legs connect, time only goes forward, changes take TRANSFER. */
function expectConsistent(j: Journey, transfer = TRANSFER) {
  let at = j.from.stop;
  let time = j.from.time;
  let rides = 0;
  let lastRideArrival = 0;
  let walkedSince = 0;
  let walksInARow = 0;
  for (const leg of j.legs) {
    expect(leg.fromStop).toBe(at);
    expect(leg.departure).toBeGreaterThanOrEqual(time);
    expect(leg.arrival).toBeGreaterThanOrEqual(leg.departure);
    if (leg.kind === 'ride') {
      // A change needs the walk plus the transfer time after the previous ride's arrival.
      if (rides > 0)
        expect(leg.departure).toBeGreaterThanOrEqual(lastRideArrival + walkedSince + transfer);
      rides++;
      lastRideArrival = leg.arrival;
      walkedSince = 0;
      walksInARow = 0;
    } else {
      expect(leg.arrival - leg.departure).toBe(leg.minutes);
      walkedSince += leg.minutes;
      expect(++walksInARow).toBe(1);
    }
    time = leg.arrival;
    at = leg.toStop;
  }
  expect(at).toBe(j.to.stop);
  expect(time).toBeLessThanOrEqual(j.to.time);
  expect(rides).toBe(j.rides);
}

function rideSummary(net: TinyNetwork, j: Journey | null) {
  return j?.legs.map((l) =>
    l.kind === 'ride'
      ? `${net.routeName(l.route)} ${net.stopName(l.fromStop)}@${String(l.departure)}->${net.stopName(l.toStop)}@${String(l.arrival)}`
      : `walk ${net.stopName(l.fromStop)}->${net.stopName(l.toStop)} ${String(l.minutes)}`,
  );
}

const at = (net: TinyNetwork, r: RaptorResult, name: string) => r.best[net.stop(name)];

describe('forward RAPTOR', () => {
  it('finds a direct ride', () => {
    const net = tinyNetwork({
      stops: ['A', 'B', 'C'],
      trips: [
        {
          route: '1',
          stopTimes: [
            ['A', '08:00'],
            ['B', '08:10'],
            ['C', '08:20'],
          ],
        },
        {
          route: '1',
          stopTimes: [
            ['A', '08:30'],
            ['B', '08:40'],
            ['C', '08:50'],
          ],
        },
      ],
    });
    const r = forward(net.index, [{ stop: net.stop('A'), time: net.time('08:05') }]);
    expect(at(net, r, 'C')).toBe(net.time('08:50'));
    expect(at(net, r, 'A')).toBe(net.time('08:05'));
    const j = journey(net.index, r, net.stop('C'));
    expect(j).not.toBeNull();
    if (!j) return;
    expectConsistent(j);
    expect(j.rides).toBe(1);
    expect(j.from).toEqual({ stop: net.stop('A'), time: net.time('08:05') });
    expect(j.to).toEqual({ stop: net.stop('C'), time: net.time('08:50') });
    expect(rideSummary(net, j)).toEqual(['1 A@510->C@530']);
  });

  it('respects the transfer time when changing, but not before the first ride', () => {
    const net = tinyNetwork({
      stops: ['A', 'B', 'D'],
      trips: [
        {
          route: '1',
          stopTimes: [
            ['A', '08:00'],
            ['B', '08:10'],
          ],
        },
        {
          route: '2',
          stopTimes: [
            ['B', '08:11'],
            ['D', '08:31'],
          ],
        },
        {
          route: '2',
          stopTimes: [
            ['B', '08:12'],
            ['D', '08:32'],
          ],
        },
        {
          route: '2',
          stopTimes: [
            ['B', '08:20'],
            ['D', '08:40'],
          ],
        },
      ],
    });
    const r = forward(net.index, [{ stop: net.stop('A'), time: net.time('08:00') }]);
    expect(at(net, r, 'D')).toBe(net.time('08:32')); // 08:11 is only 1 min after arriving
    const j = journey(net.index, r, net.stop('D'));
    if (!j) throw new Error('no journey');
    expectConsistent(j);
    expect(rideSummary(net, j)).toEqual(['1 A@480->B@490', '2 B@492->D@512']);

    const slow = forward(net.index, [{ stop: net.stop('A'), time: net.time('08:00') }], {
      transferMinutes: 5,
    });
    expect(at(net, slow, 'D')).toBe(net.time('08:40'));

    // Starting at B at 08:11: the first ride needs no transfer time.
    const direct = forward(net.index, [{ stop: net.stop('B'), time: net.time('08:11') }]);
    expect(at(net, direct, 'D')).toBe(net.time('08:31'));
  });

  it('takes one walking transfer after a ride, never two in a row', () => {
    // B, B2, B3 in a row ~260 m apart: B-B2 and B2-B3 are walkable, B-B3 (~520 m) isn't.
    const lat = 31.6;
    const net = tinyNetwork({
      stops: {
        A: [31.5, 34.8],
        B: [lat, 34.8],
        B2: [lat + 0.00235, 34.8],
        B3: [lat + 0.0047, 34.8],
        E: [31.7, 34.8],
        F: [31.8, 34.8],
      },
      trips: [
        {
          route: '1',
          stopTimes: [
            ['A', '08:00'],
            ['B', '08:10'],
          ],
        },
        {
          route: '2',
          stopTimes: [
            ['B2', '08:15'],
            ['E', '08:30'],
          ],
        },
        {
          route: '2',
          stopTimes: [
            ['B2', '08:16'],
            ['E', '08:31'],
          ],
        },
        {
          route: '3',
          stopTimes: [
            ['B3', '08:30'],
            ['F', '08:50'],
          ],
        },
      ],
    });
    const ix = net.index;
    const walk = (from: string, to: string) => {
      const s = net.stop(from);
      for (let i = ix.footStart[s] ?? 0; i < (ix.footStart[s + 1] ?? 0); i++)
        if (ix.footTo[i] === net.stop(to)) return ix.footMinutes[i];
      return undefined;
    };
    expect(walk('B', 'B2')).toBe(5); // ceil(260 m × 1.3 / 75)
    expect(walk('B2', 'B')).toBe(5);
    expect(walk('B', 'B3')).toBeUndefined();

    const r = forward(ix, [{ stop: net.stop('A'), time: net.time('08:00') }]);
    expect(at(net, r, 'B2')).toBe(net.time('08:15')); // walked
    // 08:10 + 5 min walk + 2 min transfer = 08:17: both route-2 trips are missed.
    expect(at(net, r, 'E')).toBe(UNREACHED_FORWARD);
    // B3 is two walks away from B: not reachable, so route 3 isn't either.
    expect(at(net, r, 'B3')).toBe(UNREACHED_FORWARD);
    expect(at(net, r, 'F')).toBe(UNREACHED_FORWARD);
    const j = journey(ix, r, net.stop('B2'));
    if (!j) throw new Error('no journey');
    expectConsistent(j);
    expect(rideSummary(net, j)).toEqual(['1 A@480->B@490', 'walk B->B2 5']);

    // With no transfer time, 08:10 + 5 = 08:15: the first route-2 trip is caught.
    const quick = forward(ix, [{ stop: net.stop('A'), time: net.time('08:00') }], {
      transferMinutes: 0,
    });
    expect(at(net, quick, 'E')).toBe(net.time('08:30'));
    const jq = journey(ix, quick, net.stop('E'));
    if (!jq) throw new Error('no journey');
    expectConsistent(jq, 0);
    expect(rideSummary(net, jq)).toEqual(['1 A@480->B@490', 'walk B->B2 5', '2 B2@495->E@510']);
  });

  it('never boards at a no-pickup stop or gets off at a no-dropoff stop', () => {
    const net = tinyNetwork({
      stops: ['A', 'B', 'C', 'D'],
      trips: [
        {
          route: '1',
          stopTimes: [
            ['A', '08:00'],
            ['B', '08:10', 'no-dropoff'],
            ['C', '08:20', 'no-pickup'],
            ['D', '08:30'],
          ],
        },
      ],
    });
    const fromA = forward(net.index, [{ stop: net.stop('A'), time: net.time('07:00') }]);
    expect(at(net, fromA, 'B')).toBe(UNREACHED_FORWARD);
    expect(at(net, fromA, 'C')).toBe(net.time('08:20'));
    expect(at(net, fromA, 'D')).toBe(net.time('08:30'));

    const fromB = forward(net.index, [{ stop: net.stop('B'), time: net.time('07:00') }]);
    expect(at(net, fromB, 'D')).toBe(net.time('08:30')); // boarding at B is fine

    const fromC = forward(net.index, [{ stop: net.stop('C'), time: net.time('07:00') }]);
    expect(at(net, fromC, 'D')).toBe(UNREACHED_FORWARD);

    // Backward: home is D by 09:00. You can't board at C, and you can leave from B.
    const toD = backward(net.index, [{ stop: net.stop('D'), time: net.time('09:00') }]);
    expect(toD.best[net.stop('C')]).toBe(UNREACHED_BACKWARD);
    expect(toD.best[net.stop('B')]).toBe(net.time('08:10'));
    expect(toD.best[net.stop('A')]).toBe(net.time('08:00'));
    // Home is B: you can't get off there.
    const toB = backward(net.index, [{ stop: net.stop('B'), time: net.time('09:00') }]);
    expect(toB.best[net.stop('A')]).toBe(UNREACHED_BACKWARD);
  });

  it('handles trips past midnight (times over 1440)', () => {
    const net = tinyNetwork({
      stops: ['A', 'B', 'C'],
      trips: [
        {
          route: 'N1',
          stopTimes: [
            ['A', '23:50'],
            ['B', '24:20'],
          ],
        },
        {
          route: 'N2',
          stopTimes: [
            ['B', '24:30'],
            ['C', '25:05'],
          ],
        },
      ],
    });
    const r = forward(net.index, [{ stop: net.stop('A'), time: net.time('23:30') }]);
    expect(at(net, r, 'B')).toBe(1460);
    expect(at(net, r, 'C')).toBe(1505);
    const j = journey(net.index, r, net.stop('C'));
    if (!j) throw new Error('no journey');
    expectConsistent(j);
    expect(j.rides).toBe(2);

    const back = backward(net.index, [{ stop: net.stop('C'), time: 1510 }]);
    expect(back.best[net.stop('A')]).toBe(net.time('23:50'));
  });

  it('picks the earliest catchable trip by binary search', () => {
    const trips = [];
    for (let m = 6 * 60; m < 22 * 60; m += 10) {
      const hhmm = (x: number) =>
        `${String(Math.floor(x / 60)).padStart(2, '0')}:${String(x % 60).padStart(2, '0')}`;
      trips.push({
        route: '5',
        stopTimes: [
          ['A', hhmm(m)],
          ['B', hhmm(m + 7)],
          ['C', hhmm(m + 15)],
        ] as const,
      });
    }
    const net = tinyNetwork({ stops: ['A', 'B', 'C'], trips });
    expect(net.tt.patternStopStart.length - 1).toBe(1);
    expect(net.tt.tripTimeStart.length).toBe(96);
    for (const [leave, board] of [
      ['05:00', '06:00'],
      ['06:00', '06:00'],
      ['06:01', '06:10'],
      ['09:03', '09:10'],
      ['09:10', '09:10'],
      ['21:50', '21:50'],
    ] as const) {
      const r = forward(net.index, [{ stop: net.stop('A'), time: net.time(leave) }]);
      const j = journey(net.index, r, net.stop('C'));
      expect(j?.legs[0]?.departure, leave).toBe(net.time(board));
      expect(at(net, r, 'C')).toBe(net.time(board) + 15);
    }
    const late = forward(net.index, [{ stop: net.stop('A'), time: net.time('21:51') }]);
    expect(at(net, late, 'C')).toBe(UNREACHED_FORWARD);

    // Two access points on one pattern: at B (later in the pattern) an earlier trip can be
    // caught than the one boarded at A, and it must be switched to.
    const two = forward(net.index, [
      { stop: net.stop('A'), time: net.time('09:03') }, // 09:10 trip, at C 09:25
      { stop: net.stop('B'), time: net.time('09:05') }, // 09:00 trip passes B at 09:07, at C 09:15
    ]);
    expect(at(net, two, 'C')).toBe(net.time('09:15'));
  });

  it('keeps one label per ride count (Pareto on arrival × rides)', () => {
    const net = tinyNetwork({
      stops: ['O', 'X', 'D'],
      trips: [
        {
          route: 'slow',
          stopTimes: [
            ['O', '08:00'],
            ['D', '10:00'],
          ],
        },
        {
          route: 'fast1',
          stopTimes: [
            ['O', '08:05'],
            ['X', '08:30'],
          ],
        },
        {
          route: 'fast2',
          stopTimes: [
            ['X', '08:40'],
            ['D', '09:30'],
          ],
        },
      ],
    });
    const r = forward(net.index, [{ stop: net.stop('O'), time: net.time('08:00') }]);
    expect(paretoAt(r, net.stop('D'))).toEqual([
      { rides: 1, time: net.time('10:00') },
      { rides: 2, time: net.time('09:30') },
    ]);
    expect(paretoAt(r, net.stop('O'))).toEqual([{ rides: 0, time: net.time('08:00') }]);
    const best = journey(net.index, r, net.stop('D'));
    const one = journey(net.index, r, net.stop('D'), 1);
    expect(best?.rides).toBe(2);
    expect(one?.rides).toBe(1);
    expect(one?.to.time).toBe(net.time('10:00'));
    expect(journey(net.index, r, net.stop('D'), 0)).toBeNull();

    const capped = forward(net.index, [{ stop: net.stop('O'), time: net.time('08:00') }], {
      maxRides: 1,
    });
    expect(at(net, capped, 'D')).toBe(net.time('10:00'));
  });
});

describe('backward RAPTOR', () => {
  it('mirrors forward on a symmetric line', () => {
    // A line A-B-C-D both ways, every 20 minutes, 10 minutes between stops.
    const stops = ['A', 'B', 'C', 'D'];
    const trips = [];
    const hhmm = (x: number) =>
      `${String(Math.floor(x / 60)).padStart(2, '0')}:${String(x % 60).padStart(2, '0')}`;
    for (let m = 7 * 60; m < 12 * 60; m += 20) {
      trips.push({ route: 'up', stopTimes: stops.map((s, i) => [s, hhmm(m + 10 * i)] as const) });
      trips.push({
        route: 'down',
        stopTimes: [...stops].reverse().map((s, i) => [s, hhmm(m + 5 + 10 * i)] as const),
      });
    }
    const net = tinyNetwork({ stops, trips });
    const fwd = forward(net.index, [{ stop: net.stop('A'), time: net.time('08:03') }]);
    // Earliest from A at 08:03 is the 08:20 trip, at D 08:50.
    expect(at(net, fwd, 'D')).toBe(net.time('08:50'));
    // Latest departure from A that's at D by 08:50 is that same trip.
    const bwd = backward(net.index, [{ stop: net.stop('D'), time: net.time('08:50') }]);
    expect(bwd.best[net.stop('A')]).toBe(net.time('08:20'));
    const j = journey(net.index, bwd, net.stop('A'));
    if (!j) throw new Error('no journey');
    expectConsistent(j);
    expect(j.from).toEqual({ stop: net.stop('A'), time: net.time('08:20') });
    expect(j.to).toEqual({ stop: net.stop('D'), time: net.time('08:50') });
    expect(rideSummary(net, j)).toEqual(['up A@500->D@530']);
    // The reverse direction mirrors it: from D at 08:03 -> 08:05 trip, at A 08:35.
    const back = forward(net.index, [{ stop: net.stop('D'), time: net.time('08:03') }]);
    expect(at(net, back, 'A')).toBe(net.time('08:35'));
    const backB = backward(net.index, [{ stop: net.stop('A'), time: net.time('08:35') }]);
    expect(backB.best[net.stop('D')]).toBe(net.time('08:05'));
  });

  it('handles a transfer with a walk before the ride', () => {
    const lat = 31.6;
    const net = tinyNetwork({
      stops: { A: [31.5, 34.8], B: [lat, 34.8], B2: [lat + 0.00235, 34.8], E: [31.7, 34.8] },
      trips: [
        {
          route: '1',
          stopTimes: [
            ['A', '08:00'],
            ['B', '08:10'],
          ],
        },
        {
          route: '2',
          stopTimes: [
            ['B2', '08:17'],
            ['E', '08:30'],
          ],
        },
      ],
    });
    const fwd = forward(net.index, [{ stop: net.stop('A'), time: net.time('08:00') }]);
    expect(at(net, fwd, 'E')).toBe(net.time('08:30')); // 08:10 + 5 walk + 2 = 08:17
    const bwd = backward(net.index, [{ stop: net.stop('E'), time: net.time('08:30') }]);
    expect(bwd.best[net.stop('A')]).toBe(net.time('08:00'));
    expect(bwd.best[net.stop('B')]).toBe(net.time('08:12')); // walk 5 to B2 for 08:17
    const j = journey(net.index, bwd, net.stop('A'));
    if (!j) throw new Error('no journey');
    expectConsistent(j);
    expect(rideSummary(net, j)).toEqual(['1 A@480->B@490', 'walk B->B2 5', '2 B2@497->E@510']);
    // One minute less of transfer slack breaks it in both directions.
    const tight = backward(net.index, [{ stop: net.stop('E'), time: net.time('08:30') }], {
      transferMinutes: 3,
    });
    expect(tight.best[net.stop('A')]).toBe(UNREACHED_BACKWARD);
  });

  it('agrees with forward on a random network without walking', () => {
    // Property: if forward from o at t reaches d at T, the latest departure from o that is at d
    // by T is some L >= t, and forward from o at L also reaches d by T.
    let seed = 12345;
    const rand = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
    const S = 25;
    const stopLat = Array.from({ length: S }, (_, i) => 31 + i * 0.05);
    const stopLon = Array.from({ length: S }, () => 35);
    const trips = [];
    for (let line = 0; line < 30; line++) {
      const len = 3 + Math.floor(rand() * 5);
      const stops: number[] = [];
      while (stops.length < len) {
        const s = Math.floor(rand() * S);
        if (!stops.includes(s)) stops.push(s);
      }
      const hops = stops.slice(1).map(() => 3 + Math.floor(rand() * 15));
      const headway = 10 + Math.floor(rand() * 40);
      for (let start = 360 + Math.floor(rand() * 60); start < 1200; start += headway) {
        const times = [start];
        for (const h of hops) times.push((times[times.length - 1] ?? 0) + h);
        trips.push({ route: line, stops, times });
      }
    }
    const tt = buildTimetable({
      date: 20261215,
      numbering: '0123456789abcdef',
      stopLat,
      stopLon,
      routeCount: 30,
      trips,
    });
    const ix = buildIndex(tt);
    expect(ix.footTo.length).toBe(0);
    let checked = 0;
    for (let o = 0; o < S; o += 3) {
      for (const t of [400, 600, 900]) {
        const f = forward(ix, [{ stop: o, time: t }]);
        for (let d = 0; d < S; d++) {
          const T = f.best[d] ?? UNREACHED_FORWARD;
          if (d === o || T === UNREACHED_FORWARD) continue;
          const b = backward(ix, [{ stop: d, time: T }]);
          const L = b.best[o] ?? UNREACHED_BACKWARD;
          expect(L).toBeGreaterThanOrEqual(t);
          const again = forward(ix, [{ stop: o, time: L }]);
          expect(again.best[d]).toBe(T);
          const j = journey(ix, b, o);
          if (!j) throw new Error('no journey');
          expectConsistent(j);
          expect(isReached(b, o)).toBe(true);
          checked++;
        }
      }
    }
    expect(checked).toBeGreaterThan(50);
  });
});

describe('journey', () => {
  it('returns null for an unreached stop', () => {
    const net = tinyNetwork({
      stops: ['A', 'B', 'Z'],
      trips: [
        {
          route: '1',
          stopTimes: [
            ['A', '08:00'],
            ['B', '08:10'],
          ],
        },
      ],
    });
    const r = forward(net.index, [{ stop: net.stop('A'), time: 0 }]);
    expect(journey(net.index, r, net.stop('Z'))).toBeNull();
    expect(isReached(r, net.stop('Z'))).toBe(false);
    // The access stop itself: a journey with no legs.
    expect(journey(net.index, r, net.stop('A'))).toEqual({
      direction: 'forward',
      rides: 0,
      from: { stop: net.stop('A'), time: 0 },
      to: { stop: net.stop('A'), time: 0 },
      home: 0,
      legs: [],
    });
  });
});

// Reference RAPTOR without any pruning or queueing: round k = best over at most k-1 rides,
// k rides ending with a ride, and k rides then one walk from the best k-ride time at a
// neighbour. Slow and obviously correct; the real thing must give identical labels.
type Net = TinyNetwork;
const INF = Number.POSITIVE_INFINITY;

function referenceForward(
  net: Net,
  seeds: { stop: number; time: number }[],
  K: number,
  slack: number,
) {
  const { tt, index: ix } = net;
  const S = tt.stopCount;
  const P = tt.patternStopStart.length - 1;
  let tau: number[] = new Array<number>(S).fill(INF);
  for (const a of seeds) tau[a.stop] = Math.min(tau[a.stop] ?? INF, a.time);
  const rounds = [tau.slice()];
  for (let k = 1; k <= K; k++) {
    const ride: number[] = new Array<number>(S).fill(INF);
    const sl = k === 1 ? 0 : slack;
    for (let p = 0; p < P; p++) {
      const b0 = tt.patternStopStart[p] ?? 0;
      const n = (tt.patternStopStart[p + 1] ?? 0) - b0;
      for (let t = tt.patternTripStart[p] ?? 0; t < (tt.patternTripStart[p + 1] ?? 0); t++) {
        const tb = tt.tripTimeStart[t] ?? 0;
        let boarded = false;
        for (let i = 0; i < n; i++) {
          const s = tt.patternStops[b0 + i] ?? 0;
          const f = tt.patternStopFlags[b0 + i] ?? 0;
          const time = tt.times[tb + i] ?? 0;
          if (boarded && (f & NO_DROPOFF) === 0) ride[s] = Math.min(ride[s] ?? INF, time);
          if ((f & NO_PICKUP) === 0 && (tau[s] ?? INF) + sl <= time) boarded = true;
        }
      }
    }
    const next = tau.map((x, s) => Math.min(x, ride[s] ?? INF));
    for (let s = 0; s < S; s++) {
      const r = ride[s] ?? INF;
      if (r === INF) continue;
      for (let i = ix.footStart[s] ?? 0; i < (ix.footStart[s + 1] ?? 0); i++) {
        const q = ix.footTo[i] ?? 0;
        next[q] = Math.min(next[q] ?? INF, r + (ix.footMinutes[i] ?? 0));
      }
    }
    tau = next;
    rounds.push(tau.slice());
  }
  return rounds;
}

function referenceBackward(
  net: Net,
  seeds: { stop: number; time: number }[],
  K: number,
  slack: number,
) {
  const { tt, index: ix } = net;
  const S = tt.stopCount;
  const P = tt.patternStopStart.length - 1;
  let tau: number[] = new Array<number>(S).fill(-INF);
  for (const a of seeds) tau[a.stop] = Math.max(tau[a.stop] ?? -INF, a.time);
  const rounds = [tau.slice()];
  for (let k = 1; k <= K; k++) {
    const ride: number[] = new Array<number>(S).fill(-INF);
    const sl = k === 1 ? 0 : slack;
    for (let p = 0; p < P; p++) {
      const b0 = tt.patternStopStart[p] ?? 0;
      const n = (tt.patternStopStart[p + 1] ?? 0) - b0;
      for (let t = tt.patternTripStart[p] ?? 0; t < (tt.patternTripStart[p + 1] ?? 0); t++) {
        const tb = tt.tripTimeStart[t] ?? 0;
        let canAlight = false;
        for (let i = n - 1; i >= 0; i--) {
          const s = tt.patternStops[b0 + i] ?? 0;
          const f = tt.patternStopFlags[b0 + i] ?? 0;
          const time = tt.times[tb + i] ?? 0;
          if (canAlight && (f & NO_PICKUP) === 0) ride[s] = Math.max(ride[s] ?? -INF, time);
          if ((f & NO_DROPOFF) === 0 && time <= (tau[s] ?? -INF) - sl) canAlight = true;
        }
      }
    }
    const next = tau.map((x, s) => Math.max(x, ride[s] ?? -INF));
    for (let s = 0; s < S; s++) {
      const r = ride[s] ?? -INF;
      if (r === -INF) continue;
      for (let i = ix.footStart[s] ?? 0; i < (ix.footStart[s + 1] ?? 0); i++) {
        const q = ix.footTo[i] ?? 0;
        next[q] = Math.max(next[q] ?? -INF, r - (ix.footMinutes[i] ?? 0));
      }
    }
    tau = next;
    rounds.push(tau.slice());
  }
  return rounds;
}

function randomWalkyNetwork(seed: number): Net {
  let x = seed;
  const rand = () => (x = (Math.imul(x, 1664525) + 1013904223) >>> 0) / 2 ** 32;
  const nStops = 25;
  // Stops scattered over ~2 km, so many are within walking distance of each other.
  const stops: Record<string, [number, number]> = {};
  for (let i = 0; i < nStops; i++)
    stops[`S${String(i)}`] = [31.5 + rand() * 0.02, 34.8 + rand() * 0.02];
  const trips: { route: string; stopTimes: TinyStopTime[] }[] = [];
  for (let k = 0; k < 12; k++) {
    const len = 2 + Math.floor(rand() * 5);
    const seq = Array.from({ length: len }, () => `S${String(Math.floor(rand() * nStops))}`); // loops allowed
    const rules = seq.map(() => {
      const r = rand();
      return r < 0.1 ? ('no-pickup' as const) : r < 0.2 ? ('no-dropoff' as const) : null;
    });
    const hops = seq.map(() => Math.floor(rand() * 15));
    let start = 360 + Math.floor(rand() * 60);
    for (let t = 0, nt = 1 + Math.floor(rand() * 4); t < nt; t++) {
      let time = start;
      trips.push({
        route: `R${String(k)}`,
        stopTimes: seq.map((s, i): TinyStopTime => {
          time += i > 0 ? (hops[i] ?? 0) : 0;
          const rule = rules[i];
          return rule ? [s, formatTime(time), rule] : [s, formatTime(time)];
        }),
      });
      start += 10 + Math.floor(rand() * 60);
    }
  }
  return tinyNetwork({ stops, trips });
}

describe('RAPTOR against an unpruned reference, with walking', () => {
  const asNumber = (v: number | undefined, unreached: number, inf: number) =>
    v === unreached ? inf : (v ?? NaN);

  it('forward and backward labels match on 300 random networks', () => {
    let compared = 0;
    let walkLabels = 0;
    const mismatches: string[] = [];
    for (let seed = 1; seed <= 300; seed++) {
      const net = randomWalkyNetwork(seed);
      const S = net.tt.stopCount;
      const access = [
        { stop: 0, time: 360, walkMinutes: 3 },
        { stop: 1, time: 380, walkMinutes: 7 },
      ];
      const egress = [
        { stop: 0, time: 600, walkMinutes: 3 },
        { stop: 1, time: 590, walkMinutes: 7 },
      ];
      const f = forward(net.index, access);
      const b = backward(net.index, egress);
      const rf = referenceForward(net, access, 4, TRANSFER);
      const rb = referenceBackward(net, egress, 4, TRANSFER);
      for (const [res, ref, inf] of [
        [f, rf, INF],
        [b, rb, -INF],
      ] as const) {
        for (let k = 0; k <= 4; k++) {
          // RAPTOR stops early when nothing changes; later rounds equal the last one.
          const label = res.rounds[Math.min(k, res.rounds.length - 1)];
          for (let s = 0; s < S; s++) {
            compared++;
            const got = asNumber(label?.[s], res.unreached, inf);
            const want = ref[k]?.[s];
            if (got !== want && mismatches.length < 5)
              mismatches.push(
                `seed ${String(seed)} ${res.direction} k=${String(k)} stop ${String(s)}: got ${String(got)}, want ${String(want)}`,
              );
          }
        }
        // Every label's journey hangs together and its home time is right.
        for (let k = 0; k < res.rounds.length; k++) {
          for (let s = 0; s < S; s++) {
            if (res.rounds[k]?.[s] === res.unreached) continue;
            if (k > 0 && res.rounds[k]?.[s] === res.rounds[k - 1]?.[s]) continue;
            const j = journey(net.index, res, s, k);
            if (!j) throw new Error('no journey');
            expectConsistent(j);
            if (j.legs.some((l) => l.kind === 'walk')) walkLabels++;
            const fwd = res.direction === 'forward';
            const seedStop = fwd ? j.from.stop : j.to.stop;
            const walk =
              (fwd ? access : egress).find((a) => a.stop === seedStop)?.walkMinutes ?? NaN;
            const rides = j.legs.filter((l) => l.kind === 'ride');
            const expectedHome = fwd
              ? (rides[0]?.departure ?? j.from.time) - walk
              : (rides[rides.length - 1]?.arrival ?? j.to.time) + walk;
            expect(j.home).toBe(expectedHome);
            expect(res.homeRounds[k]?.[s]).toBe(expectedHome);
          }
        }
      }
    }
    expect(mismatches).toEqual([]);
    expect(compared).toBeGreaterThan(50_000);
    expect(walkLabels).toBeGreaterThan(500); // the networks really exercise walking
  });

  it('starts walks from a ride arrival that does not improve the stop itself', () => {
    // Round 1: ride to W (08:02), walk to X (08:07). Round 2: a second ride gets to X at 08:10,
    // no better than 08:07, but a walk from that ride reaches Y, which nothing else reaches.
    const net = tinyNetwork({
      stops: {
        A: [31.5, 34.8],
        W: [31.6, 34.8],
        X: [31.6 + 0.00235, 34.8], // 5 min from W
        Y: [31.6 + 0.0047, 34.8], // 5 min from X, 10 from W (too far to walk)
        B: [31.7, 34.8],
      },
      trips: [
        {
          route: '1',
          stopTimes: [
            ['A', '08:00'],
            ['W', '08:02'],
          ],
        },
        {
          route: '2',
          stopTimes: [
            ['W', '08:05'],
            ['B', '08:07'],
            ['X', '08:10'],
          ],
        },
      ],
    });
    const r = forward(net.index, [{ stop: net.stop('A'), time: net.time('08:00') }]);
    expect(at(net, r, 'X')).toBe(net.time('08:07'));
    expect(at(net, r, 'Y')).toBe(net.time('08:15'));
    const j = journey(net.index, r, net.stop('Y'));
    if (!j) throw new Error('no journey');
    expectConsistent(j);
    expect(rideSummary(net, j)).toEqual(['1 A@480->W@482', '2 W@485->X@490', 'walk X->Y 5']);

    // The mirror image backward, home at A by 09:00.
    const back = tinyNetwork({
      stops: {
        W: [31.6, 34.8],
        X: [31.6 + 0.00235, 34.8],
        Y: [31.6 + 0.0047, 34.8],
        B: [31.7, 34.8],
        A: [31.5, 34.8],
      },
      trips: [
        {
          route: '1',
          stopTimes: [
            ['W', '08:58'],
            ['A', '09:00'],
          ],
        },
        {
          route: '2',
          stopTimes: [
            ['X', '08:50'],
            ['B', '08:53'],
            ['W', '08:55'],
          ],
        },
      ],
    });
    const rb = backward(back.index, [{ stop: back.stop('A'), time: back.time('09:00') }]);
    expect(rb.best[back.stop('X')]).toBe(back.time('08:53'));
    expect(rb.best[back.stop('Y')]).toBe(back.time('08:45'));
  });

  it('reports home times for transport limits', () => {
    const net = tinyNetwork({
      stops: ['A', 'B', 'C'],
      trips: [
        {
          route: '1',
          stopTimes: [
            ['A', '09:00'],
            ['B', '09:30'],
          ],
        },
        {
          route: '2',
          stopTimes: [
            ['B', '09:40'],
            ['C', '10:00'],
          ],
        },
        {
          route: '2',
          stopTimes: [
            ['C', '17:00'],
            ['B', '17:20'],
          ],
        },
        {
          route: '1',
          stopTimes: [
            ['B', '17:30'],
            ['A', '18:00'],
          ],
        },
      ],
    });
    // Ready to leave home at 08:00, 10 minutes' walk from A: really leave at 08:50.
    const f = forward(net.index, [
      { stop: net.stop('A'), time: net.time('08:10'), walkMinutes: 10 },
    ]);
    expect(f.home[net.stop('C')]).toBe(net.time('08:50'));
    expect(f.home[net.stop('A')]).toBe(net.time('08:00'));
    expect(f.home[net.stop('B')]).toBe(net.time('08:50'));
    // Home by 23:00: the journey from C gets home at 18:10.
    const b = backward(net.index, [
      { stop: net.stop('A'), time: net.time('22:50'), walkMinutes: 10 },
    ]);
    expect(b.best[net.stop('C')]).toBe(net.time('17:00'));
    expect(b.home[net.stop('C')]).toBe(net.time('18:10'));
    expect(b.home[net.stop('A')]).toBe(net.time('23:00'));
    expect(b.best[net.stop('B')]).toBe(net.time('17:30'));
    expect(b.home[net.stop('B')]).toBe(net.time('18:10'));
  });

  it.todo(
    'chooses fewer rides when within N minutes of the fastest (TECH_DESIGN §6.1 step 6, after the MVP)',
  );
});

describe('ties at the same time keep the shorter journey', () => {
  it('forward: boarding the same trip later leaves home later', () => {
    const net = tinyNetwork({
      stops: ['A', 'B', 'C'],
      trips: [
        {
          route: '1',
          stopTimes: [
            ['A', '08:00'],
            ['B', '08:30'],
            ['C', '09:00'],
          ],
        },
      ],
    });
    const r = forward(net.index, [
      { stop: net.stop('A'), time: net.time('08:00') },
      { stop: net.stop('B'), time: net.time('08:20') },
    ]);
    expect(r.best[net.stop('C')]).toBe(net.time('09:00'));
    expect(r.home[net.stop('C')]).toBe(net.time('08:30'));
    expect(journey(net.index, r, net.stop('C'))?.from.stop).toBe(net.stop('B'));
  });

  it('forward: of two lines arriving together, the later home wins in either scan order', () => {
    const lines: [string, TinyStopTime[]][] = [
      [
        '1',
        [
          ['A', '08:00'],
          ['C', '09:00'],
        ],
      ],
      [
        '2',
        [
          ['B', '08:40'],
          ['C', '09:00'],
        ],
      ],
    ];
    for (const order of [lines, [...lines].reverse()]) {
      const net = tinyNetwork({
        stops: ['A', 'B', 'C'],
        trips: order.map(([route, stopTimes]) => ({ route, stopTimes })),
      });
      const r = forward(net.index, [
        { stop: net.stop('A'), time: net.time('08:00') },
        { stop: net.stop('B'), time: net.time('08:00') },
      ]);
      expect(r.home[net.stop('C')]).toBe(net.time('08:40'));
    }
  });

  it('backward: leaving the same trip earlier gets home earlier', () => {
    const net = tinyNetwork({
      stops: ['A', 'B', 'C'],
      trips: [
        {
          route: '1',
          stopTimes: [
            ['A', '08:00'],
            ['B', '08:30'],
            ['C', '09:00'],
          ],
        },
      ],
    });
    const r = backward(net.index, [
      { stop: net.stop('B'), time: net.time('12:00') },
      { stop: net.stop('C'), time: net.time('12:00') },
    ]);
    expect(r.best[net.stop('A')]).toBe(net.time('08:00'));
    expect(r.home[net.stop('A')]).toBe(net.time('08:30'));
    expect(journey(net.index, r, net.stop('A'))?.to.stop).toBe(net.stop('B'));
  });
});
