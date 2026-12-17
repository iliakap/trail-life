// Route shapes for the detail map: the binary format of `shapes.bin.gz` (TECH_DESIGN §5.3).
//
// ## Keying: by stop pair, not by pattern
//
// Pattern ids are per day file, but the road a vehicle takes between two consecutive stops is
// not. So the file stores one polyline per *ordered pair of consecutive stops* (a, b) that some
// trip of the built days rides, keyed by the shared stop numbers (numbering.ts). A ride from
// pattern position i to j is drawn as the pairs (s_i, s_i+1), …, (s_j-1, s_j) joined end to end:
// the A→B slice needs no per-stop offsets, and one file serves every day (no per-day mapping
// file). Stop pairs are heavily shared between lines (every line down a street shares its
// stops), which is most of the deduplication. A pair two trips drive differently (rare: two
// stops next to each other on different routes) gets the geometry of the most trips.
//
// A pair's polyline runs from the point of the shape nearest stop a to the point nearest b
// (on the road, not at the curb where the stop's pin is), simplified (Douglas–Peucker) and
// quantized to 1e-5°. A pair with no polyline (no shape in the feed, or a shape that doesn't
// pass near the stops) is drawn straight; see legPath().
//
// ## Binary layout (ByteWriter varints, bytes.ts), served gzipped
//
//   u8[4]  magic "TTSH"
//   uint   version            SHAPES_VERSION
//   string numbering          the stop numbering id (16 hex digits)
//   uint   stopCount
//   uint   pairCount
//   per pair, sorted by (a, b):
//     uint a - previous a     (0 for the first)
//     int  b - a
//     uint n                  point count, >= 2
//     n × (int dLat, int dLon) in 1e-5° units: the first point relative to stop a's
//                            coordinates (quantize(meta lat/lon)), the others to the point before
//
// Stop a's coordinates are not in this file: decodeShapes() keeps the points relative to them,
// and pairPath()/legPath() add the coordinates the caller passes (meta.stops, already rounded
// to 1e-5°, so quantize() is exact).
import { ByteReader, ByteWriter } from './bytes.ts';
import { FormatError } from './validate.ts';

export const SHAPES_VERSION = 1;
export const SHAPES_FILE_NAME = 'shapes.bin.gz';
const MAGIC = [0x54, 0x54, 0x53, 0x48]; // "TTSH"

/** Degrees → the format's integer units (1e-5°, about 1 m). */
export function quantize(deg: number): number {
  return Math.round(deg * 1e5);
}

/** What the build gives the encoder: one polyline per stop pair, absolute coordinates in 1e-5° units. */
export type ShapePairInput = {
  a: number;
  b: number;
  lat: readonly number[];
  lon: readonly number[];
};

export type Shapes = {
  numbering: string;
  stopCount: number;
  /** Pair i runs from stop pairA[i] to stop pairB[i]; sorted by (a, b). */
  pairA: Uint32Array;
  pairB: Uint32Array;
  /** Pairs from stop s are pairStart[s] .. pairStart[s+1]. Length stopCount + 1. */
  pairStart: Uint32Array;
  /** Pair i owns points pointStart[i] .. pointStart[i+1]. Length pairCount + 1. */
  pointStart: Uint32Array;
  /** 1e-5° units, relative to stop pairA[i]'s quantized coordinates. */
  dLat: Int32Array;
  dLon: Int32Array;
};

/**
 * Serialize (not gzipped). `stopLat/stopLon` are the stops' quantized coordinates (the first
 * point of each pair is stored relative to stop a). Deterministic: pairs are sorted here.
 */
export function encodeShapes(
  numbering: string,
  stopLatQ: ArrayLike<number>,
  stopLonQ: ArrayLike<number>,
  pairs: readonly ShapePairInput[],
): Uint8Array {
  if (stopLatQ.length !== stopLonQ.length) throw new Error('shapes: stop arrays differ');
  const stopCount = stopLatQ.length;
  const sorted = [...pairs].sort((x, y) => x.a - y.a || x.b - y.b);
  const w = new ByteWriter();
  w.bytes(Uint8Array.from(MAGIC));
  w.uint(SHAPES_VERSION);
  w.string(numbering);
  w.uint(stopCount);
  w.uint(sorted.length);
  let prevA = 0;
  let prevKey = -1;
  for (const p of sorted) {
    const n = p.lat.length;
    if (!(p.a >= 0 && p.a < stopCount && p.b >= 0 && p.b < stopCount))
      throw new Error(`shapes: stop out of range in pair ${String(p.a)}→${String(p.b)}`);
    if (p.a === p.b) throw new Error(`shapes: pair ${String(p.a)}→${String(p.b)} is one stop`);
    const key = p.a * stopCount + p.b;
    if (key === prevKey) throw new Error(`shapes: pair ${String(p.a)}→${String(p.b)} twice`);
    prevKey = key;
    if (n < 2 || p.lon.length !== n) throw new Error(`shapes: pair ${String(p.a)}: bad points`);
    w.uint(p.a - prevA);
    w.int(p.b - p.a);
    w.uint(n);
    let lat = stopLatQ[p.a] ?? 0;
    let lon = stopLonQ[p.a] ?? 0;
    for (let i = 0; i < n; i++) {
      const y = p.lat[i] ?? 0;
      const x = p.lon[i] ?? 0;
      if (!Number.isInteger(y) || !Number.isInteger(x))
        throw new Error('shapes: unquantized point');
      w.int(y - lat);
      w.int(x - lon);
      lat = y;
      lon = x;
    }
    prevA = p.a;
  }
  return w.finish();
}

