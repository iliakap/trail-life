// Dev-only evaluation of the trail build against the spike (TECH_DESIGN §7), step 3 DoD:
//   1. counts for all relations and for the spike's own relation set (its Overpass dump);
//   2. feasible 3–6 h sections from Azrieli, Tel Aviv on the spike's 2026-12-15 timetable,
//      leave 08:00, home by 23:00, using the shared RAPTOR and sectionTiming();
//   3. what MAX_STOPS_PER_ACCESS costs: the same search with uncapped access points.
// usage: node build/src/trails/dev/evaluate.ts [spike out dir] [spike hiking.json]
//   (defaults: <cache>/out and <cache>/osm/hiking.json; cache from TRAIL_CACHE_DIR)
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  backward,
  buildIndex,
  checkTrails,
  forward,
  formatTime,
  sectionTiming,
  stopsNear,
  type SectionTiming,
  type Trails,
} from '@trail-transit/shared';
import { assembleTrails, type AssembleResult } from '../assemble.ts';
import { loadTrailInputs, trailFileSizes } from '../index.ts';
import { cacheDir as defaultCacheDir } from '../../cache.ts';
import { readSpikeData } from './spike-data.ts';

const cacheDir = defaultCacheDir();
const spikeDir = process.argv[2] ?? join(cacheDir, 'out');
const spikeOsm = process.argv[3] ?? join(cacheDir, 'osm', 'hiking.json');
const t0 = performance.now();
const log = (msg: string) => {
  console.log(`[${((performance.now() - t0) / 1000).toFixed(1)}s] ${msg}`);
};

const { tt, meta } = readSpikeData(spikeDir);
const { osm, dem } = await loadTrailInputs({ cacheDir, log });
const stopsIn = { numbering: meta.numbering, stops: meta.stops };

const summary = (label: string, r: AssembleResult) => {
  const s = r.stats;
  log(
    `${label}: ${String(s.relations)} relations, ${s.relationKm.toFixed(0)} km; ${String(s.relationsOneLine)} join into one line; ` +
      `${String(s.breaks)} breaks; ${(100 * s.longestLineShare).toFixed(0)}% of length in the longest line; ` +
      `${String(s.piecesMin1km)} pieces ≥ 1 km; ${String(s.piecesWith2Access)} with ≥ 2 access points; ` +
      `${String(s.accessPoints)} access points; ${String(s.sections)} sections ` +
      `(<3 h ${String(s.sectionsUnder3h)}, 3–6 h ${String(s.sections3to6h)}, >6 h ${String(s.sectionsOver6h)}); ` +
      `shipped ${String(s.shipped.pieces)} pieces, ${String(s.shipped.accessPoints)} access points`,
  );
};

const all = assembleTrails(osm.relations, stopsIn, dem);
summary('all relations', all);
log(
  `checkTrails: ${JSON.stringify(checkTrails(all.trails))}; sizes ${JSON.stringify(trailFileSizes(all.trails))}`,
);
if (existsSync(spikeOsm)) {
  const spikeIds = new Set(
    (JSON.parse(readFileSync(spikeOsm, 'utf8')) as { elements: { id: number }[] }).elements.map(
      (e) => e.id,
    ),
  );
  summary(
    "spike's relations only",
    assembleTrails(
      osm.relations.filter((r) => spikeIds.has(r.id)),
      stopsIn,
      dem,
    ),
  );
}

// 2. RAPTOR from Azrieli.
const ix = buildIndex(tt);
const near = stopsNear(ix, 32.0745, 34.792, 1000);
const out = forward(
  ix,
  near.map((n) => ({ stop: n.stop, time: 8 * 60 + n.minutes, walkMinutes: n.minutes })),
);
const back = backward(
  ix,
  near.map((n) => ({ stop: n.stop, time: 23 * 60 - n.minutes, walkMinutes: n.minutes })),
);

type Hit = { section: number; timing: SectionTiming };
function feasible(trails: Trails): Hit[] {
  const hits: Hit[] = [];
  trails.sections.forEach((s, i) => {
    const timing = sectionTiming(trails, s, out.best, back.best);
    if (!timing || timing.margin < 0) return;
    if (timing.hikeMinutes < 180 || timing.hikeMinutes > 360) return;
    hits.push({ section: i, timing });
  });
  return hits;
}
const pieceOf = (trails: Trails, h: Hit) =>
  trails.accessPoints[trails.sections[h.section]?.from ?? 0]?.piece ?? -1;

const t1 = performance.now();
const hits = feasible(all.trails);
const pieces = new Set(hits.map((h) => pieceOf(all.trails, h)));
log(
  `feasible 3–6 h hikes from Azrieli (leave 08:00, home 23:00): ${String(hits.length)} sections on ${String(pieces.size)} pieces ` +
    `(checked ${String(all.trails.sections.length)} sections in ${(performance.now() - t1).toFixed(0)} ms)`,
);

