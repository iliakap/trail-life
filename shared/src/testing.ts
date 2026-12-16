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
// between them unless a test places stops close together on purpose. The stop_id of each stop
// is its name, and stops are numbered in the order given (not sorted), with a made-up numbering
// id (testNumberingId) unless `numbering` is passed.
//
// sampleDataset() builds a complete, consistent set of the four data files for app development.
import { gzip } from './gzip.ts';
import {
  dayFileName,
  describeFile,
  encodeManifest,
  MANIFEST_FILE_NAME,
  META_FILE_NAME,
  TRAILS_FILE_NAME,
  type Manifest,
} from './manifest.ts';
import { encodeMeta, META_VERSION, type Meta } from './meta.ts';
import { compareStopIds, stopNumberingId } from './numbering.ts';
import { dateNumberToIso } from './time.ts';
import { encodeTimetable } from './timetable.ts';
import {
  encodeTrails,
  fallbackTrailName,
  MAX_ACCESS_WALK_M,
  type AccessPoint,
  type Section,
  type TrailPiece,
  type Trails,
} from './trails.ts';
import { fastMeters, walkMetersFromStraight } from './geo.ts';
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
  /** Stop numbering id; default testNumberingId(stop names). */
  numbering?: string;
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

/**
 * A deterministic numbering id for test networks (two FNV-1a hashes of the names). Not the
 * SHA-256 id real builds use (stopNumberingId), which is async.
 */
