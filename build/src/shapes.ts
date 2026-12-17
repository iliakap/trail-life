// Route shapes build (TECH_DESIGN §5.3): GTFS shapes.txt + the trips' stop sequences ->
// one polyline per consecutive stop pair -> shapes.bin.gz (format in shared/shapes.ts).
//
// For each distinct (shape_id, stop sequence) of the built days' trips:
//   1. match every stop to a point on the shape (matchStops): the candidates are the local
//      minima of the stop's distance to the shape within MAX_STOP_METERS, and a Viterbi pass
//      picks the sequence of candidates that never goes back along the shape with the least
//      total distance. That handles loop lines and a stop served twice (out and back along
//      one street): each visit takes the candidate in its own stretch of the shape.
//   2. cut the shape between consecutive matched stops, simplify it (Douglas–Peucker,
//      SIMPLIFY_METERS) and quantize it;
//   3. vote: each pair (a, b) gets the polyline of the most trips (trip-days, summed over the
//      built days); ties go to the smaller polyline by its text, so the output is deterministic.
// A pair whose cut is far longer than the straight line (DETOUR_LIMIT) is dropped as a bad match.
import {
  fastMeters,
  METERS_PER_DEG_LAT,
  METERS_PER_DEG_LON_EQUATOR,
  quantize,
  type ShapePairInput,
} from '@trail-transit/shared';
import { streamCsv } from './gtfs.ts';

/** A stop farther than this from its shape is not matched (its pairs are drawn straight). */
export const MAX_STOP_METERS = 150;
/** Douglas–Peucker tolerance. */
export const SIMPLIFY_METERS = 10;
/** A pair's polyline may be at most this many times the straight line (+ DETOUR_SLACK_METERS). */
const DETOUR_LIMIT = 4;
const DETOUR_SLACK_METERS = 1500;
/** At most this many candidate points per stop (the closest ones). */
const MAX_CANDIDATES = 8;

/** One shape: points in order (degrees). */
export type ShapeLine = { lat: Float64Array; lon: Float64Array };

/** Read the wanted shapes from shapes.txt, each sorted by shape_pt_sequence. */
export async function loadShapes(
  path: string,
  wanted: ReadonlySet<string>,
): Promise<Map<string, ShapeLine>> {
  const rows = new Map<string, number[]>(); // seq, lat, lon, seq, lat, lon, ...
  await streamCsv(
    path,
    ['shape_id', 'shape_pt_lat', 'shape_pt_lon', 'shape_pt_sequence'],
    (f, ix) => {
      const id = f[ix[0] ?? 0] ?? '';
      if (!wanted.has(id)) return;
      let r = rows.get(id);
      if (!r) {
        r = [];
        rows.set(id, r);
      }
      const lat = Number(f[ix[1] ?? 0]);
      const lon = Number(f[ix[2] ?? 0]);
      const seq = Number(f[ix[3] ?? 0]);
      if (!Number.isFinite(lat) || !Number.isFinite(lon) || !Number.isFinite(seq))
        throw new Error(`shapes.txt: shape ${id}: bad row`);
      r.push(seq, lat, lon);
    },
  );
  const out = new Map<string, ShapeLine>();
  for (const [id, r] of rows) {
    const n = r.length / 3;
    const order = Array.from({ length: n }, (_, i) => i);
    let sorted = true;
    for (let i = 1; i < n; i++) if ((r[3 * i] ?? 0) < (r[3 * i - 3] ?? 0)) sorted = false;
    if (!sorted) order.sort((x, y) => (r[3 * x] ?? 0) - (r[3 * y] ?? 0) || x - y);
    const lat = new Float64Array(n);
    const lon = new Float64Array(n);
    order.forEach((k, i) => {
      lat[i] = r[3 * k + 1] ?? NaN;
      lon[i] = r[3 * k + 2] ?? NaN;
    });
    out.set(id, { lat, lon });
    rows.set(id, []); // free as we go
  }
  return out;
}

/** Where a stop sits on a shape: on segment `seg` (points seg..seg+1) at fraction `t`. */
export type StopMatch = { seg: number; t: number; meters: number };

/** Local planar meters around a latitude (good to well under 1% over Israel's size). */
function projector(lat0: number) {
  const kx = METERS_PER_DEG_LON_EQUATOR * Math.cos(lat0 * (Math.PI / 180));
  return { kx, ky: METERS_PER_DEG_LAT };
}

