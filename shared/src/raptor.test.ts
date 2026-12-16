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
import { tinyNetwork, type TinyNetwork } from './testing.ts';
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
    const tt = buildTimetable({ date: 20261215, stopLat, stopLon, routeCount: 30, trips });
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
      legs: [],
    });
  });
});
