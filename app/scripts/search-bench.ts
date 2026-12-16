/* eslint-disable @typescript-eslint/no-non-null-assertion -- dev script over typed arrays */
// Dev: time a search on built data and compare the ways of applying the transport limit.
// usage: node app/scripts/search-bench.ts [YYYY-MM-DD] [lat,lon] [--oracle]
//   (defaults: the manifest's second day; Azrieli, Tel Aviv). Data: TRAIL_DATA_DIR or dist/data.
import {
  backward,
  bestAccessStops,
  chooseJourneys,
  dayEnd,
  formatTime,
  forward,
  ORIGIN_RADIUS_M,
  searchHikes,
  stopsNear,
  timeSections,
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
};
const modes: TransportLimitMode[] = ['best', 'anyRides', 'tightened', 'extraRuns'];
for (const mode of modes) {
  searchHikes(ctx, params, { transportLimit: mode }); // warm up
  const runs: number[] = [];
  let r = searchHikes(ctx, params, { transportLimit: mode });
  for (let i = 0; i < 5; i++) {
    t = performance.now();
    r = searchHikes(ctx, params, { transportLimit: mode });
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
    const best = bestAccessStops(prep, fT, bT);
    const { hike, margin } = timeSections(prep, best, fT, bT);
    let n = 0;
    const pieces = new Set<number>();
    hike.forEach((h, i) => {
      if (h >= params.hikeMinutes.min && h <= params.hikeMinutes.max && margin[i]! >= 0) {
        n++;
        pieces.add(prep.secPiece[i]!);
      }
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
  oracle('forward +0/30/60/90, backward end', steps(d0, d0 + 90, 30), [end]);
  oracle(
    'forward +0/60/120, backward end/-2h/-4h',
    steps(d0, d0 + 120, 60),
    steps(end, end - 240, -120),
  );
  oracle(
    'forward +0/30/60/90/120, backward 6 hourly',
    steps(d0, d0 + 120, 30),
    steps(end, end - 300, -60),
  );
  oracle('one fwd, back end,24,22,20,18', [d0], [end, 1440, 1320, 1200, 1080]);
  oracle('one fwd, back end,25,23,21,19,17', [d0], [end, 1500, 1380, 1260, 1140, 1020]);
  oracle(
    'one fwd, back end,24,23,22,21,20,19,18',
    [d0],
    [end, 1440, 1380, 1320, 1260, 1200, 1140, 1080],
  );
  oracle('one fwd, back end,23,21,19', [d0], [end, 1380, 1260, 1140]);
  oracle('one fwd, back end,22,19', [d0], [end, 1320, 1140]);
  oracle('one fwd, back end, 2-hourly to 14', [d0], [end, ...steps(1440, 840, -120)]);
  oracle('one fwd, back end, hourly to 14', [d0], [end, ...steps(1440, 840, -60)]);
  oracle('fwd +0/60, back end,23,21,19', [d0, d0 + 60], [end, 1380, 1260, 1140]);
}