/**
 * Match stops (in visiting order) to a shape. Returns one entry per stop: its place on the
 * shape, or null when no point of the shape is within MAX_STOP_METERS (or no order-keeping
 * choice includes it). The places never go back along the shape.
 */
export function matchStops(
  shape: ShapeLine,
  stopLat: readonly number[],
  stopLon: readonly number[],
  maxMeters = MAX_STOP_METERS,
): (StopMatch | null)[] {
  const n = shape.lat.length;
  const m = stopLat.length;
  const result: (StopMatch | null)[] = new Array<StopMatch | null>(m).fill(null);
  if (n < 2 || m === 0) return result;
  const { kx, ky } = projector(shape.lat[0] ?? 0);
  const lat0 = shape.lat[0] ?? 0;
  const lon0 = shape.lon[0] ?? 0;
  const xs = new Float64Array(n);
  const ys = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    xs[i] = ((shape.lon[i] ?? 0) - lon0) * kx;
    ys[i] = ((shape.lat[i] ?? 0) - lat0) * ky;
  }
  // Candidates per stop: local minima (over segments) of the distance, within maxMeters.
  type Cand = { pos: number; seg: number; t: number; d: number };
  const cands: Cand[][] = [];
  const segD = new Float64Array(n - 1);
  const segT = new Float64Array(n - 1);
  for (let s = 0; s < m; s++) {
    const px = ((stopLon[s] ?? 0) - lon0) * kx;
    const py = ((stopLat[s] ?? 0) - lat0) * ky;
    for (let k = 0; k < n - 1; k++) {
      const ax = xs[k] ?? 0;
      const ay = ys[k] ?? 0;
      const dx = (xs[k + 1] ?? 0) - ax;
      const dy = (ys[k + 1] ?? 0) - ay;
      const len2 = dx * dx + dy * dy;
      let t = len2 > 0 ? ((px - ax) * dx + (py - ay) * dy) / len2 : 0;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      const ex = ax + t * dx - px;
      const ey = ay + t * dy - py;
      segD[k] = Math.sqrt(ex * ex + ey * ey);
      segT[k] = t;
    }
    const list: Cand[] = [];
    for (let k = 0; k < n - 1; k++) {
      const d = segD[k] ?? Infinity;
      if (d > maxMeters) continue;
      // A local minimum: no neighbour strictly closer, and the first of a run of equals.
      if (k > 0 && (segD[k - 1] ?? Infinity) <= d) continue;
      let j = k + 1;
      while (j < n - 1 && segD[j] === d) j++;
      if (j < n - 1 && (segD[j] ?? Infinity) < d) continue;
      list.push({ pos: k + (segT[k] ?? 0), seg: k, t: segT[k] ?? 0, d });
    }
    list.sort((x, y) => x.d - y.d || x.pos - y.pos);
    cands.push(list.slice(0, MAX_CANDIDATES).sort((x, y) => x.pos - y.pos));
  }
  // Viterbi over (stop, candidate). A stop may be left unmatched at a cost (SKIP) higher than
  // any match, so the best path matches as many stops as it can, then has the least total
  // distance. A candidate follows one of the last LOOKBACK stops' candidates at or before it on
  // the shape, or starts a new chain (after a long unmatched stretch).
  const SKIP = maxMeters * 4;
  const LOOKBACK = 4;
  const cost: Float64Array[] = [];
  const backStop: Int32Array[] = [];
  const backCand: Int32Array[] = [];
  for (let s = 0; s < m; s++) {
    const cs = cands[s] ?? [];
    const c = new Float64Array(cs.length);
    const bs = new Int32Array(cs.length).fill(-1);
    const bc = new Int32Array(cs.length).fill(-1);
    cs.forEach((cand, j) => {
      let best = SKIP * s; // a new chain: every stop before is unmatched
      for (let q = s - 1; q >= Math.max(0, s - LOOKBACK); q--) {
        const pc = cands[q] ?? [];
        const qc = cost[q];
        pc.forEach((p, i) => {
          if (p.pos > cand.pos) return;
          const v = (qc?.[i] ?? Infinity) + SKIP * (s - q - 1);
          if (v < best) {
            best = v;
            bs[j] = q;
            bc[j] = i;
          }
        });
      }
      c[j] = best + cand.d;
    });
    cost.push(c);
    backStop.push(bs);
    backCand.push(bc);
  }
  // The cheapest end (every stop after it unmatched), then walk back.
  let endStop = -1;
  let endCand = -1;
  let best = SKIP * m;
  for (let s = 0; s < m; s++)
    cost[s]?.forEach((v, j) => {
      const total = v + SKIP * (m - 1 - s);
      if (total < best) {
        best = total;
        endStop = s;
        endCand = j;
      }
    });
  while (endStop >= 0) {
    const c = cands[endStop]?.[endCand];
    if (c) result[endStop] = { seg: c.seg, t: c.t, meters: c.d };
    const s = endStop;
    endStop = backStop[s]?.[endCand] ?? -1;
    endCand = backCand[s]?.[endCand] ?? -1;
  }
  return result;
}

