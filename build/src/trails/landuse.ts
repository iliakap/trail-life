// Built-up land and the nature score (TECH_DESIGN §6.4).
//
// natureShare of a section = the share of its trail length outside built-up land in OSM
// (osm.ts readTrailFeatures). A point is on built-up land (BuiltUpLand) when it is inside
// landuse=residential|commercial|industrial|retail of normal size, or inside a settlement
// `place` polygon or an oversized (> LARGE_LANDUSE_KM2) built-up land use polygon and not on
// green land there (forest, farmland, scrub, nature reserves, protected areas…; not
// leisure=park or landuse=grass): "green inside towns", decided 2026-12-17. Measured on the piece's 50 m sample
// points: each point stands for the ~50 m of trail after it, so a section from point lo to
// point hi counts points lo .. hi−1.
//
// BuiltUpIndex answers "is this point inside any of these areas?" with a grid of the areas'
// bounding boxes (cells of CELL_DEG) and, inside an area, the even-odd rule over its segments.
// Areas with many segments keep them in latitude bands of BAND_DEG, so a test only looks at the
// segments in its band.
import type { BuiltUpArea } from '../osm.ts';

/**
 * Built-up land use polygons larger than this are treated like place polygons: green land
 * inside them counts as nature. Some cities are tagged with one landuse=residential polygon
 * over the whole municipality, forests and valleys included (Jerusalem's is ~100 km²); a
 * real residential area is far smaller.
 */
export const LARGE_LANDUSE_KM2 = 5;

const KM_PER_DEG_LAT = 111.2;

/**
 * An area's size in km², estimated by testing a SAMPLE × SAMPLE grid over its bounding box
 * (good to a few percent for the large areas this is used on).
 */
export function areaKm2(area: BuiltUpArea, sample = 40): number {
  const box = areaBox(area);
  const kmLat = (box.maxLat - box.minLat) * KM_PER_DEG_LAT;
  const midLat = (box.minLat + box.maxLat) / 2;
  const kmLon = (box.maxLon - box.minLon) * KM_PER_DEG_LAT * Math.cos((midLat * Math.PI) / 180);
  const boxKm2 = kmLat * kmLon;
  if (!(boxKm2 > 0)) return 0;
  const index = new BuiltUpIndex([area]);
  let inside = 0;
  for (let i = 0; i < sample; i++)
    for (let j = 0; j < sample; j++)
      if (
        index.contains(
          box.minLat + ((i + 0.5) / sample) * (box.maxLat - box.minLat),
          box.minLon + ((j + 0.5) / sample) * (box.maxLon - box.minLon),
        )
      )
        inside++;
  return (boxKm2 * inside) / (sample * sample);
}

function areaBox(area: BuiltUpArea) {
  let minLat = Infinity;
  let maxLat = -Infinity;
  let minLon = Infinity;
  let maxLon = -Infinity;
  for (const r of area.rings)
    for (let i = 0; i + 1 < r.length; i += 2) {
      minLat = Math.min(minLat, r[i] ?? 0);
      maxLat = Math.max(maxLat, r[i] ?? 0);
      minLon = Math.min(minLon, r[i + 1] ?? 0);
      maxLon = Math.max(maxLon, r[i + 1] ?? 0);
    }
  return { minLat, maxLat, minLon, maxLon };
}

/** Is a built-up land use area oversized (over `largeKm2`, LARGE_LANDUSE_KM2 by default)? */
export function isOversized(area: BuiltUpArea, largeKm2 = LARGE_LANDUSE_KM2): boolean {
  // Cheap test first: an area can't be larger than its bounding box.
  const box = areaBox(area);
  const boxKm2 =
    (box.maxLat - box.minLat) *
    KM_PER_DEG_LAT *
    (box.maxLon - box.minLon) *
    KM_PER_DEG_LAT *
    Math.cos((((box.minLat + box.maxLat) / 2) * Math.PI) / 180);
  return boxKm2 > largeKm2 && areaKm2(area) > largeKm2;
}

/**
 * Built-up land: normal-sized built-up land use, or a place polygon or oversized built-up land
 * use polygon away from green land.
 */
export class BuiltUpLand {
  private readonly landuse: BuiltUpIndex;
  private readonly place: BuiltUpIndex;
  private readonly green: BuiltUpIndex;
  /** How many built-up land use areas were oversized (treated like place polygons). */
  readonly oversized: number;

  constructor(
    features: { builtUp: readonly BuiltUpArea[]; green: readonly BuiltUpArea[] },
    largeKm2 = LARGE_LANDUSE_KM2,
  ) {
    // Areas without a kind (hand-made tests) count as built-up land use.
    const landuse: BuiltUpArea[] = [];
    const place: BuiltUpArea[] = [];
    let oversized = 0;
    for (const a of features.builtUp) {
      if (a.kind === 'place') place.push(a);
      else if (isOversized(a, largeKm2)) {
        place.push(a);
        oversized++;
      } else landuse.push(a);
    }
    this.landuse = new BuiltUpIndex(landuse);
    this.place = new BuiltUpIndex(place);
    this.green = new BuiltUpIndex(features.green);
    this.oversized = oversized;
  }

  contains(lat: number, lon: number): boolean {
    if (this.landuse.contains(lat, lon)) return true;
    return this.place.contains(lat, lon) && !this.green.contains(lat, lon);
  }
}

const CELL_DEG = 0.01;
const BAND_DEG = 0.002;
/** Areas with more segments than this get latitude bands. */
const BAND_MIN_SEGMENTS = 32;

