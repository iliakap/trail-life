// Check RAPTOR against the spike's real data for Tuesday 2026-12-15 (TECH_DESIGN §7, step 1 DoD).
//
// The data isn't in the repo: it's `.cache/out/20261215.bin` + `.meta.json`, written by
// `spike/build-day.ts`. Point SPIKE_DATA_DIR at another folder to use a copy elsewhere. The
// tests skip when the files are missing, so a fresh clone's `pnpm check` passes.
//
// The spike's binary layout differs from the shared format (no version, date or route count
// in the header), so it's read with the small decoder below and the result is checked to
// survive the shared encoder.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  backward,
  forward,
  journey,
  UNREACHED_BACKWARD,
  UNREACHED_FORWARD,
  type Journey,
} from './raptor.ts';
import { formatTime } from './time.ts';
import {
  checkTimetable,
  decodeTimetable,
  encodeTimetable,
  TIMETABLE_ARRAYS,
  type Timetable,
} from './timetable.ts';
import { buildIndex, stopsNear } from './timetable-index.ts';

const dir =
  process.env.SPIKE_DATA_DIR ?? join(dirname(fileURLToPath(import.meta.url)), '../../.cache/out');
const binPath = join(dir, '20261215.bin');
const metaPath = join(dir, '20261215.meta.json');
const SPIKE_NUMBERING = '0000000000000000';
const present = existsSync(binPath) && existsSync(metaPath);

type SpikeMeta = {
  stops: { code: string; name: string; city: string }[];
  routes: { name: string; agency: string; type: number; longName: string }[];
};

/** The spike's layout: u32 magic 0x54524c31, u32 stopCount, u32 lengths[9], 4-aligned arrays. */
function decodeSpikeTimetable(bytes: Uint8Array, date: number, routeCount: number): Timetable {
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
  // The spike numbered stops in order of first use and kept no stop_ids, so it has no real
  // numbering id: use a placeholder.
  return {
    date,
    numbering: SPIKE_NUMBERING,
    stopCount: header[1] ?? 0,
    routeCount,
    ...arrays,
  } as Timetable;
}

// What spike/run.ts printed for these places (TECH_DESIGN §7): earliest arrival leaving Azrieli at
// 08:00, its lines, and the latest departure home for 23:00 with its lines ('' = a train).
// Since the tie-break rule (on equal arrival, prefer the later departure from home), the chosen
// lines can differ from the spike's while the times match (Eilat out: 345 + 390, was 60 + 390).
const EXPECTED = [
  { city: 'קרית שמונה', arrive: '10:40', out: ['845'], leave: '20:04', back: ['542', '984', '1'] },
  { city: 'ירושלים', arrive: '08:44', out: ['490'], leave: '22:01', back: [''] },
  {
    city: 'באר שבע',
    arrive: '09:43',
    out: ['280', '448', '470'],
    leave: '21:12',
    back: ['370', '501'],
  },
  { city: 'מצפה רמון', arrive: '11:09', out: ['', '64'], leave: '19:17', back: ['65', ''] },
  { city: 'אילת', arrive: '13:18', out: ['345', '390'], leave: '18:15', back: ['399', '238'] },
  {
    city: 'מגדל העמק',
    arrive: '09:42',
    out: ['836', '339'],
    leave: '20:50',
    back: ['301', '840', '299'],
  },
];

describe.skipIf(!present)('spike data, 2026-12-15', () => {
  it('matches the spike for the six sample destinations', () => {
    const meta = JSON.parse(readFileSync(metaPath, 'utf8')) as SpikeMeta;
    const raw = readFileSync(binPath);
    const spikeTt = decodeSpikeTimetable(
      new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength),
      20261215,
      meta.routes.length,
    );
    // The spike kept the feed's few trips that go back a minute (2 patterns, 30 times);
    // buildTimetable now smooths those. Nothing may overtake, though.
    const problems = checkTimetable(spikeTt, 1000);
    expect(problems.filter((p) => !p.includes('goes back in time'))).toEqual([]);
    // Re-encode in the shared format and use that from here on.
    const tt = decodeTimetable(encodeTimetable(spikeTt));
    for (const [name] of TIMETABLE_ARRAYS) {
      const a = tt[name];
      const b = spikeTt[name];
      const same = Buffer.from(a.buffer, a.byteOffset, a.byteLength).equals(
        Buffer.from(b.buffer, b.byteOffset, b.byteLength),
      );
      expect(same, name).toBe(true);
    }

    let t = performance.now();
    const ix = buildIndex(tt);
    const indexMs = performance.now() - t;

    const near = stopsNear(ix, 32.0745, 34.7918, 1000); // Azrieli, Tel Aviv
    const access = near.map((n) => ({ stop: n.stop, time: 8 * 60 + n.minutes }));
    const egress = near.map((n) => ({ stop: n.stop, time: 23 * 60 - n.minutes }));
    const time = (f: () => void) => {
      const ms: number[] = [];
      for (let i = 0; i < 7; i++) {
        t = performance.now();
        f();
        ms.push(performance.now() - t);
      }
      return ms.sort((a, b) => a - b)[3] ?? NaN;
    };
    const out = forward(ix, access);
    const back = backward(ix, egress);
    const fwdMs = time(() => forward(ix, access));
    const bwdMs = time(() => backward(ix, egress));
    const reachedOut = out.best.filter((x) => x !== UNREACHED_FORWARD).length;
    const reachedBack = back.best.filter((x) => x !== UNREACHED_BACKWARD).length;
    console.log(
      `index ${indexMs.toFixed(0)} ms (${String(ix.footTo.length)} walking transfers); ` +
        `${String(near.length)} stops within 1 km; forward ${fwdMs.toFixed(1)} ms, backward ${bwdMs.toFixed(1)} ms (median of 7); ` +
        `reached ${String(reachedOut)}/${String(tt.stopCount)} out, ${String(reachedBack)} home`,
    );

    const lines = (j: Journey | null) =>
      (j?.legs ?? []).flatMap((l) =>
        l.kind === 'ride' ? [meta.routes[l.route]?.name ?? '?'] : [],
      );
    const stopName = (s: number) => `${meta.stops[s]?.name ?? '?'} (${meta.stops[s]?.city ?? '?'})`;
    const actual = EXPECTED.map(({ city }) => {
      const stops = meta.stops.flatMap((s, i) => (s.city === city ? [i] : []));
      const first = stops.reduce((a, b) => ((out.best[b] ?? 0) < (out.best[a] ?? 0) ? b : a));
      const last = stops.reduce((a, b) => ((back.best[b] ?? 0) > (back.best[a] ?? 0) ? b : a));
      const jo = journey(ix, out, first);
      const jb = journey(ix, back, last);
      console.log(
        `${city}: arrive ${formatTime(out.best[first] ?? 0)} at ${stopName(first)} via [${lines(jo).join(', ')}]; ` +
          `leave ${formatTime(back.best[last] ?? 0)} from ${stopName(last)} via [${lines(jb).join(', ')}]`,
      );
      return {
        city,
        arrive: formatTime(out.best[first] ?? 0),
        out: lines(jo),
        leave: formatTime(back.best[last] ?? 0),
        back: lines(jb),
      };
    });
    expect(actual).toEqual(EXPECTED);
    expect(reachedOut).toBeGreaterThan(30_000);
    expect(reachedBack).toBeGreaterThan(30_000);
  });
});