export function testNumberingId(stopIds: readonly string[]): string {
  const text = stopIds.join('\n');
  const fnv = (seed: number) => {
    let h = seed >>> 0;
    for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193) >>> 0;
    return h.toString(16).padStart(8, '0');
  };
  return fnv(0x811c9dc5) + fnv(0x01234567);
}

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

  const numbering = input.numbering ?? testNumberingId(stopNames);
  const tt = buildTimetable({
    date: input.date ?? 20261215,
    numbering,
    stopLat,
    stopLon,
    routeCount: routeNames.length,
    trips,
  });
  const meta: Meta = {
    version: META_VERSION,
    numbering,
    stops: stopNames.map((name, i) => ({
      stopId: name,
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

export type SampleDataset = {
  manifest: Manifest;
  meta: Meta;
  trails: Trails;
  /** One timetable per manifest day, in the same order. */
  days: Timetable[];
  /** Every file as served, keyed by path: manifest.json (plain JSON) and the gzipped rest. */
  files: Map<string, Uint8Array>;
};

type SampleStop = { id: string; name: string; city: string; lat: number; lon: number };

// A made-up corner of Israel: two stops in Tel Aviv, a junction, and three stops in the hills
// next to two trail pieces (one with an OSM-style name, one with a generated fallback name).
const SAMPLE_STOPS: SampleStop[] = [
  { id: '1001', name: 'קניון עזריאלי', city: 'תל אביב יפו', lat: 32.0745, lon: 34.7918 },
  { id: '1002', name: 'ארלוזורוב', city: 'תל אביב יפו', lat: 32.0785, lon: 34.7935 },
  { id: '2001', name: 'צומת שער הגיא', city: 'שער הגיא', lat: 31.815, lon: 35.02 },
  { id: '3001', name: 'כניסה צפונית', city: 'הרי ירושלים', lat: 31.8, lon: 35.1 },
  { id: '3002', name: 'כניסה דרומית', city: 'הרי ירושלים', lat: 31.764, lon: 35.1 },
  { id: '3003', name: 'הכפר', city: 'הרי ירושלים', lat: 31.765, lon: 35.11 },
  { id: '3004', name: 'המעיין', city: 'הרי ירושלים', lat: 31.765, lon: 35.148 },
];

const hhmm = (m: number) =>
  `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;

function sampleTrips(lastHour: number): TinyNetworkInput['trips'] {
  const trips: { route: string; stopTimes: TinyStopTime[] }[] = [];
  for (let h = 6; h <= lastHour; h++) {
    const m = h * 60;
    trips.push({
      route: '405',
      stopTimes: [
        ['1002', hhmm(m)],
        ['1001', hhmm(m + 5)],
        ['2001', hhmm(m + 45)],
        ['3001', hhmm(m + 65)],
      ],
    });
    trips.push({
      route: '405',
      stopTimes: [
        ['3001', hhmm(m + 70)],
        ['2001', hhmm(m + 90)],
        ['1001', hhmm(m + 130)],
        ['1002', hhmm(m + 135)],
      ],
    });
    trips.push({
      route: '18',
      stopTimes: [
        ['3004', hhmm(m + 70)],
        ['3003', hhmm(m + 80)],
        ['3002', hhmm(m + 85)],
        ['2001', hhmm(m + 105)],
      ],
    });
    trips.push({
      route: '18',
      stopTimes: [
        ['2001', hhmm(m + 50)],
        ['3002', hhmm(m + 70)],
        ['3003', hhmm(m + 75)],
        ['3004', hhmm(m + 85)],
      ],
    });
  }
  return trips;
}

function samplePiece(
  relationId: number,
  from: [number, number],
  to: [number, number],
  names: Pick<TrailPiece, 'name' | 'nameGenerated' | 'nameEnGenerated'> & { nameEn?: string },
  colour: string,
  climbAmplitudeM: number,
): TrailPiece {
  const length = fastMeters(from[0], from[1], to[0], to[1]);
  const n = Math.ceil(length / 50) + 1;
  const lat = new Float64Array(n);
  const lon = new Float64Array(n);
  const distM = new Float64Array(n);
  const ele: number[] = [];
  for (let i = 0; i < n; i++) {
    const f = i / (n - 1);
    lat[i] = from[0] + (to[0] - from[0]) * f;
    lon[i] = from[1] + (to[1] - from[1]) * f;
    distM[i] = Math.round(length * f);
    ele.push(400 + climbAmplitudeM * Math.sin(f * Math.PI * 1.5));
  }
  const climbFwdM = new Float64Array(n);
  const climbBwdM = new Float64Array(n);
  for (let i = 1; i < n; i++)
    climbFwdM[i] = (climbFwdM[i - 1] ?? 0) + Math.max(0, (ele[i] ?? 0) - (ele[i - 1] ?? 0));
  for (let i = n - 2; i >= 0; i--)
    climbBwdM[i] = (climbBwdM[i + 1] ?? 0) + Math.max(0, (ele[i] ?? 0) - (ele[i + 1] ?? 0));
  for (const a of [climbFwdM, climbBwdM]) for (let i = 0; i < n; i++) a[i] = Math.round(a[i] ?? 0);
  return {
    relationId,
    ...names,
    colour,
    network: 'lwn',
    points: { lat, lon, distM, climbFwdM, climbBwdM },
  };
}

/**
 * A complete, consistent sample of the data files (two days: Tuesday 2026-12-15 and a shorter
 * Friday 2026-12-18), built with the real encoders. For developing the app before real data
 * exists; see scripts/write-sample-data.ts to write it to a folder.
 */
export async function sampleDataset(): Promise<SampleDataset> {
  const stops = [...SAMPLE_STOPS].sort((a, b) => compareStopIds(a.id, b.id));
  const numbering = await stopNumberingId(stops.map((s) => s.id));
  const coords = Object.fromEntries(stops.map((s) => [s.id, [s.lat, s.lon] as const]));
  const days = [
    { date: 20261215, lastHour: 19 },
    { date: 20261218, lastHour: 13 },
  ].map(({ date, lastHour }) =>
    tinyNetwork({ stops: coords, trips: sampleTrips(lastHour), date, numbering }),
  );
  const net = days[0];
  if (!net) throw new Error('no days');

  const meta: Meta = {
    version: META_VERSION,
    numbering,
    stops: stops.map((s) => ({
      stopId: s.id,
      code: s.id,
      name: s.name,
      city: s.city,
      lat: s.lat,
      lon: s.lon,
    })),
    routes: net.meta.routes.map((r) => ({
      shortName: r.shortName,
      longName: r.shortName === '405' ? 'תל אביב-יפו<->הרי ירושלים' : 'שער הגיא<->המעיין',
      agency: 0,
      type: 3,
    })),
    agencies: [{ id: '3', name: 'אגד', nameEn: 'Egged' }],
  };

  const pieces = [
    samplePiece(
      1001,
      [31.801, 35.103],
      [31.763, 35.103],
      {
        ...fallbackTrailName('red', '12'),
        nameGenerated: true,
        nameEnGenerated: true,
      },
      'red',
      120,
    ),
    samplePiece(
      1002,
      [31.766, 35.111],
      [31.766, 35.147],
      {
        name: 'נחל דוגמה',
        nameGenerated: false,
        nameEn: 'Nahal Dugma',
        nameEnGenerated: false,
      },
      'blue',
      60,
    ),
  ];
  const accessPoints: AccessPoint[] = [];
  const sections: Section[] = [];
  pieces.forEach((piece, pi) => {
    const { lat, lon, distM, climbFwdM, climbBwdM } = piece.points;
    const ends = [0, lat.length - 1].map((point) => {
      const near = stops
        .map((s, stop) => ({
          stop,
          walkM: Math.round(
            walkMetersFromStraight(fastMeters(s.lat, s.lon, lat[point] ?? 0, lon[point] ?? 0)),
          ),
        }))
        .filter((a) => a.walkM <= MAX_ACCESS_WALK_M)
        .sort((a, b) => a.walkM - b.walkM);
      accessPoints.push({ piece: pi, point, stops: near });
      return accessPoints.length - 1;
    });
    const [a, b] = ends as [number, number];
    const last = lat.length - 1;
    const trailM = (distM[last] ?? 0) - (distM[0] ?? 0);
    sections.push({ from: a, to: b, trailM, climbM: (climbFwdM[last] ?? 0) - (climbFwdM[0] ?? 0) });
    sections.push({ from: b, to: a, trailM, climbM: (climbBwdM[0] ?? 0) - (climbBwdM[last] ?? 0) });
  });
  const trails: Trails = { numbering, stopCount: stops.length, pieces, accessPoints, sections };

  const files = new Map<string, Uint8Array>();
  const metaBytes = await gzip(encodeMeta(meta));
  const trailsBytes = await gzip(encodeTrails(trails));
  files.set(META_FILE_NAME, metaBytes);
  files.set(TRAILS_FILE_NAME, trailsBytes);
  const manifestDays: Manifest['days'] = [];
  for (const d of days) {
    const iso = dateNumberToIso(d.tt.date);
    const bytes = await gzip(encodeTimetable(d.tt));
    files.set(dayFileName(iso), bytes);
    manifestDays.push({ date: iso, file: await describeFile(dayFileName(iso), bytes) });
  }
  const manifest: Manifest = {
    version: 1,
    builtAt: '2026-12-15T05:00:00Z',
    sources: { gtfs: { url: 'sample', fetchedAt: '2026-12-15T04:00:00Z' } },
    numbering,
    stopCount: stops.length,
    routeCount: meta.routes.length,
    days: manifestDays,
    meta: await describeFile(META_FILE_NAME, metaBytes),
    trails: await describeFile(TRAILS_FILE_NAME, trailsBytes),
  };
  files.set(MANIFEST_FILE_NAME, encodeManifest(manifest));
  return { manifest, meta, trails, days: days.map((d) => d.tt), files };
}