/** Douglas–Peucker on planar points; returns the kept indices (always the first and last). */
export function simplify(
  xs: ArrayLike<number>,
  ys: ArrayLike<number>,
  tolerance: number,
): number[] {
  const n = xs.length;
  if (n <= 2) return Array.from({ length: n }, (_, i) => i);
  const keep = new Uint8Array(n);
  keep[0] = 1;
  keep[n - 1] = 1;
  const stack: [number, number][] = [[0, n - 1]];
  while (stack.length > 0) {
    const [lo, hi] = stack.pop() ?? [0, 0];
    const ax = xs[lo] ?? 0;
    const ay = ys[lo] ?? 0;
    const dx = (xs[hi] ?? 0) - ax;
    const dy = (ys[hi] ?? 0) - ay;
    const len2 = dx * dx + dy * dy;
    let far = -1;
    let farD = tolerance;
    for (let i = lo + 1; i < hi; i++) {
      const px = (xs[i] ?? 0) - ax;
      const py = (ys[i] ?? 0) - ay;
      let t = len2 > 0 ? (px * dx + py * dy) / len2 : 0;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      const d = Math.hypot(px - t * dx, py - t * dy);
      if (d > farD) {
        farD = d;
        far = i;
      }
    }
    if (far >= 0) {
      keep[far] = 1;
      stack.push([lo, far], [far, hi]);
    }
  }
  const out: number[] = [];
  keep.forEach((k, i) => {
    if (k) out.push(i);
  });
  return out;
}

/**
 * The shape between two matched places (from must not be after to), simplified and quantized
 * (1e-5° units). Null when it's an implausible detour for stops `straightMeters` apart.
 */
export function cutShape(
  shape: ShapeLine,
  from: StopMatch,
  to: StopMatch,
  straightMeters: number,
): { lat: number[]; lon: number[] } | null {
  const at = (m: StopMatch): [number, number] => {
    const k = m.seg;
    const la = shape.lat[k] ?? 0;
    const lo = shape.lon[k] ?? 0;
    return [la + ((shape.lat[k + 1] ?? la) - la) * m.t, lo + ((shape.lon[k + 1] ?? lo) - lo) * m.t];
  };
  const lat: number[] = [];
  const lon: number[] = [];
  const [la0, lo0] = at(from);
  lat.push(la0);
  lon.push(lo0);
  for (let k = from.seg + 1; k <= to.seg; k++) {
    lat.push(shape.lat[k] ?? NaN);
    lon.push(shape.lon[k] ?? NaN);
  }
  const [la1, lo1] = at(to);
  lat.push(la1);
  lon.push(lo1);
  let length = 0;
  for (let i = 1; i < lat.length; i++)
    length += fastMeters(lat[i - 1] ?? 0, lon[i - 1] ?? 0, lat[i] ?? 0, lon[i] ?? 0);
  if (length > straightMeters * DETOUR_LIMIT + DETOUR_SLACK_METERS) return null;
  const { kx, ky } = projector(la0);
  const keep = simplify(
    lon.map((x) => (x - lo0) * kx),
    lat.map((y) => (y - la0) * ky),
    SIMPLIFY_METERS,
  );
  const qLat: number[] = [];
  const qLon: number[] = [];
  for (const i of keep) {
    const y = quantize(lat[i] ?? 0);
    const x = quantize(lon[i] ?? 0);
    const n = qLat.length;
    if (n > 0 && qLat[n - 1] === y && qLon[n - 1] === x) continue;
    qLat.push(y);
    qLon.push(x);
  }
  if (qLat.length < 2) {
    // Both stops at the same spot of the shape: a two-point line keeps the format simple.
    qLat.push(qLat[0] ?? 0);
    qLon.push(qLon[0] ?? 0);
  }
  return { lat: qLat, lon: qLon };
}

