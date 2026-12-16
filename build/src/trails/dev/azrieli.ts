// Dev-only: feasible hikes from Azrieli, Tel Aviv on a built day file, with access points that
// keep the nearest 10 stops vs. the nearest 5 plus the 5 best served (access.ts chooseStops).
// Leave 08:00, home by 23:00, hiking 3–6 h; shared forward/backward RAPTOR + sectionTiming().
// usage: node build/src/trails/dev/azrieli.ts [data dir] [YYYY-MM-DD]
//   (defaults: TRAIL_DATA_DIR or <repo>/dist/data, and the manifest's second day)
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import {
  backward,
  buildIndex,
  checkTrails,
  decodeManifest,
  decodeMeta,
  decodeTimetable,
  forward,
  formatTime,
  MANIFEST_FILE_NAME,
  sectionTiming,
  stopsNear,
  type SectionTiming,
  type Trails,
} from '@trail-transit/shared';
import { cacheDir, log, resolveUserPath, testDataDir } from '../../cache.ts';
import { assembleTrails } from '../assemble.ts';
import { addBoardableDepartures } from '../departures.ts';
import { loadTrailInputs } from '../index.ts';

const dir = process.argv[2] ? resolveUserPath(process.argv[2]) : testDataDir();
const read = (p: string) => readFileSync(join(dir, p));
const manifest = decodeManifest(read(MANIFEST_FILE_NAME));
const meta = decodeMeta(gunzipSync(read(manifest.meta.path)));
const date = process.argv[3] ?? manifest.days[1]?.date ?? manifest.days[0]?.date ?? '';
const departures = new Float64Array(meta.stops.length);
let tt;
for (const d of manifest.days) {
  const day = decodeTimetable(gunzipSync(read(d.file.path)));
  addBoardableDepartures(day, departures);
  if (d.date === date) tt = day;
}
if (!tt) throw new Error(`no day ${date} in ${dir}`);

const { osm, dem } = await loadTrailInputs({ cacheDir: cacheDir(), log });
const stopsIn = { numbering: meta.numbering, stops: meta.stops };
const nearest = assembleTrails(osm.relations, stopsIn, dem).trails;
const byService = assembleTrails(osm.relations, stopsIn, dem, {
  stopDepartures: departures,
}).trails;
for (const t of [nearest, byService]) if (checkTrails(t).length > 0) throw new Error('checkTrails');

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
const pieceOf = (t: Trails, h: Hit) =>
  t.accessPoints[t.sections[h.section]?.from ?? 0]?.piece ?? -1;
/** Does the section cross a loop's seam: does it pass the point where the loop starts again? */
function crossesSeam(t: Trails, h: Hit): boolean {
  const s = t.sections[h.section];
  const a = t.accessPoints[s?.from ?? 0];
  const b = t.accessPoints[s?.to ?? 0];
  const p = t.pieces[a?.piece ?? 0]?.points;
  if (!s || !a || !b || !p) return false;
  const lo = Math.min(a.point, b.point);
  const hi = Math.max(a.point, b.point);
  for (let i = 1; i < p.lat.length; i++)
    if (p.lat[i] === p.lat[0] && p.lon[i] === p.lon[0]) return lo < i && i < hi;
  return false;
}
const stopLabel = (s: number) => `${meta.stops[s]?.name ?? '?'} (${meta.stops[s]?.city ?? '?'})`;
function describe(t: Trails, h: Hit): string {
  const s = t.sections[h.section];
  const piece = t.pieces[pieceOf(t, h)];
  if (!s || !piece) return '?';
  const x = h.timing;
  return (
    `${piece.nameEn ?? piece.name}${piece.nameGenerated ? ' (generated)' : ''} [rel ${String(piece.relationId)}]` +
    `${crossesSeam(t, h) ? ' [across the loop start]' : ''}: ${(s.trailM / 1000).toFixed(1)} km + ` +
    `${((x.walkFromM + x.walkToM) / 1000).toFixed(1)} km walks, +${String(s.climbM)} m, ${(x.hikeMinutes / 60).toFixed(1)} h; ` +
    `arrive ${formatTime(x.arriveStop)} at ${stopLabel(x.fromStop)}, leave ${formatTime(x.leaveStop)} from ` +
    `${stopLabel(x.toStop)}, margin ${String(Math.round(x.margin))} min`
  );
}

const score = (h: Hit) =>
  h.timing.hikeMinutes / (h.timing.arriveStop - 8 * 60 + (23 * 60 - h.timing.leaveStop));
for (const [label, t] of [
  ['nearest 10', nearest],
  ['nearest 5 + 5 best served', byService],
] as const) {
  const t1 = performance.now();
  const hits = feasible(t);
  const pieces = new Set(hits.map((h) => pieceOf(t, h)));
  const seam = hits.filter((h) => crossesSeam(t, h));
  log(
    `${label} (${date}): ${String(hits.length)} feasible sections on ${String(pieces.size)} pieces; ` +
      `${String(seam.length)} cross a loop's start, on ${String(new Set(seam.map((h) => pieceOf(t, h))).size)} pieces ` +
      `[${String(t.sections.length)} sections checked in ${(performance.now() - t1).toFixed(0)} ms]`,
  );
  const best = new Map<number, Hit>();
  for (const h of hits) {
    const p = pieceOf(t, h);
    const cur = best.get(p);
    if (!cur || score(h) > score(cur)) best.set(p, h);
  }
  const ranked = [...best.values()].sort((a, b) => score(b) - score(a));
  for (const h of ranked.slice(0, 5)) console.log(`  - ${describe(t, h)}`);
  for (const re of [/Haifa Wadis|ואדיות/, /Jerusalem Trail|שביל ירושלים/]) {
    const own = hits.filter((h) => {
      const p = t.pieces[pieceOf(t, h)];
      return p !== undefined && (re.test(p.name) || re.test(p.nameEn ?? ''));
    });
    const across = own.filter((h) => crossesSeam(t, h));
    console.log(
      `  ${String(re)}: ${String(own.length)} feasible sections, ${String(across.length)} across the loop start` +
        (across[0] ? `; e.g. ${describe(t, across[0])}` : ''),
    );
  }
}

// Same access points and sections in both (only the stops differ), so sections pair up by index.
const before = new Map(feasible(nearest).map((h) => [h.section, h.timing.margin]));
const after = new Map(feasible(byService).map((h) => [h.section, h.timing.margin]));
let better = 0;
let worse = 0;
for (const [i, m] of after) {
  const b = before.get(i);
  if (b !== undefined && m > b + 0.5) better++;
  if (b !== undefined && m < b - 0.5) worse++;
}
const gained = [...after.keys()].filter((i) => !before.has(i)).length;
const lost = [...before.keys()].filter((i) => !after.has(i)).length;
log(
  `by service vs nearest: ${String(gained)} sections become feasible, ${String(lost)} stop being; ` +
    `of the rest the margin is better on ${String(better)} and worse on ${String(worse)}`,
);
