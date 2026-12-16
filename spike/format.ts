// Compact one-day timetable shared by the build and the app.
//
// A "pattern" is a set of trips that visit the same stops in the same order with the
// same pickup/drop-off rules, and never overtake each other (FIFO), so trips can be
// binary-searched by time at any stop. Times are minutes after midnight of the service
// day (they can exceed 1440 for trips running past midnight).

export const NO_PICKUP = 1;
export const NO_DROPOFF = 2;

export type Timetable = {
  stopCount: number;
  stopLat: Float32Array;
  stopLon: Float32Array;
  // pattern p visits patternStops[patternStopStart[p] .. patternStopStart[p+1])
  patternStopStart: Uint32Array;
  patternStops: Uint32Array;
  patternStopFlags: Uint8Array; // NO_PICKUP | NO_DROPOFF, parallel to patternStops
  // pattern p has trips patternTripStart[p] .. patternTripStart[p+1], sorted by time
  patternTripStart: Uint32Array;
  // trip t of pattern p at its i-th stop: times[tripTimeStart[t] + i]
  tripTimeStart: Uint32Array;
  tripRoute: Uint32Array; // index into the route table in the metadata file
  times: Uint16Array;
};

const FIELDS = [
  ["stopLat", Float32Array],
  ["stopLon", Float32Array],
  ["patternStopStart", Uint32Array],
  ["patternStops", Uint32Array],
  ["patternStopFlags", Uint8Array],
  ["patternTripStart", Uint32Array],
  ["tripTimeStart", Uint32Array],
  ["tripRoute", Uint32Array],
  ["times", Uint16Array],
] as const;

const MAGIC = 0x54524c31; // "TRL1"

export function encode(t: Timetable): Uint8Array {
  const parts: { arr: ArrayBufferView; offset: number }[] = [];
  let offset = 4 * (2 + FIELDS.length);
  for (const [name] of FIELDS) {
    const arr = t[name] as ArrayBufferView;
    offset = (offset + 3) & ~3;
    parts.push({ arr, offset });
    offset += arr.byteLength;
  }
  const out = new Uint8Array(offset);
  const header = new Uint32Array(out.buffer, 0, 2 + FIELDS.length);
  header[0] = MAGIC;
  header[1] = t.stopCount;
  parts.forEach(({ arr }, i) => {
    header[2 + i] = (arr as Uint8Array).length;
  });
  for (const { arr, offset } of parts) {
    out.set(new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength), offset);
  }
  return out;
}

export function decode(bytes: Uint8Array): Timetable {
  const buf = bytes.byteOffset % 4 === 0 ? bytes : bytes.slice();
  const header = new Uint32Array(buf.buffer, buf.byteOffset, 2 + FIELDS.length);
  if (header[0] !== MAGIC) throw new Error("not a timetable file");
  const t: Record<string, unknown> = { stopCount: header[1] };
  let offset = 4 * (2 + FIELDS.length);
  FIELDS.forEach(([name, Ctor], i) => {
    offset = (offset + 3) & ~3;
    const len = header[2 + i];
    t[name] = new Ctor(buf.buffer, buf.byteOffset + offset, len);
    offset += len * Ctor.BYTES_PER_ELEMENT;
  });
  return t as Timetable;
}
