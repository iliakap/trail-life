// Build one day's timetable from the Ministry of Transport GTFS feed.
// usage: node build-day.ts <gtfs dir> <YYYYMMDD> <out dir>
import { createReadStream, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { gzipSync, brotliCompressSync } from "node:zlib";
import { encode, NO_DROPOFF, NO_PICKUP, type Timetable } from "./format.ts";

const [gtfsDir, date, outDir] = process.argv.slice(2);
if (!gtfsDir || !/^\d{8}$/.test(date ?? "") || !outDir) {
  console.error("usage: node build-day.ts <gtfs dir> <YYYYMMDD> <out dir>");
  process.exit(1);
}
const t0 = performance.now();
const log = (msg: string) => console.log(`[${((performance.now() - t0) / 1000).toFixed(1)}s] ${msg}`);

// Plain CSV split: the MOT feed has no quoted fields containing commas in the columns we use.
function readCsv(file: string): { header: Map<string, number>; rows: string[][] } {
  const lines = readFileSync(`${gtfsDir}/${file}`, "utf8").replace(/^﻿/, "").split(/\r?\n/);
  const header = new Map(lines[0].split(",").map((h, i) => [h, i] as [string, number]));
  const rows = lines.slice(1).filter((l) => l.length > 0).map((l) => l.split(","));
  return { header, rows };
}

// 1. Services running on the date.
const dayCols = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const y = +date.slice(0, 4), m = +date.slice(4, 6), d = +date.slice(6, 8);
const weekday = dayCols[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
const cal = readCsv("calendar.txt");
const active = new Set<string>();
for (const r of cal.rows) {
  const g = (c: string) => r[cal.header.get(c)!];
  if (g(weekday) === "1" && g("start_date") <= date && date <= g("end_date")) active.add(g("service_id"));
}
log(`${weekday} ${date}: ${active.size} active services`);

// 2. Routes and active trips.
const routesCsv = readCsv("routes.txt");
const routeIndex = new Map<string, number>();
const routes: { name: string; agency: string; type: number; longName: string }[] = [];
const tripsCsv = readCsv("trips.txt");
const tripIndex = new Map<string, number>(); // GTFS trip_id -> our trip number
const tripRouteRaw: number[] = [];
{
  const rh = routesCsv.header;
  const routeRows = new Map(routesCsv.rows.map((r) => [r[rh.get("route_id")!], r]));
  const th = tripsCsv.header;
  for (const r of tripsCsv.rows) {
    if (!active.has(r[th.get("service_id")!])) continue;
    const routeId = r[th.get("route_id")!];
    let ri = routeIndex.get(routeId);
    if (ri === undefined) {
      const rr = routeRows.get(routeId)!;
      ri = routes.length;
      routeIndex.set(routeId, ri);
      routes.push({
        name: rr[rh.get("route_short_name")!],
        agency: rr[rh.get("agency_id")!],
        type: +rr[rh.get("route_type")!],
        longName: rr[rh.get("route_long_name")!],
      });
    }
    tripIndex.set(r[th.get("trip_id")!], tripRouteRaw.length);
    tripRouteRaw.push(ri);
  }
}
log(`${tripRouteRaw.length} trips on ${routes.length} routes`);

// 3. Stops.
const stopsCsv = readCsv("stops.txt");
const stopIdToRow = new Map<string, number>();
stopsCsv.rows.forEach((r, i) => stopIdToRow.set(r[stopsCsv.header.get("stop_id")!], i));

// 4. Stream stop_times, keeping only active trips.
type Raw = { stop: number[]; seq: number[]; arr: number[]; dep: number[]; flags: number[] };
const tripStops: Raw[] = tripRouteRaw.map(() => ({ stop: [], seq: [], arr: [], dep: [], flags: [] }));
let arrNeDep = 0, events = 0;
{
  const rl = createInterface({ input: createReadStream(`${gtfsDir}/stop_times.txt`) });
  let header: Map<string, number> | null = null;
  const secs = (s: string) => {
    const [h, mi, se] = s.split(":");
    return +h * 3600 + +mi * 60 + +se;
  };
  let cTrip = 0, cArr = 0, cDep = 0, cStop = 0, cSeq = 0, cPu = 0, cDo = 0;
  for await (const line of rl) {
    if (!header) {
      header = new Map(line.replace(/^﻿/, "").split(",").map((h, i) => [h, i] as [string, number]));
      [cTrip, cArr, cDep, cStop, cSeq, cPu, cDo] = ["trip_id", "arrival_time", "departure_time", "stop_id", "stop_sequence", "pickup_type", "drop_off_type"].map((c) => header!.get(c)!);
      continue;
    }
    const f = line.split(",");
    const ti = tripIndex.get(f[cTrip]);
    if (ti === undefined) continue;
    const t = tripStops[ti];
    const a = secs(f[cArr]), dp = secs(f[cDep]);
    if (a !== dp) arrNeDep++;
    events++;
    t.stop.push(stopIdToRow.get(f[cStop])!);
    t.seq.push(+f[cSeq]);
    t.arr.push(a);
    t.dep.push(dp);
    t.flags.push((f[cPu] === "1" ? NO_PICKUP : 0) | (f[cDo] === "1" ? NO_DROPOFF : 0));
  }
}
log(`${events} stop events (${arrNeDep} with arrival != departure)`);

// 5. Group trips into patterns; split any pattern where trips overtake each other.
// One time per stop: departure rounded to the minute (arrival == departure almost everywhere).
const patternsByKey = new Map<string, number[]>();
for (let ti = 0; ti < tripStops.length; ti++) {
  const t = tripStops[ti];
  const order = t.seq.map((_, i) => i).sort((a, b) => t.seq[a] - t.seq[b]);
  for (const k of ["stop", "seq", "arr", "dep", "flags"] as const) t[k] = order.map((i) => t[k][i]);
  if (t.stop.length < 2) continue;
  const key = t.stop.join(".") + "|" + t.flags.join("");
  (patternsByKey.get(key) ?? patternsByKey.set(key, []).get(key)!).push(ti);
}
const minuteOf = (ti: number, i: number) => Math.round(tripStops[ti].dep[i] / 60);
const patterns: number[][] = [];
for (const trips of patternsByKey.values()) {
  trips.sort((a, b) => minuteOf(a, 0) - minuteOf(b, 0));
  const groups: number[][] = [];
  for (const ti of trips) {
    const n = tripStops[ti].stop.length;
    const g = groups.find((g) => {
      const last = g[g.length - 1];
      for (let i = 0; i < n; i++) if (minuteOf(last, i) > minuteOf(ti, i)) return false;
      return true;
    });
    if (g) g.push(ti);
    else groups.push([ti]);
  }
  patterns.push(...groups);
}
log(`${patternsByKey.size} stop sequences -> ${patterns.length} FIFO patterns`);

// 6. Renumber to only the stops in use.
const usedStops = new Map<number, number>();
for (const p of patterns) for (const s of tripStops[p[0]].stop) if (!usedStops.has(s)) usedStops.set(s, usedStops.size);
const stopRows = [...usedStops.keys()];

// 7. Flatten.
const nTrips = patterns.reduce((n, p) => n + p.length, 0);
const nPatternStops = patterns.reduce((n, p) => n + tripStops[p[0]].stop.length, 0);
const nTimes = patterns.reduce((n, p) => n + p.length * tripStops[p[0]].stop.length, 0);
const sh = stopsCsv.header;
const tt: Timetable = {
  stopCount: stopRows.length,
  stopLat: Float32Array.from(stopRows, (r) => +stopsCsv.rows[r][sh.get("stop_lat")!]),
  stopLon: Float32Array.from(stopRows, (r) => +stopsCsv.rows[r][sh.get("stop_lon")!]),
  patternStopStart: new Uint32Array(patterns.length + 1),
  patternStops: new Uint32Array(nPatternStops),
  patternStopFlags: new Uint8Array(nPatternStops),
  patternTripStart: new Uint32Array(patterns.length + 1),
  tripTimeStart: new Uint32Array(nTrips),
  tripRoute: new Uint32Array(nTrips),
  times: new Uint16Array(nTimes),
};
let ps = 0, tr = 0, tm = 0;
patterns.forEach((p, pi) => {
  const first = tripStops[p[0]];
  tt.patternStopStart[pi] = ps;
  tt.patternTripStart[pi] = tr;
  first.stop.forEach((s, i) => {
    tt.patternStops[ps] = usedStops.get(s)!;
    tt.patternStopFlags[ps++] = first.flags[i];
  });
  for (const ti of p) {
    tt.tripTimeStart[tr] = tm;
    tt.tripRoute[tr++] = tripRouteRaw[ti];
    for (let i = 0; i < first.stop.length; i++) tt.times[tm++] = minuteOf(ti, i);
  }
});
tt.patternStopStart[patterns.length] = ps;
tt.patternTripStart[patterns.length] = tr;

// 8. Write the binary timetable and the metadata (names), and report sizes.
mkdirSync(outDir, { recursive: true });
const bin = encode(tt);
const city = (desc: string) => desc.match(/עיר: ([^ ]+(?: [^ ]+)*?) רציף/)?.[1] ?? "";
const meta = {
  date,
  stops: stopRows.map((r) => {
    const row = stopsCsv.rows[r];
    return { code: row[sh.get("stop_code")!], name: row[sh.get("stop_name")!], city: city(row[sh.get("stop_desc")!]) };
  }),
  routes,
};
const metaBytes = Buffer.from(JSON.stringify(meta));
writeFileSync(`${outDir}/${date}.bin`, bin);
writeFileSync(`${outDir}/${date}.meta.json`, metaBytes);
const kb = (n: number) => `${(n / 1024 / 1024).toFixed(2)} MB`;
for (const [name, b] of [["timetable", bin], ["metadata", metaBytes]] as const) {
  console.log(`${name.padEnd(10)} raw ${kb(b.length)}  gzip ${kb(gzipSync(b, { level: 9 }).length)}  brotli ${kb(brotliCompressSync(b).length)}`);
}
log(`${tt.stopCount} stops, ${patterns.length} patterns, ${nTrips} trips, ${nTimes} times`);
