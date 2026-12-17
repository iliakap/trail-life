/* eslint-disable @typescript-eslint/no-non-null-assertion -- dev script over typed arrays */
// Dev: time a search on built data and compare the ways of applying the transport limit.
// usage: node app/scripts/search-bench.ts [YYYY-MM-DD] [lat,lon] [--oracle]
//   (defaults: the manifest's second day; Azrieli, Tel Aviv; home by 23:00, as the app). Data: TRAIL_DATA_DIR or dist/data.
import {
  backward,
  chooseJourneys,
  dayEnd,
  formatTime,
  forward,
  ORIGIN_RADIUS_M,
  searchHikes,
  searchRuns,
  stopsNear,
  scanSections,
  UNREACHED_BACKWARD,
  UNREACHED_FORWARD,
  type SearchParams,
  type TransportLimitMode,
} from '@trail-transit/shared';
import { dataDir, loadSearchContext, readManifest } from './node-data.ts';

const dir = dataDir();
const manifest = readManifest(dir);
if (!manifest) throw new Error(`no data in ${dir}`);
const args = process.argv.slice(2).filter((a) => !a.startsWith('--'));
const date = args[0] ?? manifest.days[1]?.date ?? manifest.days[0]?.date ?? '';
const [lat = 32.0745, lon = 34.792] = (args[1] ?? '').split(',').filter(Boolean).map(Number);
let t = performance.now();
const ctx = loadSearchContext(dir, manifest, date);
console.log(`loaded ${date} in ${(performance.now() - t).toFixed(0)} ms`);

const params: SearchParams = {
  date,
  origin: { lat, lon },
  earliestDeparture: 8 * 60,
  maxTransportMinutes: 120,
  hikeMinutes: { min: 180, max: 360 },
  homeBy: 23 * 60, // the app's default (DEFAULT_HOME_BY in src/ui/SearchForm.tsx)
};
const modes: TransportLimitMode[] = ['best', 'anyRides', 'tightened', 'extraRuns'];
for (const mode of modes) {
  // reuse: false, else every repeat would reuse the first one's RAPTOR runs.
  const opts = { transportLimit: mode, reuse: false };
  searchHikes(ctx, params, opts); // warm up
  const runs: number[] = [];
  let r = searchHikes(ctx, params, opts);
  for (let i = 0; i < 5; i++) {
    t = performance.now();
    r = searchHikes(ctx, params, opts);
    runs.push(performance.now() - t);
  }
  runs.sort((a, b) => a - b);
  const tm = r.timings;
  console.log(
    `${mode.padEnd(9)}: ${String(r.feasibleSections).padStart(5)} feasible sections on ` +
      `${String(r.feasiblePieces).padStart(3)} pieces, ${String(r.hits.length)} shown, ` +
      `${String(r.hits.filter((h) => h.lastBusWarning).length)} with the last-bus warning; ` +
      `median ${runs[2]?.toFixed(0) ?? '?'} ms (raptor ${tm.raptor.toFixed(0)}, choose ${tm.choose.toFixed(0)}, ` +
      `sections ${tm.sections.toFixed(1)}, results ${tm.results.toFixed(1)})`,
  );
}

// Panning the results map: the same search with only the area changed reuses the RAPTOR runs.
// (The first area with no results also makes the relaxations' scans: one forward, one backward
// run and the scans, kept for the next empty area.)
const areas = {
  north: { south: 32.5, west: 34.8, north: 33.3, east: 35.7 },
  jerusalem: { south: 31.6, west: 34.9, north: 31.9, east: 35.3 },
  eilat: { south: 29, west: 34, north: 30, east: 35 },
};
t = performance.now();
searchHikes(ctx, params);
console.log(`\narea: full search ${(performance.now() - t).toFixed(0)} ms, then reruns:`);
for (let rep = 0; rep < 2; rep++)
  for (const [name, area] of [...Object.entries(areas), ['country', undefined] as const]) {
    t = performance.now();
    const r = searchHikes(ctx, area ? { ...params, area } : params);
    console.log(
      `  ${name.padEnd(10)} ${(performance.now() - t).toFixed(1).padStart(6)} ms, ` +
        `${String(r.hits.length).padStart(2)} results, reused ${String(r.timings.reused)}` +
        (r.relaxations ? `, relaxations ${r.relaxations.map((x) => x.trails).join('/')}` : ''),
    );
  }

// An earlier "home by" should never find more.
const sweep = [null, 24, 23, 22, 21, 20, 19, 18, 17, 16].map((h) => {
  const anyTime: SearchParams = { ...params };
  delete anyTime.homeBy;
  const r = searchHikes(ctx, h === null ? anyTime : { ...params, homeBy: h * 60 });
  return `${h === null ? 'none' : `${String(h)}:00`} ${String(r.feasibleSections)}/${String(r.feasiblePieces)}`;
});
console.log(`home by (sections/pieces): ${sweep.join(', ')}`);
// Without a transport limit, for scale.
const free = searchHikes(ctx, { ...params, maxTransportMinutes: 100000 });
console.log(
  `no limit : ${String(free.feasibleSections).padStart(5)} feasible sections on ${String(free.feasiblePieces).padStart(3)} pieces`,
);

