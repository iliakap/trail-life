// Timetable build (TECH_DESIGN step 2): GTFS -> tt-YYYYMMDD.bin.gz per day + meta.json.gz + manifest data.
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
  encodeShapes,
  findPair,
  quantize,
  decodeShapes,
  SHAPES_FILE_NAME,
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
import { ensureGtfs, loadTranslations, streamCsv, translationKey } from './gtfs.ts';
import { loadShapes, PairCollector, type ShapeStats } from './shapes.ts';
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
  /** Route shapes (shapes.ts): how the stops matched, and per day the patterns drawn along a shape. */
  shapeStats: ShapeStats & {
    bytes: number;
    days: { date: string; patterns: number; fullyShaped: number; partlyShaped: number }[];
    /** Train patterns (route_type 2) over all days, and those fully drawn along a shape. */
    trainPatterns: number;
    trainFullyShaped: number;
  };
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

/** English names for the biggest agencies (by agency_id), which translations.txt lacks. */
const AGENCY_EN = new Map([
  ['2', 'Israel Railways'],
  ['3', 'Egged'],
]);

/** "HH:MM:SS" (hours may exceed 23) -> seconds. */
function seconds(t: string, trip: string): number {
  const a = t.indexOf(':');
  const b = t.indexOf(':', a + 1);
  const v =
    a < 0 || b < 0
      ? NaN
      : Number(t.slice(0, a)) * 3600 + Number(t.slice(a + 1, b)) * 60 + Number(t.slice(b + 1));
  if (!Number.isFinite(v)) throw new Error(`stop_times: trip ${trip}: bad departure_time "${t}"`);
  return v;
}

/** An append-only typed array that doubles when full. */
class Growable<T extends Int32Array | Uint8Array> {
  private buf: T;
  length = 0;
  private readonly ctor: new (n: number) => T;
  constructor(ctor: new (n: number) => T) {
    this.ctor = ctor;
    this.buf = new ctor(1 << 20);
  }
  push(v: number): void {
    if (this.length === this.buf.length) {
      const bigger = new this.ctor(this.buf.length * 2);
      bigger.set(this.buf);
      this.buf = bigger;
    }
    this.buf[this.length++] = v;
  }
  /** The filled part (a view; do not push afterwards). */
  done(): T {
    return this.buf.subarray(0, this.length) as T;
  }
}

/**
 * English route name. The feed's route_long_name is "origin-city<->destination-city-suffix" and
 * is not in translations.txt itself, so it is built from the English names of the two ends; both
 * must have one. Trains show the stations only ("Mode'ein Center - Nahariya"), other routes
 * "Stop, City - Stop, City".
 */
