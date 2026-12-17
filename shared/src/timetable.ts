// One service day's timetable: the binary format of `tt-YYYYMMDD.bin.gz` (TECH_DESIGN §5.1).
//
// ## Model
//
// A *pattern* is a group of trips that visit the same stops in the same order with the same
// pickup/drop-off rules and never overtake each other (FIFO): at every stop of the pattern, trip
// i+1 is at or after trip i. That lets RAPTOR find the right trip at any stop by binary search.
// A stop may appear more than once in a pattern (loop lines).
//
// *Times* are whole minutes after midnight of the service day, and can exceed 1440 for trips
// that run past midnight (see time.ts). One time per stop: the feed has arrival == departure.
//
// *Stops* use the shared stop numbering (TECH_DESIGN §4, numbering.ts): the same numbers in every
// day file, in `meta.json.gz` and in `trails.bin.gz`, identified by the `numbering` id stored
// in each of them. A day file contains every stop of the numbering, even those with no service
// that day, so `stopCount === meta.stops.length` for every day.
//
// *Routes*: `tripRoute[t]` indexes `meta.routes` (also shared by all days), and
// `routeCount === meta.routes.length`.
//
// ## Binary layout (all little-endian, i.e. typed-array native on every supported platform)
//
//   u32 magic       0x31545454 ("TTT1" as bytes)
//   u32 version     TIMETABLE_VERSION
//   u32 date        service day as YYYYMMDD
//   u32 stopCount
//   u32 routeCount
//   u32 numbering[2] the stop numbering id (16 hex digits) as two u32: high 8 digits, low 8
//   u32 length[i]   element count of each array in TIMETABLE_ARRAYS order (9 words)
//   then each array in TIMETABLE_ARRAYS order, each starting at a multiple of 4 bytes
//   (zero padding between), so decoding is zero-copy views over one ArrayBuffer.
//
// The file is served gzipped (`.bin.gz`); see gzip.ts.

/** Pattern-stop flag: passengers can't board here. */
export const NO_PICKUP = 1;
/** Pattern-stop flag: passengers can't get off here. */
export const NO_DROPOFF = 2;

export const TIMETABLE_MAGIC = 0x31545454;
export const TIMETABLE_VERSION = 2;

export type Timetable = {
  /** Service day, YYYYMMDD. */
  date: number;
  /** Id of the stop numbering (numbering.ts), 16 hex digits; must equal meta.numbering. */
  numbering: string;
  /** Number of stops in the shared numbering (== meta.stops.length). */
  stopCount: number;
  /** Number of routes in the shared route table (== meta.routes.length). */
  routeCount: number;
  /** WGS84 degrees, per stop. */
  stopLat: Float32Array;
  stopLon: Float32Array;
  /** Pattern p visits patternStops[patternStopStart[p] .. patternStopStart[p+1]). Length P+1. */
  patternStopStart: Uint32Array;
  /** Stop numbers, concatenated per pattern. */
  patternStops: Uint32Array;
  /** NO_PICKUP | NO_DROPOFF, parallel to patternStops. */
  patternStopFlags: Uint8Array;
  /** Pattern p owns trips patternTripStart[p] .. patternTripStart[p+1], in FIFO order. Length P+1. */
  patternTripStart: Uint32Array;
  /** Trip t at the i-th stop of its pattern is at times[tripTimeStart[t] + i]. */
  tripTimeStart: Uint32Array;
  /** Route of each trip: index into meta.routes. */
  tripRoute: Uint32Array;
  /** Minutes after midnight of the service day. */
  times: Uint16Array;
};

type ArrayField = Exclude<keyof Timetable, 'date' | 'numbering' | 'stopCount' | 'routeCount'>;
type TypedArrayCtor =
  Float32ArrayConstructor | Uint32ArrayConstructor | Uint8ArrayConstructor | Uint16ArrayConstructor;

/** The arrays of a timetable, in file order. */
export const TIMETABLE_ARRAYS: readonly (readonly [ArrayField, TypedArrayCtor])[] = [
  ['stopLat', Float32Array],
  ['stopLon', Float32Array],
  ['patternStopStart', Uint32Array],
  ['patternStops', Uint32Array],
  ['patternStopFlags', Uint8Array],
  ['patternTripStart', Uint32Array],
  ['tripTimeStart', Uint32Array],
  ['tripRoute', Uint32Array],
  ['times', Uint16Array],
];

const FIXED_WORDS = 7;
const HEADER_WORDS = FIXED_WORDS + TIMETABLE_ARRAYS.length;
const align4 = (n: number) => (n + 3) & ~3;

export function patternCount(tt: Timetable): number {
  return tt.patternStopStart.length - 1;
}

export function tripCount(tt: Timetable): number {
  return tt.tripTimeStart.length;
}

/** Time of trip `trip` at the `pos`-th stop of its pattern. */
export function tripTime(tt: Timetable, trip: number, pos: number): number {
  const t = tt.times[(tt.tripTimeStart[trip] ?? Infinity) + pos];
  if (t === undefined) throw new RangeError(`no time for trip ${String(trip)} at ${String(pos)}`);
  return t;
}

/** Stop number at the `pos`-th stop of pattern `pattern`. */
export function patternStop(tt: Timetable, pattern: number, pos: number): number {
  const s = tt.patternStops[(tt.patternStopStart[pattern] ?? Infinity) + pos];
  if (s === undefined) throw new RangeError(`no stop ${String(pos)} in pattern ${String(pattern)}`);
  return s;
}