const r = searchHikes(ctx, params);
console.log(
  `\nTop 10 (${date}, ${String(r.originStops)} origin stops, home by ${formatTime(r.homeBy)}, ` +
    `${String(r.hits.length)} results, ${String(r.hits.filter((h) => h.lastBusWarning).length)} with the last-bus warning):`,
);
r.hits.slice(0, 10).forEach((h, i) => {
  const generated = h.nameEn !== undefined ? h.nameEnGenerated : h.nameGenerated;
  const name = `${h.nameEn ?? h.name}${generated ? ' (generated)' : ''}`;
  console.log(
    `${String(i + 1).padStart(2)}. ${name}: ${(h.trailM / 1000).toFixed(1)} km, +${String(h.climbM)} m, ` +
      `hike ${(h.hikeMinutes / 60).toFixed(1)} h; leave ${formatTime(h.leaveHome)}, trail ${formatTime(h.trailStart)}, ` +
      `last ride ${formatTime(h.lastRideHome)}, home ${formatTime(h.homeArrival)}, margin ${String(Math.round(h.margin))} min` +
      `${h.lastBusWarning ? ' [LAST BUS]' : ''}; out ${h.linesOut.join(' → ') || 'walk'} (${String(Math.round(h.travelOutMinutes))} min), ` +
      `back ${h.linesBack.join(' → ') || 'walk'} (${String(Math.round(h.travelBackMinutes))} min); score ${h.score.toFixed(3)}`,
  );
});

// Oracles for the transport limit (--oracle): the tightened per-ride-count choice repeated for
// several departures (forward) and deadlines (backward), per stop the best time over all runs.
// The full one tries every departure 08:00, 08:10, … 14:00 and every deadline from the day's
// end down to 14:00 in 10-minute steps.
if (process.argv.includes('--oracle')) {
  const { index: ix, trails: prep } = ctx;
  const near = stopsNear(ix, lat, lon, ORIGIN_RADIUS_M);
  const originWalk = new Int32Array(ix.tt.stopCount);
  for (const n of near) originWalk[n.stop] = n.minutes;
  const S = ix.tt.stopCount;
  const limit = params.maxTransportMinutes;
  const steps = (from: number, to: number, step: number) => {
    const out: number[] = [];
    for (let d = from; step > 0 ? d <= to : d >= to; d += step) out.push(d);
    return out;
  };
  const oracle = (label: string, departures: number[], deadlines: number[]) => {
    const fT = new Int32Array(S).fill(UNREACHED_FORWARD);
    const bT = new Int32Array(S).fill(UNREACHED_BACKWARD);
    const t1 = performance.now();
    for (const d of departures) {
      const seeds = near.map((n) => ({
        stop: n.stop,
        time: d + n.minutes,
        walkMinutes: n.minutes,
      }));
      const r = forward(ix, seeds);
      const c = chooseJourneys(ix, r, prep.accessStops, originWalk, limit, 'tightened');
      for (const s of prep.accessStops) if (c.time[s]! < fT[s]!) fT[s] = c.time[s]!;
    }
    for (const d of deadlines) {
      const seeds = near.map((n) => ({
        stop: n.stop,
        time: d - n.minutes,
        walkMinutes: n.minutes,
      }));
      const r = backward(ix, seeds);
      const c = chooseJourneys(ix, r, prep.accessStops, originWalk, limit, 'tightened');
      for (const s of prep.accessStops) if (c.time[s]! > bT[s]!) bT[s] = c.time[s]!;
    }
    // Counts only: the scores (home times) don't matter here.
    const scan = scanSections(
      prep,
      { time: fT, home: fT },
      { time: bT, home: bT },
      params.hikeMinutes.min,
      params.hikeMinutes.max,
    );
    const n = scan.feasible;
    const pieces = new Set<number>();
    scan.fromIdx.forEach((f, i) => {
      if (f >= 0) pieces.add(prep.secPiece[i]!);
    });
    console.log(
      `${label.padEnd(40)}: ${String(n).padStart(5)} feasible sections on ${String(pieces.size).padStart(3)} pieces ` +
        `(${(performance.now() - t1).toFixed(0)} ms)`,
    );
  };
  const d0 = params.earliestDeparture;
  const end = dayEnd(ix.tt);
  console.log('');
  oracle('one run each way (= tightened)', [d0], [end]);
  oracle('full forward, one backward', steps(d0, 14 * 60, 10), [end]);
  oracle('one forward, full backward', [d0], steps(end, 14 * 60, -10));
  oracle('full both ways (oracle)', steps(d0, 14 * 60, 10), steps(end, 14 * 60, -10));
  const runs = searchRuns(params, end, 'extraRuns');
  oracle(
    `as searched (deadlines ${runs.deadlines.map(formatTime).join(', ')})`,
    runs.departures,
    runs.deadlines,
  );
}