type Area = {
  minLat: number;
  maxLat: number;
  minLon: number;
  maxLon: number;
  /** Segments, flat [lat1, lon1, lat2, lon2, …]. */
  seg: Float64Array;
  /** Banded areas: segment indexes per band, from minLat in steps of BAND_DEG. */
  bands?: Uint32Array[];
};

export class BuiltUpIndex {
  private readonly areas: Area[] = [];
  private readonly grid = new Map<number, number[]>();

  constructor(areas: readonly BuiltUpArea[]) {
    for (const a of areas) {
      const segs: number[] = [];
      let minLat = Infinity;
      let maxLat = -Infinity;
      let minLon = Infinity;
      let maxLon = -Infinity;
      for (const ring of a.rings) {
        for (let i = 0; i + 3 < ring.length; i += 2) {
          segs.push(ring[i] ?? 0, ring[i + 1] ?? 0, ring[i + 2] ?? 0, ring[i + 3] ?? 0);
        }
        for (let i = 0; i + 1 < ring.length; i += 2) {
          const la = ring[i] ?? 0;
          const lo = ring[i + 1] ?? 0;
          if (la < minLat) minLat = la;
          if (la > maxLat) maxLat = la;
          if (lo < minLon) minLon = lo;
          if (lo > maxLon) maxLon = lo;
        }
      }
      if (segs.length === 0) continue;
      const area: Area = { minLat, maxLat, minLon, maxLon, seg: Float64Array.from(segs) };
      const n = segs.length / 4;
      if (n > BAND_MIN_SEGMENTS) {
        const nb = Math.floor((maxLat - minLat) / BAND_DEG) + 1;
        const lists: number[][] = Array.from({ length: nb }, () => []);
        for (let s = 0; s < n; s++) {
          const a1 = area.seg[4 * s] ?? 0;
          const a2 = area.seg[4 * s + 2] ?? 0;
          const b0 = Math.floor((Math.min(a1, a2) - minLat) / BAND_DEG);
          const b1 = Math.floor((Math.max(a1, a2) - minLat) / BAND_DEG);
          for (let b = b0; b <= b1; b++) lists[b]?.push(s);
        }
        area.bands = lists.map((l) => Uint32Array.from(l));
      }
      const id = this.areas.length;
      this.areas.push(area);
      for (let i = Math.floor(minLat / CELL_DEG); i <= Math.floor(maxLat / CELL_DEG); i++)
        for (let j = Math.floor(minLon / CELL_DEG); j <= Math.floor(maxLon / CELL_DEG); j++) {
          const key = cellKey(i, j);
          const list = this.grid.get(key);
          if (list) list.push(id);
          else this.grid.set(key, [id]);
        }
    }
  }

  get size(): number {
    return this.areas.length;
  }

  /** Is the point inside any built-up area? */
  contains(lat: number, lon: number): boolean {
    const ids = this.grid.get(cellKey(Math.floor(lat / CELL_DEG), Math.floor(lon / CELL_DEG)));
    if (!ids) return false;
    for (const id of ids) {
      const a = this.areas[id];
      if (!a || lat < a.minLat || lat > a.maxLat || lon < a.minLon || lon > a.maxLon) continue;
      if (insideArea(a, lat, lon)) return true;
    }
    return false;
  }
}

const cellKey = (i: number, j: number) => i * 100_000 + j;

/** Even-odd rule: a ray from the point towards +lon crosses the area's segments an odd number of times. */
function insideArea(a: Area, lat: number, lon: number): boolean {
  const seg = a.seg;
  let inside = false;
  const test = (s: number) => {
    const y1 = seg[4 * s] ?? 0;
    const x1 = seg[4 * s + 1] ?? 0;
    const y2 = seg[4 * s + 2] ?? 0;
    const x2 = seg[4 * s + 3] ?? 0;
    if (y1 > lat !== y2 > lat && lon < x1 + ((lat - y1) / (y2 - y1)) * (x2 - x1)) inside = !inside;
  };
  if (a.bands) {
    const list = a.bands[Math.floor((lat - a.minLat) / BAND_DEG)];
    if (list) for (const s of list) test(s);
  } else {
    for (let s = 0; s < seg.length / 4; s++) test(s);
  }
  return inside;
}

/**
 * Prefix counts of a piece's built-up sample points: built[j] = how many of points 0 .. j−1
 * are on built-up land.
 */
export function builtUpPrefix(
  index: { contains(lat: number, lon: number): boolean },
  lat: ArrayLike<number>,
  lon: ArrayLike<number>,
): Uint32Array {
  const pre = new Uint32Array(lat.length + 1);
  for (let i = 0; i < lat.length; i++)
    pre[i + 1] = (pre[i] ?? 0) + (index.contains(lat[i] ?? NaN, lon[i] ?? NaN) ? 1 : 0);
  return pre;
}

/**
 * natureShare of the stretch between points a and b (either order), rounded to whole percent
 * as the trails file stores it: 1 − built-up points among lo .. hi−1 / (hi − lo).
 */
export function natureShare(builtPrefix: ArrayLike<number>, a: number, b: number): number {
  const lo = Math.min(a, b);
  const hi = Math.max(a, b);
  if (hi <= lo) return 1;
  const built = (builtPrefix[hi] ?? 0) - (builtPrefix[lo] ?? 0);
  return Math.round((1 - built / (hi - lo)) * 100) / 100;
}