const stopLabel = (s: number) => `${meta.stops[s]?.name ?? '?'} (${meta.stops[s]?.city ?? '?'})`;
const describe = (trails: Trails, h: Hit) => {
  const s = trails.sections[h.section];
  const piece = trails.pieces[pieceOf(trails, h)];
  if (!s || !piece) return '?';
  const t = h.timing;
  const name = `${piece.nameEn ?? piece.name}${piece.nameGenerated ? ' (generated)' : ''} [rel ${String(piece.relationId)}]`;
  return (
    `${name}: ${(s.trailM / 1000).toFixed(1)} km trail + ${((t.walkFromM + t.walkToM) / 1000).toFixed(1)} km walks, +${String(s.climbM)} m, ` +
    `${(t.hikeMinutes / 60).toFixed(1)} h; arrive ${formatTime(t.arriveStop)} at ${stopLabel(t.fromStop)}, ` +
    `last ride ${formatTime(t.leaveStop)} from ${stopLabel(t.toStop)}, margin ${formatTime(Math.round(t.margin))}`
  );
};
// Best section per piece by hiking time / travel time, like the spike's ranking.
const bestPerPiece = new Map<number, Hit>();
const score = (h: Hit) =>
  h.timing.hikeMinutes / (h.timing.arriveStop - 8 * 60 + (23 * 60 - h.timing.leaveStop));
for (const h of hits) {
  const p = pieceOf(all.trails, h);
  const cur = bestPerPiece.get(p);
  if (!cur || score(h) > score(cur)) bestPerPiece.set(p, h);
}
const ranked = [...bestPerPiece.values()].sort((a, b) => score(b) - score(a));
console.log('\nTop 12 pieces (best section each):');
for (const h of ranked.slice(0, 12)) console.log(`- ${describe(all.trails, h)}`);
const wanted = [
  /Jerusalem Trail|שביל ירושלים/,
  /Haifa Wadis|ואדיות/,
  /כסלון|Kisalon/,
  /Sanhedrin|סנהדרין/,
  /Megiddo|מגידו/,
  /Sea Trail|שביל הים/,
];
console.log('\nNamed examples:');
for (const re of wanted) {
  const h = ranked.find((x) => {
    const p = all.trails.pieces[pieceOf(all.trails, x)];
    return p !== undefined && (re.test(p.name) || re.test(p.nameEn ?? ''));
  });
  console.log(`- ${String(re)}: ${h ? describe(all.trails, h) : 'not found'}`);
}

// 3. The access cap.
const uncapped = assembleTrails(osm.relations, stopsIn, dem, { maxStopsPerAccess: Infinity });
const s = all.stats;
log(
  `cap: ${String(s.accessPointsCapped)} of ${String(s.shipped.accessPoints)} shipped access points have more than 10 stops in reach; ` +
    `${String(s.stopsDropped)} stop entries dropped; most stops in reach of one point: ${String(s.maxStopsInReach)}`,
);
// Departures per stop on the day (boarding allowed), as a measure of service.
const departures = new Uint32Array(tt.stopCount);
const routesAt = Array.from({ length: tt.stopCount }, () => new Set<number>());
for (let p = 0; p + 1 < tt.patternStopStart.length; p++) {
  const a = tt.patternStopStart[p] ?? 0;
  const b = tt.patternStopStart[p + 1] ?? 0;
  const trips = (tt.patternTripStart[p + 1] ?? 0) - (tt.patternTripStart[p] ?? 0);
  const route = tt.tripRoute[tt.patternTripStart[p] ?? 0] ?? 0;
  for (let i = a; i < b - 1; i++) {
    if (((tt.patternStopFlags[i] ?? 0) & 1) !== 0) continue; // NO_PICKUP
    const stop = tt.patternStops[i] ?? 0;
    departures[stop] = (departures[stop] ?? 0) + trips;
    routesAt[stop]?.add(route);
  }
}
let capped = 0;
let droppedBetter = 0;
let droppedOnlyWell = 0;
let droppedNewRoutes = 0;
const WELL = 50; // departures a day
all.trails.accessPoints.forEach((a, i) => {
  const dropped = all.droppedStops[i] ?? [];
  if (dropped.length === 0) return;
  capped++;
  const keptMax = Math.max(...a.stops.map((x) => departures[x.stop] ?? 0));
  const dropMax = Math.max(...dropped.map((x) => departures[x.stop] ?? 0));
  if (dropMax > keptMax) droppedBetter++;
  if (dropMax >= WELL && keptMax < WELL) droppedOnlyWell++;
  const keptRoutes = new Set(a.stops.flatMap((x) => [...(routesAt[x.stop] ?? [])]));
  if (dropped.some((x) => [...(routesAt[x.stop] ?? [])].some((r) => !keptRoutes.has(r))))
    droppedNewRoutes++;
});
log(
  `cap detail: of ${String(capped)} capped access points, a dropped stop has more departures than every kept one at ${String(droppedBetter)}; ` +
    `a dropped stop is well served (≥ ${String(WELL)} departures) while no kept one is at ${String(droppedOnlyWell)}; ` +
    `dropped stops add routes not served by the kept ones at ${String(droppedNewRoutes)}`,
);
const hitsUncapped = feasible(uncapped.trails);
const piecesUncapped = new Set(hitsUncapped.map((h) => pieceOf(uncapped.trails, h)));
const marginGain: number[] = [];
const capMargins = new Map(hits.map((h) => [h.section, h.timing.margin]));
for (const h of hitsUncapped) {
  const m = capMargins.get(h.section);
  if (m !== undefined) marginGain.push(h.timing.margin - m);
}
const improved = marginGain.filter((g) => g > 0.5);
log(
  `uncapped: ${String(hitsUncapped.length)} feasible sections on ${String(piecesUncapped.size)} pieces ` +
    `(capped: ${String(hits.length)} on ${String(pieces.size)}); the margin improves on ${String(improved.length)} sections, ` +
    `median gain ${improved.sort((a, b) => a - b)[Math.floor(improved.length / 2)]?.toFixed(0) ?? '-'} min`,
);