export type ShapeStats = {
  /** Distinct (shape, stop sequence) combinations matched. */
  jobs: number;
  /** Trip-days with a shape_id that shapes.txt has / without one. */
  tripDaysWithShape: number;
  tripDaysWithoutShape: number;
  /** Stops matched to their shape (per job), and those too far from it. */
  stopsMatched: number;
  stopsUnmatched: number;
  /** Distance from a matched stop to its point on the shape, meters (over the jobs' stops). */
  medianStopMeters: number;
  p95StopMeters: number;
  /** Consecutive-stop cuts dropped as implausible detours. */
  detours: number;
  /** Distinct pairs, and pairs with more than one polyline candidate (the most trips won). */
  pairs: number;
  contestedPairs: number;
};

/**
 * Collects the polylines of consecutive stop pairs from matched trips and chooses one per
 * pair. Stops are the shared stop numbers; coordinates are meta's (degrees).
 */
export class PairCollector {
  readonly #stopLat: ArrayLike<number>;
  readonly #stopLon: ArrayLike<number>;
  readonly #stopCount: number;
  /** pair key -> polyline text -> {weight, points}. */
  readonly #pairs = new Map<
    number,
    Map<string, { weight: number; lat: number[]; lon: number[] }>
  >();
  readonly #stopMeters: number[] = [];
  stats = { jobs: 0, stopsMatched: 0, stopsUnmatched: 0, detours: 0 };

  constructor(stopLat: ArrayLike<number>, stopLon: ArrayLike<number>) {
    this.#stopLat = stopLat;
    this.#stopLon = stopLon;
    this.#stopCount = stopLat.length;
  }

  /** One distinct (shape, stop sequence), ridden on `weight` trip-days. */
  add(shape: ShapeLine, stops: readonly number[], weight: number): void {
    this.stats.jobs++;
    const lat = stops.map((s) => this.#stopLat[s] ?? NaN);
    const lon = stops.map((s) => this.#stopLon[s] ?? NaN);
    const matches = matchStops(shape, lat, lon);
    for (const mt of matches) {
      if (mt) {
        this.stats.stopsMatched++;
        this.#stopMeters.push(mt.meters);
      } else this.stats.stopsUnmatched++;
    }
    for (let i = 0; i + 1 < stops.length; i++) {
      const a = stops[i] ?? 0;
      const b = stops[i + 1] ?? 0;
      const ma = matches[i];
      const mb = matches[i + 1];
      if (a === b || !ma || !mb) continue;
      if (mb.seg + mb.t < ma.seg + ma.t) continue;
      const cut = cutShape(
        shape,
        ma,
        mb,
        fastMeters(lat[i] ?? 0, lon[i] ?? 0, lat[i + 1] ?? 0, lon[i + 1] ?? 0),
      );
      if (!cut) {
        this.stats.detours++;
        continue;
      }
      const key = a * this.#stopCount + b;
      let byLine = this.#pairs.get(key);
      if (!byLine) {
        byLine = new Map();
        this.#pairs.set(key, byLine);
      }
      const text = `${cut.lat.join(',')};${cut.lon.join(',')}`;
      const have = byLine.get(text);
      if (have) have.weight += weight;
      else byLine.set(text, { weight, ...cut });
    }
  }

  /** One polyline per pair (most weight, then the smaller text), and the stats. */
  finish(): {
    pairs: ShapePairInput[];
    stats: Omit<ShapeStats, 'tripDaysWithShape' | 'tripDaysWithoutShape'>;
  } {
    const pairs: ShapePairInput[] = [];
    let contested = 0;
    for (const [key, byLine] of this.#pairs) {
      if (byLine.size > 1) contested++;
      let bestText = '';
      let best: { weight: number; lat: number[]; lon: number[] } | undefined;
      for (const [text, c] of byLine)
        if (!best || c.weight > best.weight || (c.weight === best.weight && text < bestText)) {
          best = c;
          bestText = text;
        }
      if (!best) continue;
      pairs.push({
        a: Math.floor(key / this.#stopCount),
        b: key % this.#stopCount,
        lat: best.lat,
        lon: best.lon,
      });
    }
    pairs.sort((x, y) => x.a - y.a || x.b - y.b);
    const sorted = Float64Array.from(this.#stopMeters).sort();
    const q = (p: number) =>
      sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] ?? NaN;
    return {
      pairs,
      stats: {
        ...this.stats,
        medianStopMeters: q(0.5),
        p95StopMeters: q(0.95),
        pairs: pairs.length,
        contestedPairs: contested,
      },
    };
  }
}
