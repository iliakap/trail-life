// Timetable build (DESIGN step 2): GTFS -> tt-YYYYMMDD.bin.gz per day + meta.json.gz + manifest data.
//
// One shared stop numbering for all built days (numbering.ts): every stop used on any of the
// days, in compareStopIds() order. Routes are numbered the same way across days (by route_id).
import { mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import {
  buildTimetable,
  compareStopIds,
  dayFileName,
  describeFile,
  encodeMeta,
  encodeTimetable,
  fastMeters,
  isoToDateNumber,
  META_FILE_NAME,
  MANIFEST_VERSION,
  NO_DROPOFF,
  NO_PICKUP,
  stopNumberingId,
  tripCount,
  weekdayOf,
  type DataFile,
  type Manifest,
  type Meta,
  type MetaAgency,
  type MetaRoute,
  type MetaStop,
  type TripInput,
} from '@trail-transit/shared';
import { log } from './cache.ts';
import { ensureGtfs, streamCsv } from './gtfs.ts';
import { addBoardableDepartures } from './trails/departures.ts';

export type TimetableOptions = {
  /** First service day, ISO. */
  start: string;
  days: number;
  outDir: string;
  refresh?: boolean;
};

export type TimetableResult = {
  outDir: string;
  /** What was just written to meta.json.gz (the trail build reads stops from this). */
  meta: Meta;
  /** Complete except for `trails`; the caller writes it with writeManifest(). */
  manifest: Manifest;
  /**
   * Boardable departures per stop number, summed over all the days built
   * (trails/departures.ts): how well each stop is served, for the trail build.
   */
  stopDepartures: Float64Array;
};

const gz = (bytes: Uint8Array) => new Uint8Array(gzipSync(bytes, { level: 9 }));

/** ISO date `n` days after `iso`. */
export function addDays(iso: string, n: number): string {
  const [y = 0, m = 1, d = 1] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

/** Today in Israel, ISO. */
export function todayIsrael(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem' }).format(new Date());
}

const WEEKDAY_COLUMNS = [
  'sunday',
  'monday',
  'tuesday',
  'wednesday',
  'thursday',
  'friday',
  'saturday',
] as const;

/** "HH:MM:SS" (hours may exceed 23) -> minutes, fractional. */
function minutes(t: string): number {
  const a = t.indexOf(':');
  const b = t.indexOf(':', a + 1);
  return Number(t.slice(0, a)) * 60 + Number(t.slice(a + 1, b)) + Number(t.slice(b + 1)) / 60;
}

type RawTrip = {
  route: string;
  mask: number;
  seq: number[];
  stop: string[];
  min: number[];
  flag: number[];
};

/**
 * Train stations have no city in stop_desc. Give them the city of the nearest stop that has one
 * (within 1 km), so that every stop can be shown as "name, city".
 */
function fillMissingCities(stops: MetaStop[]): void {
  const known = stops.filter((s) => s.city !== '');
  let filled = 0;
  for (const s of stops) {
    if (s.city !== '') continue;
    let best = 1000;
    for (const k of known) {
      const m = fastMeters(s.lat, s.lon, k.lat, k.lon);
      if (m < best) {
        best = m;
        s.city = k.city;
      }
    }
    if (s.city !== '') filled++;
  }
  log(`city taken from the nearest stop for ${String(filled)} stops without one`);
}

export async function buildTimetables(options: TimetableOptions): Promise<TimetableResult> {
  const { outDir } = options;
  const dates = Array.from({ length: options.days }, (_, i) => addDays(options.start, i));
  const src = await ensureGtfs(options.refresh ? { refresh: true } : {});
  const file = (name: string) => join(src.dir, name);

  // 1. Services per date.
  const activeServices: Set<string>[] = dates.map(() => new Set());
  const dateNums = dates.map((d) => d.replaceAll('-', ''));
  await streamCsv(
    file('calendar.txt'),
    ['service_id', ...WEEKDAY_COLUMNS, 'start_date', 'end_date'],
    (f, ix) => {
      const id = f[ix[0] ?? 0] ?? '';
      const start = f[ix[8] ?? 0] ?? '';
      const end = f[ix[9] ?? 0] ?? '';
      dates.forEach((iso, d) => {
        const col = f[ix[1 + weekdayOf(iso)] ?? 0];
        const n = dateNums[d] ?? '';
        if (col === '1' && start <= n && n <= end) activeServices[d]?.add(id);
      });
    },
  );
  dates.forEach((d, i) => {
    const n = activeServices[i]?.size ?? 0;
    log(`${d}: ${String(n)} active services`);
    if (n === 0) throw new Error(`the feed has no service on ${d} (feed ends too early?)`);
  });

  // 2. Trips running on at least one of the days.
  const trips = new Map<string, RawTrip>();
  await streamCsv(file('trips.txt'), ['route_id', 'service_id', 'trip_id'], (f, ix) => {
    const service = f[ix[1] ?? 0] ?? '';
    let mask = 0;
    activeServices.forEach((s, d) => {
      if (s.has(service)) mask |= 1 << d;
    });
    if (mask === 0) return;
    trips.set(f[ix[2] ?? 0] ?? '', {
      route: f[ix[0] ?? 0] ?? '',
      mask,
      seq: [],
      stop: [],
      min: [],
      flag: [],
    });
  });
  log(`${String(trips.size)} trips on the ${String(dates.length)} days`);

  // 3. Stream stop_times, keeping those trips.
  let events = 0;
  const total = await streamCsv(
    file('stop_times.txt'),
    ['trip_id', 'departure_time', 'stop_id', 'stop_sequence', 'pickup_type', 'drop_off_type'],
    (f, ix) => {
      const t = trips.get(f[ix[0] ?? 0] ?? '');
      if (!t) return;
      events++;
      t.stop.push(f[ix[2] ?? 0] ?? '');
      t.seq.push(Number(f[ix[3] ?? 0]));
      t.min.push(minutes(f[ix[1] ?? 0] ?? ''));
      t.flag.push(
        (f[ix[4] ?? 0] === '1' ? NO_PICKUP : 0) | (f[ix[5] ?? 0] === '1' ? NO_DROPOFF : 0),
      );
    },
  );
  log(`stop_times: ${String(total)} rows, ${String(events)} on our trips`);
  for (const t of trips.values()) {
    let sorted = true;
    for (let i = 1; i < t.seq.length; i++)
      if ((t.seq[i] ?? 0) < (t.seq[i - 1] ?? 0)) sorted = false;
    if (sorted) continue;
    const order = t.seq.map((_, i) => i).sort((a, b) => (t.seq[a] ?? 0) - (t.seq[b] ?? 0));
    t.stop = order.map((i) => t.stop[i] ?? '');
    t.min = order.map((i) => t.min[i] ?? 0);
    t.flag = order.map((i) => t.flag[i] ?? 0);
  }
  const usable = [...trips.values()].filter((t) => t.stop.length >= 2);

  // 4. Stop numbering: the stops used by any usable trip, in compareStopIds order.
  const usedStopIds = new Set<string>();
  const usedRouteIds = new Set<string>();
  for (const t of usable) {
    for (const s of t.stop) usedStopIds.add(s);
    usedRouteIds.add(t.route);
  }
  const stopIds = [...usedStopIds].sort(compareStopIds);
  const numbering = await stopNumberingId(stopIds);
  const stopNumber = new Map(stopIds.map((id, i) => [id, i]));
  log(`${String(stopIds.length)} stops, numbering ${numbering}`);

  // 5. Stops, routes and agencies tables.
  const stopRows = new Map<string, MetaStop>();
  await streamCsv(
    file('stops.txt'),
    ['stop_id', 'stop_code', 'stop_name', 'stop_desc', 'stop_lat', 'stop_lon'],
    (f, ix) => {
      const id = f[ix[0] ?? 0] ?? '';
      if (!usedStopIds.has(id)) return;
      const desc = f[ix[3] ?? 0] ?? '';
      stopRows.set(id, {
        stopId: id,
        code: f[ix[1] ?? 0] ?? '',
        name: f[ix[2] ?? 0] ?? '',
        city: /עיר:\s*(.*?)\s*(?:רציף:|$)/.exec(desc)?.[1] ?? '',
        lat: Math.round(Number(f[ix[4] ?? 0]) * 1e5) / 1e5,
        lon: Math.round(Number(f[ix[5] ?? 0]) * 1e5) / 1e5,
      });
    },
  );
  const stops = stopIds.map((id) => {
    const s = stopRows.get(id);
    if (!s) throw new Error(`stop ${id} is used by a trip but missing from stops.txt`);
    return s;
  });

  fillMissingCities(stops);

  const agencies: MetaAgency[] = [];
  await streamCsv(file('agency.txt'), ['agency_id', 'agency_name'], (f, ix) => {
    agencies.push({ id: f[ix[0] ?? 0] ?? '', name: f[ix[1] ?? 0] ?? '' });
  });
  const agencyIndex = new Map(agencies.map((a, i) => [a.id, i]));

  const routeRows = new Map<string, MetaRoute>();
  await streamCsv(
    file('routes.txt'),
    ['route_id', 'agency_id', 'route_short_name', 'route_long_name', 'route_type'],
    (f, ix) => {
      const id = f[ix[0] ?? 0] ?? '';
      if (!usedRouteIds.has(id)) return;
      const agency = agencyIndex.get(f[ix[1] ?? 0] ?? '');
      if (agency === undefined) throw new Error(`route ${id}: unknown agency`);
      routeRows.set(id, {
        shortName: f[ix[2] ?? 0] ?? '',
        longName: f[ix[3] ?? 0] ?? '',
        agency,
        type: Number(f[ix[4] ?? 0]),
      });
    },
  );
  const routeIds = [...usedRouteIds].sort(compareStopIds);
  const routeNumber = new Map(routeIds.map((id, i) => [id, i]));
  const routes = routeIds.map((id) => {
    const r = routeRows.get(id);
    if (!r) throw new Error(`route ${id} is used by a trip but missing from routes.txt`);
    return r;
  });
  log(`${String(routes.length)} routes, ${String(agencies.length)} agencies`);

  const meta: Meta = { version: 1, numbering, stops, routes, agencies };
  const stopLat = stops.map((s) => s.lat);
  const stopLon = stops.map((s) => s.lon);

  // 6. One timetable per day.
  await mkdir(outDir, { recursive: true });
  const days: Manifest['days'] = [];
  const stopDepartures = new Float64Array(stops.length);
  for (const [d, iso] of dates.entries()) {
    const inputs: TripInput[] = [];
    for (const t of usable) {
      if (!(t.mask & (1 << d))) continue;
      inputs.push({
        route: routeNumber.get(t.route) ?? 0,
        stops: t.stop.map((s) => stopNumber.get(s) ?? 0),
        times: t.min,
        flags: t.flag,
      });
    }
    const tt = buildTimetable({
      date: isoToDateNumber(iso),
      numbering,
      stopLat,
      stopLon,
      routeCount: routes.length,
      trips: inputs,
    });
    addBoardableDepartures(tt, stopDepartures);
    const served = gz(encodeTimetable(tt));
    const name = dayFileName(iso);
    await writeFile(join(outDir, name), served);
    days.push({ date: iso, file: await describeFile(name, served) });
    log(
      `${iso}: ${String(tripCount(tt))} trips, ${String(tt.patternStopStart.length - 1)} patterns, ` +
        `${(served.length / 1e6).toFixed(2)} MB gzip`,
    );
  }
  // Drop day files of earlier builds that the manifest no longer lists.
  const keep = new Set(days.map((x) => x.file.path));
  for (const f of await readdir(outDir))
    if (/^tt-\d{8}\.bin\.gz$/.test(f) && !keep.has(f)) await rm(join(outDir, f));

  const metaServed = gz(encodeMeta(meta));
  await writeFile(join(outDir, META_FILE_NAME), metaServed);
  const metaFile: DataFile = await describeFile(META_FILE_NAME, metaServed);
  log(`meta: ${(metaServed.length / 1e6).toFixed(2)} MB gzip`);

  const manifest: Manifest = {
    version: MANIFEST_VERSION,
    builtAt: new Date().toISOString().replace(/\.\d+Z$/, 'Z'),
    sources: {
      gtfs: {
        url: src.url,
        fetchedAt: src.fetchedAt,
        sha256: src.sha256,
        ...(src.updatedAt ? { updatedAt: src.updatedAt } : {}),
      },
    },
    numbering,
    stopCount: stops.length,
    routeCount: routes.length,
    days,
    meta: metaFile,
  };
  return { outDir, meta, manifest, stopDepartures };
}