function routeNameEn(
  longName: string,
  type: number,
  en: (hebrew: string) => string | undefined,
): string | undefined {
  const sides = longName.split('<->');
  if (sides.length !== 2) return en(longName);
  const end = (side: string, last: boolean): string | undefined => {
    const text = last ? side.replace(/-\d[^-]*$/, '') : side;
    const cut = text.lastIndexOf('-');
    if (cut < 0) return undefined;
    const stop = en(text.slice(0, cut));
    if (stop === undefined) return undefined;
    if (type === 2) return stop;
    const city = en(text.slice(cut + 1));
    return city !== undefined && city !== stop ? `${stop}, ${city}` : stop;
  };
  const a = end(sides[0] ?? '', false);
  const b = end(sides[1] ?? '', true);
  return a !== undefined && b !== undefined ? `${a} - ${b}` : undefined;
}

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

  // 2. Trips running on at least one of the days. Per trip: its route (interned) and the days
  //    it runs on (bit d of mask = day d).
  const tripIndex = new Map<string, number>();
  const routeInterned = new Map<string, number>();
  const routeList: string[] = [];
  const tripRoute: number[] = [];
  const tripMask: number[] = [];
  const tripShape: string[] = [];
  await streamCsv(file('trips.txt'), ['route_id', 'service_id', 'trip_id', 'shape_id'], (f, ix) => {
    const service = f[ix[1] ?? 0] ?? '';
    let mask = 0;
    activeServices.forEach((s, d) => {
      if (s.has(service)) mask |= 1 << d;
    });
    if (mask === 0) return;
    const route = f[ix[0] ?? 0] ?? '';
    let r = routeInterned.get(route);
    if (r === undefined) {
      r = routeList.length;
      routeList.push(route);
      routeInterned.set(route, r);
    }
    tripIndex.set(f[ix[2] ?? 0] ?? '', tripRoute.length);
    tripRoute.push(r);
    tripMask.push(mask);
    tripShape.push(f[ix[3] ?? 0] ?? '');
  });
  const tripTotal = tripRoute.length;
  log(`${String(tripTotal)} trips on the ${String(dates.length)} days`);

  // 3. Stream stop_times once for all days, keeping the events of those trips in typed arrays
  //    (memory does not grow with the number of days beyond the trips that run on them).
  const stopInterned = new Map<string, number>();
  const stopIdList: string[] = [];
  const evTrip = new Growable(Int32Array);
  const evStop = new Growable(Int32Array);
  const evSeq = new Growable(Int32Array);
  const evSec = new Growable(Int32Array);
  const evFlag = new Growable(Uint8Array);
  const total = await streamCsv(
    file('stop_times.txt'),
    ['trip_id', 'departure_time', 'stop_id', 'stop_sequence', 'pickup_type', 'drop_off_type'],
    (f, ix) => {
      const trip = tripIndex.get(f[ix[0] ?? 0] ?? '');
      if (trip === undefined) return;
      const id = f[ix[2] ?? 0] ?? '';
      let st = stopInterned.get(id);
      if (st === undefined) {
        st = stopIdList.length;
        stopIdList.push(id);
        stopInterned.set(id, st);
      }
      const seq = Number(f[ix[3] ?? 0]);
      if (!Number.isInteger(seq))
        throw new Error(
          `stop_times: trip ${f[ix[0] ?? 0] ?? ''}: bad stop_sequence "${f[ix[3] ?? 0] ?? ''}"`,
        );
      evTrip.push(trip);
      evStop.push(st);
      evSeq.push(seq);
      evSec.push(seconds(f[ix[1] ?? 0] ?? '', f[ix[0] ?? 0] ?? ''));
      evFlag.push(
        (f[ix[4] ?? 0] === '1' ? NO_PICKUP : 0) | (f[ix[5] ?? 0] === '1' ? NO_DROPOFF : 0),
      );
    },
  );
  const events = evTrip.length;
  log(`stop_times: ${String(total)} rows, ${String(events)} on our trips`);

  // Group the events by trip (counting sort), then order each trip's events by stop_sequence.
  const evTripA = evTrip.done();
  const evSeqA = evSeq.done();
  const first = new Int32Array(tripTotal + 1);
  for (let i = 0; i < events; i++) {
    const k = (evTripA[i] ?? 0) + 1;
    first[k] = (first[k] ?? 0) + 1;
  }
  for (let t = 0; t < tripTotal; t++) first[t + 1] = (first[t + 1] ?? 0) + (first[t] ?? 0);
  const order = new Int32Array(events);
  {
    const fill = first.slice(0, tripTotal);
    for (let i = 0; i < events; i++) {
      const k = evTripA[i] ?? 0;
      const at = fill[k] ?? 0;
      fill[k] = at + 1;
      order[at] = i;
    }
  }
  let resorted = 0;
  for (let t = 0; t < tripTotal; t++) {
    const lo = first[t] ?? 0;
    const hi = first[t + 1] ?? 0;
    let sorted = true;
    for (let i = lo + 1; i < hi; i++)
      if ((evSeqA[order[i] ?? 0] ?? 0) < (evSeqA[order[i - 1] ?? 0] ?? 0)) sorted = false;
    if (sorted) continue;
    resorted++;
    order.subarray(lo, hi).sort((a, b) => (evSeqA[a] ?? 0) - (evSeqA[b] ?? 0) || a - b);
  }
  if (resorted > 0) log(`${String(resorted)} trips had stop_times out of stop_sequence order`);
  const evStopA = evStop.done();
  const evSecA = evSec.done();
  const evFlagA = evFlag.done();

  // Trips with fewer than 2 stops are useless.
  const usable: number[] = [];
  for (let t = 0; t < tripTotal; t++)
    if ((first[t + 1] ?? 0) - (first[t] ?? 0) >= 2) usable.push(t);
  log(`${String(tripTotal - usable.length)} trips dropped for having fewer than 2 stops`);

  // 4. Stop numbering: the stops used by any usable trip, in compareStopIds order.
  const usedStop = new Uint8Array(stopIdList.length);
  const usedRoute = new Uint8Array(routeList.length);
  for (const t of usable) {
    for (let i = first[t] ?? 0; i < (first[t + 1] ?? 0); i++)
      usedStop[evStopA[order[i] ?? 0] ?? 0] = 1;
    usedRoute[tripRoute[t] ?? 0] = 1;
  }
  const usedStopIds = new Set(stopIdList.filter((_, i) => usedStop[i]));
  const usedRouteIds = new Set(routeList.filter((_, i) => usedRoute[i]));
  const stopIds = [...usedStopIds].sort(compareStopIds);
  const numbering = await stopNumberingId(stopIds);
  const stopNumber = new Map(stopIds.map((id, i) => [id, i]));
  const stopNumberOf = new Int32Array(stopIdList.length).fill(-1);
  stopIdList.forEach((id, i) => {
    stopNumberOf[i] = stopNumber.get(id) ?? -1;
  });
  log(`${String(stopIds.length)} stops, numbering ${numbering}`);

  const translations = await loadTranslations(file('translations.txt'));
  const en = (hebrew: string): string | undefined =>
    hebrew === '' ? undefined : translations.get(translationKey(hebrew.trim()));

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
  let nameEn = 0;
  let cityEn = 0;
  let cities = 0;
  for (const s of stops) {
    const n = en(s.name);
    if (n !== undefined) {
      s.nameEn = n;
      nameEn++;
    }
    const c = en(s.city);
    if (s.city !== '') cities++;
    if (c !== undefined) {
      s.cityEn = c;
      cityEn++;
    }
  }
  log(
    `English names: ${String(nameEn)}/${String(stops.length)} stops, ` +
      `${String(cityEn)}/${String(cities)} stops with a city`,
  );

  const agencies: MetaAgency[] = [];
  await streamCsv(file('agency.txt'), ['agency_id', 'agency_name'], (f, ix) => {
    const name = f[ix[1] ?? 0] ?? '';
    const id = f[ix[0] ?? 0] ?? '';
    const nameEn = AGENCY_EN.get(id) ?? en(name);
    agencies.push({ id, name, ...(nameEn ? { nameEn } : {}) });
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
      const longName = f[ix[3] ?? 0] ?? '';
      const type = Number(f[ix[4] ?? 0]);
      const longNameEn = routeNameEn(longName, type, en);
      routeRows.set(id, {
        shortName: f[ix[2] ?? 0] ?? '',
        longName,
        ...(longNameEn ? { longNameEn } : {}),
        agency,
        type,
      });
    },
  );
  const routeIds = [...usedRouteIds].sort(compareStopIds);
  const routeNumber = new Map(routeIds.map((id, i) => [id, i]));
  const routeNumberOf = new Int32Array(routeList.length).fill(-1);
  routeList.forEach((id, i) => {
    routeNumberOf[i] = routeNumber.get(id) ?? -1;
  });
  const routes = routeIds.map((id) => {
    const r = routeRows.get(id);
    if (!r) throw new Error(`route ${id} is used by a trip but missing from routes.txt`);
    return r;
  });
  const trainRoutes = routes.filter((r) => r.type === 2);
  log(
    `${String(routes.length)} routes (${String(routes.filter((r) => r.longNameEn).length)} with an ` +
      `English name; trains ${String(trainRoutes.filter((r) => r.longNameEn).length)}/` +
      `${String(trainRoutes.length)}), ${String(agencies.length)} agencies ` +
      `(${String(agencies.filter((a) => a.nameEn).length)} with an English name)`,
  );

  const meta: Meta = { version: 1, numbering, stops, routes, agencies };
  const stopLat = stops.map((s) => s.lat);
  const stopLon = stops.map((s) => s.lon);

  // 6. Route shapes: one polyline per consecutive stop pair (shapes.ts), for all days at once.
  const shapeJobs = new Map<string, { shape: string; stops: number[]; weight: number }>();
  let tripDaysWithShape = 0;
  let tripDaysWithoutShape = 0;
  const shapeIds = new Set<string>();
  for (const t of usable) {
    const id = tripShape[t] ?? '';
    if (id !== '') shapeIds.add(id);
  }
  const shapeLines = await loadShapes(file('shapes.txt'), shapeIds);
  for (const t of usable) {
    let days = 0;
    for (let m = tripMask[t] ?? 0; m; m &= m - 1) days++;
    const id = tripShape[t] ?? '';
    if (!shapeLines.has(id)) {
      tripDaysWithoutShape += days;
      continue;
    }
    tripDaysWithShape += days;
    const seq: number[] = [];
    for (let i = first[t] ?? 0; i < (first[t + 1] ?? 0); i++)
      seq.push(stopNumberOf[evStopA[order[i] ?? 0] ?? 0] ?? 0);
    const key = `${id}|${seq.join('.')}`;
    const job = shapeJobs.get(key);
    if (job) job.weight += days;
    else shapeJobs.set(key, { shape: id, stops: seq, weight: days });
  }
  const collector = new PairCollector(stopLat, stopLon);
  // Sorted keys: the collector's result doesn't depend on the order, but its ties are by text.
  for (const key of [...shapeJobs.keys()].sort()) {
    const job = shapeJobs.get(key);
    const line = job ? shapeLines.get(job.shape) : undefined;
    if (job && line) collector.add(line, job.stops, job.weight);
  }
  shapeLines.clear();
  const { pairs, stats: pairStats } = collector.finish();
  await mkdir(outDir, { recursive: true });
  const shapesRaw = encodeShapes(numbering, stopLat.map(quantize), stopLon.map(quantize), pairs);
  const shapesServed = gz(shapesRaw);
  await writeFile(join(outDir, SHAPES_FILE_NAME), shapesServed);
  const shapesFile = await describeFile(SHAPES_FILE_NAME, shapesServed);
  const shapes = decodeShapes(shapesRaw);
  log(
    `shapes: ${String(pairStats.jobs)} (shape, stop sequence) matched, ` +
      `trip-days with a shape ${String(tripDaysWithShape)}, without ${String(tripDaysWithoutShape)}; ` +
      `stops matched ${String(pairStats.stopsMatched)}, too far ${String(pairStats.stopsUnmatched)} ` +
      `(stop to shape: median ${pairStats.medianStopMeters.toFixed(1)} m, p95 ${pairStats.p95StopMeters.toFixed(1)} m); ` +
      `${String(pairStats.pairs)} stop pairs (${String(pairStats.contestedPairs)} with more than one line, ` +
      `${String(pairStats.detours)} detours dropped), ${(shapesServed.length / 1e6).toFixed(2)} MB gzip`,
  );
  const shapeDays: TimetableResult['shapeStats']['days'] = [];
  let trainPatterns = 0;
  let trainFullyShaped = 0;

  // 7. One timetable per day.
  const days: Manifest['days'] = [];
  const stopDepartures = new Float64Array(stops.length);
  for (const [d, iso] of dates.entries()) {
    const inputs: TripInput[] = [];
    for (const t of usable) {
      if (!((tripMask[t] ?? 0) & (1 << d))) continue;
      const lo = first[t] ?? 0;
      const n = (first[t + 1] ?? 0) - lo;
      const stops = new Array<number>(n);
      const times = new Array<number>(n);
      const flags = new Array<number>(n);
      for (let i = 0; i < n; i++) {
        const e = order[lo + i] ?? 0;
        stops[i] = stopNumberOf[evStopA[e] ?? 0] ?? 0;
        times[i] = (evSecA[e] ?? 0) / 60;
        flags[i] = evFlagA[e] ?? 0;
      }
      inputs.push({ route: routeNumberOf[tripRoute[t] ?? 0] ?? 0, stops, times, flags });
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
    {
      // How many of the day's patterns the shapes draw: every stop pair, some, or none.
      const P = tt.patternStopStart.length - 1;
      let full = 0;
      let part = 0;
      for (let p = 0; p < P; p++) {
        const lo = tt.patternStopStart[p] ?? 0;
        const hi = tt.patternStopStart[p + 1] ?? 0;
        let found = 0;
        for (let i = lo; i + 1 < hi; i++)
          if (findPair(shapes, tt.patternStops[i] ?? 0, tt.patternStops[i + 1] ?? 0) >= 0) found++;
        if (found === hi - lo - 1) full++;
        else if (found > 0) part++;
        if (routes[tt.tripRoute[tt.patternTripStart[p] ?? 0] ?? 0]?.type === 2) {
          trainPatterns++;
          if (found === hi - lo - 1) trainFullyShaped++;
        }
      }
      shapeDays.push({ date: iso, patterns: P, fullyShaped: full, partlyShaped: part });
    }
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
    shapes: shapesFile,
  };
  const shapeStats = {
    ...pairStats,
    tripDaysWithShape,
    tripDaysWithoutShape,
    bytes: shapesServed.length,
    days: shapeDays,
    trainPatterns,
    trainFullyShaped,
  };
  const full = shapeDays.reduce((n, d) => n + d.fullyShaped, 0);
  const part = shapeDays.reduce((n, d) => n + d.partlyShaped, 0);
  const all = shapeDays.reduce((n, d) => n + d.patterns, 0);
  log(
    `shapes over the days: ${String(full)}/${String(all)} patterns drawn along shapes ` +
      `(${((100 * full) / all).toFixed(1)}%), ${String(part)} partly; ` +
      `trains ${String(trainFullyShaped)}/${String(trainPatterns)}`,
  );
  return { outDir, meta, manifest, stopDepartures, shapeStats };
}
