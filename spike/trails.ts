// Trail spike: OSM hiking relations -> continuous chains -> sections between transit access
// points -> Naismith hiking time -> feasibility against RAPTOR from an origin.
// usage: node trails.ts <osm hiking.json> <dem dir> <timetable out dir> <YYYYMMDD>
import { openSync, readFileSync, readSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { decode } from "./format.ts";
import { backward, buildIndex, forward, metres, stopsNear, UNREACHED_BWD, UNREACHED_FWD } from "./raptor.ts";

const [osmFile, demDir, ttDir, date] = process.argv.slice(2);
const t0 = performance.now();
const log = (msg: string) => console.log(`[${((performance.now() - t0) / 1000).toFixed(1)}s] ${msg}`);

const MAX_ACCESS_WALK_M = 2000; // walking distance, counted as hiking
const DETOUR = 1.3; // straight line -> walking distance
const STEP_M = 50; // resampling step along trails
const MIN_SECTION_M = 3000, MAX_SECTION_M = 25000;
const MIN_ACCESS_SPACING_M = 500;

// ---------- 1. Chains from relations ----------
type Pt = { lat: number; lon: number };
type Rel = { id: number; tags: Record<string, string>; members: { type: string; role: string; geometry?: Pt[] }[] };
const osm = JSON.parse(readFileSync(osmFile, "utf8")) as { elements: Rel[] };
const rels = osm.elements.filter((e) => (e as { type?: string }).type === "relation");

type Chain = { rel: Rel; pts: Pt[] };
const chains: Chain[] = [];
let relsOneChain = 0, totalKm = 0, inLargestKm = 0, gapsCount = 0;
const lenOf = (pts: Pt[]) => pts.slice(1).reduce((a, p, i) => a + metres(pts[i].lat, pts[i].lon, p.lat, p.lon), 0);
const JOIN_M = 30;
for (const rel of rels) {
  const ways = rel.members.filter((m) => m.type === "way" && m.geometry && m.geometry.length > 1).map((m) => m.geometry!);
  const used = new Uint8Array(ways.length);
  const relChains: Pt[][] = [];
  for (let i = 0; i < ways.length; i++) {
    if (used[i]) continue;
    used[i] = 1;
    let pts = ways[i].slice();
    for (let grew = true; grew; ) {
      grew = false;
      const head = pts[0], tail = pts[pts.length - 1];
      for (let j = 0; j < ways.length; j++) {
        if (used[j]) continue;
        const w = ways[j], a = w[0], b = w[w.length - 1];
        const near = (p: Pt, q: Pt) => metres(p.lat, p.lon, q.lat, q.lon) < JOIN_M;
        if (near(tail, a)) pts = pts.concat(w.slice(1));
        else if (near(tail, b)) pts = pts.concat(w.slice(0, -1).reverse());
        else if (near(head, b)) pts = w.slice(0, -1).concat(pts);
        else if (near(head, a)) pts = w.slice(1).reverse().concat(pts);
        else continue;
        used[j] = 1;
        grew = true;
      }
    }
    relChains.push(pts);
  }
  const lens = relChains.map(lenOf);
  const total = lens.reduce((a, b) => a + b, 0);
  totalKm += total / 1000;
  inLargestKm += Math.max(0, ...lens) / 1000;
  if (relChains.length === 1) relsOneChain++;
  gapsCount += Math.max(0, relChains.length - 1);
  relChains.forEach((pts, i) => { if (lens[i] >= 1000) chains.push({ rel, pts }); });
}
log(`${rels.length} relations, ${totalKm.toFixed(0)} km; ${relsOneChain} assemble into one piece; ${(100 * inLargestKm / totalKm).toFixed(0)}% of length is in each relation's longest piece; ${gapsCount} breaks; ${chains.length} pieces >= 1 km`);

// ---------- 2. Elevation (SRTM 1 arc-second .hgt tiles) ----------
const tiles = new Map<string, Int16Array | null>();
function tile(la: number, lo: number): Int16Array | null {
  const k = `N${la}E${String(lo).padStart(3, "0")}`;
  if (!tiles.has(k)) {
    try {
      const fd = openSync(`${demDir}/${k}.hgt`, "r");
      const buf = Buffer.alloc(3601 * 3601 * 2);
      readSync(fd, buf, 0, buf.length, 0);
      const a = new Int16Array(3601 * 3601);
      for (let i = 0; i < a.length; i++) a[i] = buf.readInt16BE(i * 2);
      tiles.set(k, a);
    } catch { tiles.set(k, null); }
  }
  return tiles.get(k)!;
}
function elevation(lat: number, lon: number): number {
  const la = Math.floor(lat), lo = Math.floor(lon);
  const t = tile(la, lo);
  if (!t) return NaN;
  const y = (la + 1 - lat) * 3600, x = (lon - lo) * 3600;
  const y0 = Math.min(3599, Math.floor(y)), x0 = Math.min(3599, Math.floor(x)), fy = y - y0, fx = x - x0;
  const v = (r: number, c: number) => t[r * 3601 + c];
  return (v(y0, x0) * (1 - fx) + v(y0, x0 + 1) * fx) * (1 - fy) + (v(y0 + 1, x0) * (1 - fx) + v(y0 + 1, x0 + 1) * fx) * fy;
}

// ---------- 3. Resample chains; cumulative distance, elevation, climb in both directions ----------
type Sampled = { chain: Chain; lat: Float64Array; lon: Float64Array; dist: Float64Array; upFwd: Float64Array; upBwd: Float64Array };
function resample(c: Chain): Sampled {
  const lat: number[] = [c.pts[0].lat], lon: number[] = [c.pts[0].lon], dist: number[] = [0];
  let carry = 0, d = 0;
  for (let i = 1; i < c.pts.length; i++) {
    const a = c.pts[i - 1], b = c.pts[i];
    const seg = metres(a.lat, a.lon, b.lat, b.lon);
    let pos = STEP_M - carry;
    while (pos <= seg) {
      const f = pos / seg;
      lat.push(a.lat + (b.lat - a.lat) * f); lon.push(a.lon + (b.lon - a.lon) * f); dist.push(d + pos);
      pos += STEP_M;
    }
    carry = seg - (pos - STEP_M);
    d += seg;
  }
  const last = c.pts[c.pts.length - 1];
  lat.push(last.lat); lon.push(last.lon); dist.push(d);
  const ele = lat.map((la, i) => elevation(la, lon[i]));
  // cumulative climb with 5 m hysteresis to suppress DEM noise
  const climb = (order: number[]) => {
    const out = new Float64Array(order.length);
    let ref = ele[order[0]], up = 0;
    order.forEach((idx, k) => {
      const e = ele[idx];
      if (e - ref >= 5) { up += e - ref; ref = e; }
      else if (ref - e >= 5) ref = e;
      out[k] = up;
    });
    return out;
  };
  const idx = ele.map((_, i) => i);
  const upFwd = climb(idx);
  const upBwdRev = climb(idx.slice().reverse()); // climb walking from the end backwards
  const upBwd = new Float64Array(ele.length);
  for (let i = 0; i < ele.length; i++) upBwd[i] = upBwdRev[ele.length - 1 - i];
  return { chain: c, lat: Float64Array.from(lat), lon: Float64Array.from(lon), dist: Float64Array.from(dist), upFwd, upBwd };
}
const sampled = chains.map(resample);
log(`resampled every ${STEP_M} m with elevation (${tiles.size} tiles)`);

// ---------- 4. Access points: for each stop near a chain, the chain point closest to it ----------
const bin = readFileSync(`${ttDir}/${date}.bin`);
const tt = decode(new Uint8Array(bin.buffer, bin.byteOffset, bin.byteLength));
const ix = buildIndex(tt);
const straightLimit = MAX_ACCESS_WALK_M / DETOUR;
type Access = { pos: number; stop: number; walkM: number };
const accessByChain: Access[][] = sampled.map((s) => {
  const bestPerStop = new Map<number, Access>();
  for (let i = 0; i < s.lat.length; i += 2) { // every 100 m is plenty for proximity
    for (const n of stopsNear(ix, s.lat[i], s.lon[i], straightLimit)) {
      const m = metres(s.lat[i], s.lon[i], tt.stopLat[n.stop], tt.stopLon[n.stop]) * DETOUR;
      const cur = bestPerStop.get(n.stop);
      if (!cur || m < cur.walkM) bestPerStop.set(n.stop, { pos: i, stop: n.stop, walkM: m });
    }
  }
  // thin out: walking along the chain, keep the best-placed stop within each 500 m stretch,
  // but remember all stops there (any of them can be used to board)
  const all = [...bestPerStop.values()].sort((a, b) => a.pos - b.pos);
  const kept: Access[] = [];
  for (const a of all) {
    const last = kept[kept.length - 1];
    if (last && s.dist[a.pos] - s.dist[last.pos] < MIN_ACCESS_SPACING_M) {
      if (a.walkM < last.walkM) kept[kept.length - 1] = a;
    } else kept.push(a);
  }
  return kept;
});
const withAccess = accessByChain.filter((a) => a.length >= 2).length;
log(`${withAccess}/${sampled.length} pieces have >= 2 access points; ${accessByChain.reduce((n, a) => n + a.length, 0)} access points total`);

// ---------- 5. Sections ----------
type Section = { chain: number; from: Access; to: Access; trailM: number; climbM: number; totalM: number; minutes: number };
const naismith = (m: number, climb: number) => (m / 1000) * 15 + climb / 10; // 4 km/h + 1 min / 10 m
const sections: Section[] = [];
accessByChain.forEach((acc, ci) => {
  const s = sampled[ci];
  for (let i = 0; i < acc.length; i++)
    for (let j = i + 1; j < acc.length; j++) {
      const trailM = s.dist[acc[j].pos] - s.dist[acc[i].pos];
      if (trailM < MIN_SECTION_M) continue;
      if (trailM > MAX_SECTION_M) break;
      for (const [from, to, up] of [
        [acc[i], acc[j], s.upFwd[acc[j].pos] - s.upFwd[acc[i].pos]],
        [acc[j], acc[i], s.upBwd[acc[i].pos] - s.upBwd[acc[j].pos]],
      ] as const) {
        const totalM = trailM + from.walkM + to.walkM;
        sections.push({ chain: ci, from, to, trailM, climbM: up, totalM, minutes: naismith(totalM, up) });
      }
    }
});
const hist = [2, 3, 4, 5, 6, 8, 10].map((h, i, arr) => {
  const lo = i === 0 ? 0 : arr[i - 1] * 60;
  return `${i === 0 ? "<" : `${arr[i - 1]}-`}${h}h: ${sections.filter((x) => x.minutes >= lo && x.minutes < h * 60).length}`;
});
log(`${sections.length} directed sections (${MIN_SECTION_M / 1000}-${MAX_SECTION_M / 1000} km of trail). Hiking time: ${hist.join(", ")}`);

// geometry size if shipped: chains as delta-encoded 1e-5 degree ints, gzipped
{
  const ints: number[] = [];
  for (const s of sampled) {
    let pla = 0, plo = 0;
    for (let i = 0; i < s.lat.length; i += 2) {
      const la = Math.round(s.lat[i] * 1e5), lo = Math.round(s.lon[i] * 1e5);
      ints.push(la - pla, lo - plo); pla = la; plo = lo;
    }
  }
  const raw = Buffer.from(Int32Array.from(ints).buffer);
  log(`trail geometry at 100 m resolution: raw ${(raw.length / 1e6).toFixed(2)} MB, gzip ${(gzipSync(raw, { level: 9 }).length / 1e6).toFixed(2)} MB`);
}

// ---------- 6. Feasibility from Tel Aviv, leave 08:00, home by 23:00, hike 3-6 h ----------
const home = { lat: 32.0745, lon: 34.7918 };
const near = stopsNear(ix, home.lat, home.lon, 1000);
const out = forward(ix, near.map((n) => ({ stop: n.stop, time: 8 * 60 + n.minutes })));
const back = backward(ix, near.map((n) => ({ stop: n.stop, time: 23 * 60 - n.minutes })));
const t1 = performance.now();
type Option = Section & { start: number; end: number; travelOut: number; travelBack: number; margin: number };
const options: Option[] = [];
for (const s of sections) {
  if (s.minutes < 180 || s.minutes > 360) continue;
  const arrive = out.best[s.from.stop], leave = back.best[s.to.stop];
  if (arrive === UNREACHED_FWD || leave === UNREACHED_BWD) continue;
  const margin = leave - (arrive + s.minutes);
  if (margin < 0) continue;
  options.push({ ...s, start: arrive, end: leave, travelOut: arrive - 8 * 60, travelBack: 23 * 60 - leave, margin });
}
log(`evaluated ${sections.length} sections in ${(performance.now() - t1).toFixed(0)} ms: ${options.length} feasible 3-6 h hikes from Tel Aviv (leave 08:00, home 23:00)`);

// rank: one result per chain, best hiking-to-travel ratio
const hhmm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(Math.round(m) % 60).padStart(2, "0")}`;
const meta = JSON.parse(readFileSync(`${ttDir}/${date}.meta.json`, "utf8")) as { stops: { name: string; city: string }[] };
const label = (r: Rel) => r.tags["name:en"] ?? r.tags.name ?? `unnamed ${r.tags["osmc:symbol"]?.split(":")[0] ?? r.tags.colour ?? "?"} trail${r.tags.ref ? ` #${r.tags.ref}` : ""}`;
const bestPerChain = new Map<number, Option>();
for (const o of options) {
  const cur = bestPerChain.get(o.chain);
  const score = (x: Option) => x.minutes / (x.travelOut + x.travelBack);
  if (!cur || score(o) > score(cur)) bestPerChain.set(o.chain, o);
}
const ranked = [...bestPerChain.values()].sort((a, b) => b.minutes / (b.travelOut + b.travelBack) - a.minutes / (a.travelOut + a.travelBack));
const named = ranked.filter((o) => o.chain >= 0 && (sampled[o.chain].chain.rel.tags.name || sampled[o.chain].chain.rel.tags["name:en"])).length;
console.log(`\n${ranked.length} distinct trail pieces reachable (${named} named). Top 15 by hiking time / travel time:`);
for (const o of ranked.slice(0, 15)) {
  const r = sampled[o.chain].chain.rel;
  console.log(`- ${label(r)}: ${(o.trailM / 1000).toFixed(1)} km trail + ${((o.from.walkM + o.to.walkM) / 1000).toFixed(1)} km to stops, +${o.climbM.toFixed(0)} m, ~${(o.minutes / 60).toFixed(1)} h hiking`);
  console.log(`    arrive ${hhmm(o.start)} at ${meta.stops[o.from.stop].name} (${meta.stops[o.from.stop].city}); last ride home ${hhmm(o.end)} from ${meta.stops[o.to.stop].name}; spare ${hhmm(o.margin)}; travel ${hhmm(o.travelOut)} out, ${hhmm(o.travelBack)} back`);
}