/** Serialize a timetable (not gzipped). Deterministic: same input, same bytes. */
export function encodeTimetable(tt: Timetable): Uint8Array {
  let offset = HEADER_WORDS * 4;
  const offsets: number[] = [];
  for (const [name] of TIMETABLE_ARRAYS) {
    offset = align4(offset);
    offsets.push(offset);
    offset += tt[name].byteLength;
  }
  const out = new Uint8Array(align4(offset));
  const header = new Uint32Array(out.buffer, 0, HEADER_WORDS);
  header[0] = TIMETABLE_MAGIC;
  header[1] = TIMETABLE_VERSION;
  header[2] = tt.date;
  header[3] = tt.stopCount;
  header[4] = tt.routeCount;
  if (!/^[0-9a-f]{16}$/.test(tt.numbering))
    throw new Error(`timetable: bad numbering id "${tt.numbering}"`);
  header[5] = parseInt(tt.numbering.slice(0, 8), 16);
  header[6] = parseInt(tt.numbering.slice(8), 16);
  TIMETABLE_ARRAYS.forEach(([name], i) => {
    const arr = tt[name];
    header[FIXED_WORDS + i] = arr.length;
    out.set(new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength), offsets[i]);
  });
  return out;
}

/**
 * Parse a timetable (already gunzipped). The arrays are views into `bytes` when it's 4-byte
 * aligned (it is when it owns its buffer), so keep `bytes` alive and don't mutate it.
 * Throws on a wrong magic/version or a truncated file. Doesn't check the contents; use
 * {@link checkTimetable} for that.
 */
export function decodeTimetable(bytes: Uint8Array): Timetable {
  const buf = bytes.byteOffset % 4 === 0 ? bytes : bytes.slice();
  if (buf.byteLength < HEADER_WORDS * 4) throw new Error('timetable: file too short');
  const header = new Uint32Array(buf.buffer, buf.byteOffset, HEADER_WORDS);
  const word = (i: number) => header[i] ?? 0;
  if (word(0) !== TIMETABLE_MAGIC) throw new Error('timetable: not a timetable file');
  if (word(1) !== TIMETABLE_VERSION)
    throw new Error(`timetable: version ${String(word(1))}, expected ${String(TIMETABLE_VERSION)}`);
  const arrays: Partial<Record<ArrayField, unknown>> = {};
  let offset = HEADER_WORDS * 4;
  TIMETABLE_ARRAYS.forEach(([name, Ctor], i) => {
    offset = align4(offset);
    const len = word(FIXED_WORDS + i);
    if (offset + len * Ctor.BYTES_PER_ELEMENT > buf.byteLength)
      throw new Error(`timetable: truncated in ${name}`);
    arrays[name] = new Ctor(buf.buffer as ArrayBuffer, buf.byteOffset + offset, len);
    offset += len * Ctor.BYTES_PER_ELEMENT;
  });
  return {
    date: word(2),
    numbering: word(5).toString(16).padStart(8, '0') + word(6).toString(16).padStart(8, '0'),
    stopCount: word(3),
    routeCount: word(4),
    ...(arrays as Pick<Timetable, ArrayField>),
  };
}

/**
 * Check a timetable's internal consistency. Returns a list of problems (empty when fine):
 * array lengths, offsets, stop and route numbers in range, times non-decreasing along each trip,
 * and trips within a pattern never overtaking (FIFO). Runs in well under a second on a full day.
 */
export function checkTimetable(tt: Timetable, maxProblems = 20): string[] {
  const problems: string[] = [];
  const add = (msg: string) => {
    if (problems.length < maxProblems) problems.push(msg);
  };
  const P = tt.patternStopStart.length - 1;
  if (tt.stopLat.length !== tt.stopCount || tt.stopLon.length !== tt.stopCount)
    add('stopLat/stopLon length != stopCount');
  if (P < 0 || tt.patternTripStart.length !== P + 1) add('pattern offset arrays differ in length');
  if (tt.patternStopFlags.length !== tt.patternStops.length)
    add('patternStopFlags length != patternStops length');
  if (tt.tripRoute.length !== tt.tripTimeStart.length) add('tripRoute length != trip count');
  if (tt.patternStopStart[0] !== 0 || tt.patternStopStart[P] !== tt.patternStops.length)
    add('patternStopStart does not cover patternStops');
  if (tt.patternTripStart[0] !== 0 || tt.patternTripStart[P] !== tt.tripTimeStart.length)
    add('patternTripStart does not cover the trips');
  if (problems.length > 0) return problems;

  for (const s of tt.patternStops) if (s >= tt.stopCount) add(`stop ${String(s)} out of range`);
  for (const r of tt.tripRoute) if (r >= tt.routeCount) add(`route ${String(r)} out of range`);
  for (let p = 0; p < P; p++) {
    const s0 = tt.patternStopStart[p] ?? 0;
    const n = (tt.patternStopStart[p + 1] ?? 0) - s0;
    const t0 = tt.patternTripStart[p] ?? 0;
    const t1 = tt.patternTripStart[p + 1] ?? 0;
    if (n < 2) add(`pattern ${String(p)} has ${String(n)} stops`);
    if (t1 <= t0) add(`pattern ${String(p)} has no trips`);
    for (let t = t0; t < t1; t++) {
      const base = tt.tripTimeStart[t] ?? 0;
      if (base + n > tt.times.length) {
        add(`trip ${String(t)} times out of range`);
        continue;
      }
      for (let i = 0; i < n; i++) {
        const now = tt.times[base + i] ?? 0;
        if (i > 0 && now < (tt.times[base + i - 1] ?? 0))
          add(`trip ${String(t)} goes back in time at position ${String(i)}`);
        if (t > t0 && now < (tt.times[(tt.tripTimeStart[t - 1] ?? 0) + i] ?? 0))
          add(
            `pattern ${String(p)}: trip ${String(t)} overtakes the trip before it at position ${String(i)}`,
          );
      }
    }
  }
  return problems;
}