/** Parse a shapes file (already gunzipped). Throws FormatError on a bad or truncated file. */
export function decodeShapes(bytes: Uint8Array): Shapes {
  const r = new ByteReader(bytes);
  try {
    const magic = r.bytes(4);
    if (MAGIC.some((m, i) => magic[i] !== m)) throw new FormatError('shapes: not a shapes file');
    const version = r.uint();
    if (version !== SHAPES_VERSION)
      throw new FormatError(
        `shapes: version ${String(version)}, expected ${String(SHAPES_VERSION)}`,
      );
    const numbering = r.string();
    const stopCount = r.uint();
    const pairCount = r.uint();
    const pairA = new Uint32Array(pairCount);
    const pairB = new Uint32Array(pairCount);
    const pointStart = new Uint32Array(pairCount + 1);
    const dLat: number[] = [];
    const dLon: number[] = [];
    let a = 0;
    let prevKey = -1;
    for (let i = 0; i < pairCount; i++) {
      a += r.uint();
      const b = a + r.int();
      if (a >= stopCount || b < 0 || b >= stopCount || a === b)
        throw new FormatError(`shapes: bad pair ${String(a)}→${String(b)}`);
      const key = a * stopCount + b;
      if (key <= prevKey) throw new FormatError('shapes: pairs not sorted');
      prevKey = key;
      pairA[i] = a;
      pairB[i] = b;
      const n = r.uint();
      if (n < 2) throw new FormatError(`shapes: pair ${String(i)} has ${String(n)} points`);
      let y = 0;
      let x = 0;
      for (let k = 0; k < n; k++) {
        y += r.int();
        x += r.int();
        dLat.push(y);
        dLon.push(x);
      }
      pointStart[i + 1] = dLat.length;
    }
    if (!r.done) throw new FormatError('shapes: trailing bytes');
    const pairStart = new Uint32Array(stopCount + 1);
    for (let i = 0; i < pairCount; i++) {
      const k = (pairA[i] ?? 0) + 1;
      pairStart[k] = (pairStart[k] ?? 0) + 1;
    }
    for (let s = 0; s < stopCount; s++)
      pairStart[s + 1] = (pairStart[s + 1] ?? 0) + (pairStart[s] ?? 0);
    return {
      numbering,
      stopCount,
      pairA,
      pairB,
      pairStart,
      pointStart,
      dLat: Int32Array.from(dLat),
      dLon: Int32Array.from(dLon),
    };
  } catch (e) {
    if (e instanceof FormatError) throw e;
    throw new FormatError(`shapes: ${e instanceof Error ? e.message : String(e)}`);
  }
}

/** Index of the pair a→b, or -1. */
export function findPair(shapes: Shapes, a: number, b: number): number {
  const lo = shapes.pairStart[a];
  const hi = shapes.pairStart[a + 1];
  if (lo === undefined || hi === undefined) return -1;
  for (let i = lo; i < hi; i++) if (shapes.pairB[i] === b) return i;
  return -1;
}

/** The points of pair i in degrees, given the stops' coordinates (degrees, as in meta). */
export function pairPath(
  shapes: Shapes,
  i: number,
  stopLat: ArrayLike<number>,
  stopLon: ArrayLike<number>,
): { lat: number[]; lon: number[] } {
  const a = shapes.pairA[i] ?? 0;
  const y0 = quantize(stopLat[a] ?? NaN);
  const x0 = quantize(stopLon[a] ?? NaN);
  const lat: number[] = [];
  const lon: number[] = [];
  for (let k = shapes.pointStart[i] ?? 0; k < (shapes.pointStart[i + 1] ?? 0); k++) {
    lat.push((y0 + (shapes.dLat[k] ?? 0)) / 1e5);
    lon.push((x0 + (shapes.dLon[k] ?? 0)) / 1e5);
  }
  return { lat, lon };
}

export type LegPath = {
  /** The line, lat, lon, lat, lon, ... */
  line: number[];
  /** Stop pairs drawn along a shape, and drawn straight (no polyline for the pair). */
  shaped: number;
  straight: number;
};

/**
 * The line of a ride through `stops` (the pattern's stops from the boarding stop to the
 * alighting one, in order): each consecutive pair along its stored polyline, or straight from
 * stop to stop when the pair has none. A stop listed twice in a row is skipped. Without
 * `shapes`, the whole ride is straight.
 */
export function legPath(
  shapes: Shapes | undefined,
  stops: ArrayLike<number>,
  stopLat: ArrayLike<number>,
  stopLon: ArrayLike<number>,
): LegPath {
  const line: number[] = [];
  let shaped = 0;
  let straight = 0;
  const push = (lat: number, lon: number) => {
    const n = line.length;
    if (n >= 2 && line[n - 2] === lat && line[n - 1] === lon) return;
    line.push(lat, lon);
  };
  for (let i = 0; i + 1 < stops.length; i++) {
    const a = stops[i] ?? 0;
    const b = stops[i + 1] ?? 0;
    if (a === b) continue;
    const p = shapes ? findPair(shapes, a, b) : -1;
    if (p >= 0 && shapes) {
      const { lat, lon } = pairPath(shapes, p, stopLat, stopLon);
      lat.forEach((y, k) => {
        push(y, lon[k] ?? NaN);
      });
      shaped++;
    } else {
      push(stopLat[a] ?? NaN, stopLon[a] ?? NaN);
      push(stopLat[b] ?? NaN, stopLon[b] ?? NaN);
      straight++;
    }
  }
  if (line.length === 0 && stops.length > 0) {
    const s = stops[0] ?? 0;
    push(stopLat[s] ?? NaN, stopLon[s] ?? NaN);
  }
  return { line, shaped, straight };
}
