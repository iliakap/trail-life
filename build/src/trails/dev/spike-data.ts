// Dev-only: read the spike's 2026-12-15 timetable (`.cache/out/20261215.bin` + `.meta.json`,
// written by spike/build-day.ts) until lane A's real meta.json.gz exists. Same reading as
// shared/src/spike-data.test.ts: the spike's layout, and a placeholder numbering id.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  META_VERSION,
  TIMETABLE_ARRAYS,
  type Meta,
  type MetaAgency,
  type MetaRoute,
  type Timetable,
} from '@trail-transit/shared';

export const SPIKE_NUMBERING = '0000000000000000';
export const SPIKE_DATE = 20261215;

type SpikeMeta = {
  stops: { code: string; name: string; city: string }[];
  routes: { name: string; agency: string; type: number; longName: string }[];
};

/** The spike's layout: u32 magic 0x54524c31, u32 stopCount, u32 lengths[9], 4-aligned arrays. */
function decodeSpikeTimetable(bytes: Uint8Array, routeCount: number): Timetable {
  const buf = bytes.slice();
  const words = 2 + TIMETABLE_ARRAYS.length;
  const header = new Uint32Array(buf.buffer, 0, words);
  if (header[0] !== 0x54524c31) throw new Error('not a spike timetable');
  const arrays: Record<string, unknown> = {};
  let offset = words * 4;
  TIMETABLE_ARRAYS.forEach(([name, Ctor], i) => {
    offset = (offset + 3) & ~3;
    const len = header[2 + i] ?? 0;
    arrays[name] = new Ctor(buf.buffer, offset, len);
    offset += len * Ctor.BYTES_PER_ELEMENT;
  });
  return {
    date: SPIKE_DATE,
    numbering: SPIKE_NUMBERING,
    stopCount: header[1] ?? 0,
    routeCount,
    ...arrays,
  } as Timetable;
}

/** The spike's timetable plus a shared-format Meta made from it (placeholder numbering). */
export function readSpikeData(dir: string): { tt: Timetable; meta: Meta } {
  const spikeMeta = JSON.parse(
    readFileSync(join(dir, `${String(SPIKE_DATE)}.meta.json`), 'utf8'),
  ) as SpikeMeta;
  const raw = readFileSync(join(dir, `${String(SPIKE_DATE)}.bin`));
  const tt = decodeSpikeTimetable(
    new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength),
    spikeMeta.routes.length,
  );
  if (tt.stopCount !== spikeMeta.stops.length) throw new Error('spike: stop counts differ');
  const agencies: MetaAgency[] = [];
  const agencyIndex = new Map<string, number>();
  const routes: MetaRoute[] = spikeMeta.routes.map((r) => {
    let a = agencyIndex.get(r.agency);
    if (a === undefined) {
      a = agencies.length;
      agencyIndex.set(r.agency, a);
      agencies.push({ id: String(a), name: r.agency });
    }
    return { shortName: r.name, longName: r.longName, agency: a, type: r.type };
  });
  const meta: Meta = {
    version: META_VERSION,
    numbering: SPIKE_NUMBERING,
    // The spike kept no stop_ids: use the stop number, so ids are unique.
    stops: spikeMeta.stops.map((s, i) => ({
      stopId: String(i),
      code: s.code,
      name: s.name,
      city: s.city,
      lat: Math.round((tt.stopLat[i] ?? 0) * 1e5) / 1e5,
      lon: Math.round((tt.stopLon[i] ?? 0) * 1e5) / 1e5,
    })),
    routes,
    agencies,
  };
  return { tt, meta };
}
