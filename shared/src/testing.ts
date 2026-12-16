// Test helper: build a tiny timetable (and matching meta) from a GTFS-like description.
// Exported as `@trail-transit/shared/testing` for tests and small sample data.
//
//   const net = tinyNetwork({
//     stops: { A: [32.0, 34.80], B: [32.1, 34.80], C: [32.2, 34.80] }, // [lat, lon]
//     trips: [
//       { route: '1', stopTimes: [['A', '08:00'], ['B', '08:10'], ['C', '08:20']] },
//       { route: '2', stopTimes: [['B', '08:15', 'no-pickup'], ['C', '25:10']] },
//     ],
//   });
//   forward(net.index, [{ stop: net.stop('A'), time: net.time('08:00') }]);
//
// Stops without coordinates are placed on a line 5 km apart, so there are no walking transfers
// between them unless a test places stops close together on purpose.
import type { Meta } from './meta.ts';
import { META_VERSION } from './meta.ts';
import { parseTime } from './time.ts';
import { NO_DROPOFF, NO_PICKUP, type Timetable } from './timetable.ts';
import { buildTimetable, type TripInput } from './timetable-builder.ts';
import { buildIndex, type IndexOptions, type TimetableIndex } from './timetable-index.ts';

export type TinyStopTime =
  | readonly [stop: string, time: string]
  | readonly [
      stop: string,
      time: string,
      rule: 'no-pickup' | 'no-dropoff' | 'no-pickup-no-dropoff',
    ];

export type TinyNetworkInput = {
  /** Stop names in numbering order, optionally with [lat, lon]. */
  stops: Record<string, readonly [number, number] | null> | readonly string[];
  trips: readonly {
    /** Route name (becomes the route's shortName); routes are numbered in order of appearance. */
    route: string;
    stopTimes: readonly TinyStopTime[];
  }[];
  /** YYYYMMDD, default 20261215. */
  date?: number;
  index?: IndexOptions;
};

export type TinyNetwork = {
  tt: Timetable;
  index: TimetableIndex;
  meta: Meta;
  /** Stop number by name. */
  stop: (name: string) => number;
  /** Stop name by number. */
  stopName: (stop: number) => string;
  /** Route number by name. */
  route: (name: string) => number;
  routeName: (route: number) => string;
  /** "HH:MM" -> minutes. */
  time: (hhmm: string) => number;
};

const BASE_LAT = 31.5;
const BASE_LON = 34.8;
const SPACING_DEG = 0.045; // ~5 km of latitude

export function tinyNetwork(input: TinyNetworkInput): TinyNetwork {
  const entries: [string, readonly [number, number] | null][] = Array.isArray(input.stops)
    ? (input.stops as readonly string[]).map((n) => [n, null])
    : Object.entries(input.stops as Record<string, readonly [number, number] | null>);
  const stopNames = entries.map(([n]) => n);
  const stopIndex = new Map(stopNames.map((n, i) => [n, i]));
  const stopLat = entries.map(([, c], i) => c?.[0] ?? BASE_LAT + i * SPACING_DEG);
  const stopLon = entries.map(([, c]) => c?.[1] ?? BASE_LON);

  const stop = (name: string) => {
    const s = stopIndex.get(name);
    if (s === undefined) throw new Error(`no stop "${name}"`);
    return s;
  };
  const routeNames: string[] = [];
  const routeIndex = new Map<string, number>();
  const route = (name: string) => {
    const r = routeIndex.get(name);
    if (r === undefined) throw new Error(`no route "${name}"`);
    return r;
  };

  const trips: TripInput[] = input.trips.map((t) => {
    if (!routeIndex.has(t.route)) {
      routeIndex.set(t.route, routeNames.length);
      routeNames.push(t.route);
    }
    return {
      route: route(t.route),
      stops: t.stopTimes.map((st) => stop(st[0])),
      times: t.stopTimes.map((st) => parseTime(st[1])),
      flags: t.stopTimes.map((st) => {
        const rule = st[2];
        if (rule === 'no-pickup') return NO_PICKUP;
        if (rule === 'no-dropoff') return NO_DROPOFF;
        if (rule === 'no-pickup-no-dropoff') return NO_PICKUP | NO_DROPOFF;
        return 0;
      }),
    };
  });

  const tt = buildTimetable({
    date: input.date ?? 20261215,
    stopLat,
    stopLon,
    routeCount: routeNames.length,
    trips,
  });
  const meta: Meta = {
    version: META_VERSION,
    stops: stopNames.map((name, i) => ({
      code: String(10000 + i),
      name,
      city: 'Testville',
      lat: Math.round((stopLat[i] ?? 0) * 1e5) / 1e5,
      lon: Math.round((stopLon[i] ?? 0) * 1e5) / 1e5,
    })),
    routes: routeNames.map((shortName) => ({
      shortName,
      longName: `Line ${shortName}`,
      agency: 0,
      type: 3,
    })),
    agencies: [{ id: '1', name: 'Test Bus Co' }],
  };
  return {
    tt,
    index: buildIndex(tt, input.index),
    meta,
    stop,
    stopName: (s) => stopNames[s] ?? `#${String(s)}`,
    route,
    routeName: (r) => routeNames[r] ?? `#${String(r)}`,
    time: parseTime,
  };
}
