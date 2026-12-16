import { describe, expect, it } from 'vitest';
import { ByteReader, ByteWriter } from './bytes.ts';
import { gunzip, gunzipStream, gzip, sha256Hex, utf8Encode } from './gzip.ts';
import {
  dayFileName,
  decodeManifest,
  describeFile,
  encodeManifest,
  parseManifest,
  type Manifest,
} from './manifest.ts';
import { decodeMeta, encodeMeta, parseMeta, routeDisplayName, type Meta } from './meta.ts';
import { tinyNetwork } from './testing.ts';
import { dateNumberToIso, formatTime, isoToDateNumber, parseTime, weekdayOf } from './time.ts';
import { checkTimetable, decodeTimetable, encodeTimetable, NO_PICKUP } from './timetable.ts';
import { buildTimetable } from './timetable-builder.ts';
import {
  checkTrails,
  decodeTrails,
  encodeTrails,
  naismithMinutes,
  type Section,
  type TrailPiece,
  type Trails,
} from './trails.ts';

const sample = () =>
  tinyNetwork({
    stops: { A: [31.5, 34.8], B: [31.5001, 34.8001], C: null, D: null },
    trips: [
      {
        route: '1',
        stopTimes: [
          ['A', '08:00'],
          ['C', '08:10', 'no-pickup'],
          ['D', '25:20'],
        ],
      },
      {
        route: '1',
        stopTimes: [
          ['A', '09:00'],
          ['C', '09:10', 'no-pickup'],
          ['D', '25:30'],
        ],
      },
      {
        route: '2',
        stopTimes: [
          ['B', '06:00'],
          ['C', '06:30'],
        ],
      },
    ],
  });

describe('timetable format', () => {
  it('round-trips through encode/decode', () => {
    const { tt } = sample();
    expect(checkTimetable(tt)).toEqual([]);
    const bytes = encodeTimetable(tt);
    const back = decodeTimetable(bytes);
    expect(back).toEqual(tt);
    expect(back.date).toBe(20261215);
    expect(back.routeCount).toBe(2);
    expect(back.patternStopFlags).toContain(NO_PICKUP);
    expect(Array.from(back.times)).toContain(25 * 60 + 30);
    // Deterministic, and decodes from an unaligned copy too.
    expect(encodeTimetable(back)).toEqual(bytes);
    const unaligned = new Uint8Array(bytes.length + 1);
    unaligned.set(bytes, 1);
    expect(decodeTimetable(unaligned.subarray(1))).toEqual(tt);
  });

  it('rejects other files and truncation', () => {
    const bytes = encodeTimetable(sample().tt);
    expect(() => decodeTimetable(new Uint8Array(100))).toThrow(/not a timetable/);
    expect(() => decodeTimetable(bytes.slice(0, bytes.length - 8))).toThrow(/truncated/);
  });

  it('splits trips that overtake into separate FIFO patterns', () => {
    const tt = buildTimetable({
      date: 20261215,
      stopLat: [31, 31.1, 31.2],
      stopLon: [35, 35, 35],
      routeCount: 2,
      trips: [
        { route: 0, stops: [0, 1, 2], times: [480, 490, 540] }, // slow
        { route: 1, stops: [0, 1, 2], times: [485, 495, 500] }, // express overtakes it
        { route: 0, stops: [0, 1, 2], times: [600, 610, 660] },
      ],
    });
    expect(tt.patternStopStart.length - 1).toBe(2);
    expect(checkTimetable(tt)).toEqual([]);
    const broken = {
      ...tt,
      times: Uint16Array.from([480, 490, 540, 600, 610, 500, 485, 495, 500]),
    };
    expect(checkTimetable(broken).join('\n')).toMatch(/overtakes/);
  });
});

describe('gzip helpers', () => {
  it('round-trip, including from a stream', async () => {
    const data = utf8Encode('שלום '.repeat(1000));
    const packed = await gzip(data);
    expect(packed.length).toBeLessThan(data.length / 10);
    expect(await gunzip(packed)).toEqual(data);
    const stream = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(packed.subarray(0, 10));
        c.enqueue(packed.subarray(10));
        c.close();
      },
    });
    expect(await gunzipStream(stream)).toEqual(data);
    await expect(gunzip(utf8Encode('not gzip'))).rejects.toThrow();
  });

  it('hashes with SHA-256', async () => {
    expect(await sha256Hex(utf8Encode('abc'))).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
  });
});

describe('bytes', () => {
  it('round-trips varints and strings', () => {
    const w = new ByteWriter();
    const uints = [0, 1, 127, 128, 300, 2 ** 31, 2 ** 40 + 5, Number.MAX_SAFE_INTEGER];
    const ints = [0, -1, 1, -64, 64, -(2 ** 33), 2 ** 33];
    for (const u of uints) w.uint(u);
    for (const i of ints) w.int(i);
    w.string('נחל כזיב · Nahal Kziv');
    const r = new ByteReader(w.finish());
    expect(uints.map(() => r.uint())).toEqual(uints);
    expect(ints.map(() => r.int())).toEqual(ints);
    expect(r.string()).toBe('נחל כזיב · Nahal Kziv');
    expect(r.done).toBe(true);
  });
});

describe('time helpers', () => {
  it('parse and format', () => {
    expect(parseTime('08:05')).toBe(485);
    expect(parseTime('25:10:00')).toBe(1510);
    expect(parseTime('07:59:40')).toBe(480);
    expect(formatTime(1510)).toBe('25:10');
    expect(dateNumberToIso(20261215)).toBe('2026-12-15');
    expect(isoToDateNumber('2026-12-15')).toBe(20261215);
    expect(weekdayOf('2026-12-18')).toBe(5); // a Friday
  });
});

describe('meta format', () => {
  it('round-trips and checks references', () => {
    const net = sample();
    const meta: Meta = {
      ...net.meta,
      stops: net.meta.stops.map((s, i) =>
        i === 0 ? { ...s, nameEn: 'Alpha', cityEn: 'Testville' } : s,
      ),
      routes: [
        ...net.meta.routes,
        { shortName: '', longName: 'תל אביב - באר שבע', agency: 1, type: 2 },
      ],
      agencies: [...net.meta.agencies, { id: '2', name: 'רכבת ישראל', nameEn: 'Israel Railways' }],
    };
    const back = decodeMeta(encodeMeta(meta));
    expect(back).toEqual(meta);
    expect(back.stops.length).toBe(net.tt.stopCount);
    const [bus, , train] = back.routes;
    if (!bus || !train) throw new Error('routes missing');
    expect(routeDisplayName(bus)).toBe('1');
    expect(routeDisplayName(train)).toBe('תל אביב - באר שבע');
    expect(() => parseMeta({ ...meta, routes: [{ ...meta.routes[0], agency: 9 }] })).toThrow(
      /agency/,
    );
    expect(() => parseMeta({ ...meta, version: 2 })).toThrow(/version/);
    expect(() => parseMeta({ ...meta, stops: [{ name: 'x' }] })).toThrow(/stops\[0\]\.code/);
  });
});

describe('manifest format', () => {
  it('round-trips and checks the shape', async () => {
    const meta = await describeFile('meta.json.gz', await gzip(utf8Encode('{}')));
    const manifest: Manifest = {
      version: 1,
      builtAt: '2026-12-15T05:00:00Z',
      sources: {
        gtfs: {
          url: 'https://gtfs.mot.gov.il/gtfsfiles/israel-public-transportation.zip',
          updatedAt: '2026-12-14T22:00:00Z',
          fetchedAt: '2026-12-15T04:50:00Z',
        },
      },
      stopCount: 4,
      routeCount: 2,
      days: [
        { date: '2026-12-15', file: { ...meta, path: dayFileName('2026-12-15') } },
        { date: '2026-12-16', file: { ...meta, path: dayFileName('2026-12-16') } },
      ],
      meta,
    };
    expect(manifest.days[0]?.file.path).toBe('tt-20261215.bin.gz');
    expect(decodeManifest(encodeManifest(manifest))).toEqual(manifest);
    const withTrails = { ...manifest, trails: { ...meta, path: 'trails.bin.gz' } };
    expect(decodeManifest(encodeManifest(withTrails))).toEqual(withTrails);
    expect(() => parseManifest({ ...manifest, days: [...manifest.days].reverse() })).toThrow(
      /sorted/,
    );
    expect(() => parseManifest({ ...manifest, meta: { ...meta, sha256: 'xyz' } })).toThrow(/hex/);
  });
});

describe('trails format', () => {
  function samplePiece(): TrailPiece {
    // A 1 km piece going north, up 30 m and down 10 m, sampled every 50 m.
    const n = 21;
    const lat = Float64Array.from({ length: n }, (_, i) => 32.5 + (i * 50) / 110540);
    const lon = Float64Array.from({ length: n }, () => 35.2);
    const distM = Float64Array.from({ length: n }, (_, i) => i * 50);
    const ele = Array.from({ length: n }, (_, i) => (i <= 15 ? 100 + i * 2 : 130 - (i - 15) * 2));
    const climbFwdM = new Float64Array(n);
    for (let i = 1; i < n; i++)
      climbFwdM[i] = (climbFwdM[i - 1] ?? 0) + Math.max(0, (ele[i] ?? 0) - (ele[i - 1] ?? 0));
    const climbBwdM = new Float64Array(n);
    for (let i = n - 2; i >= 0; i--)
      climbBwdM[i] = (climbBwdM[i + 1] ?? 0) + Math.max(0, (ele[i] ?? 0) - (ele[i + 1] ?? 0));
    return {
      relationId: 1234567,
      name: 'שביל אדום #12',
      nameEn: 'Red trail #12',
      nameGenerated: true,
      colour: 'red',
      network: 'lwn',
      points: { lat, lon, distM, climbFwdM, climbBwdM },
    };
  }

  function sampleTrails(natureShare?: number): Trails {
    const piece = samplePiece();
    const section = (
      from: number,
      to: number,
      trailM: number,
      climbM: number,
      walkFromM: number,
      walkToM: number,
    ) => {
      const s: Section = {
        from,
        to,
        trailM,
        climbM,
        walkFromM,
        walkToM,
        minutes: Math.round(naismithMinutes(trailM + walkFromM + walkToM, climbM)),
      };
      return natureShare === undefined ? s : { ...s, natureShare };
    };
    const plain: TrailPiece = samplePiece();
    delete plain.nameEn;
    return {
      stopCount: 4,
      pieces: [
        piece,
        { ...plain, relationId: 99, name: 'Plain', nameGenerated: false, colour: '', network: '' },
      ],
      accessPoints: [
        {
          piece: 0,
          point: 2,
          stops: [
            { stop: 0, walkM: 120 },
            { stop: 1, walkM: 340.4 },
          ],
        },
        { piece: 0, point: 18, stops: [{ stop: 3, walkM: 800 }] },
      ],
      sections: [section(0, 1, 800, 26, 120, 800), section(1, 0, 800, 6, 800, 120)],
    };
  }

  it('round-trips through encode/decode', () => {
    const trails = sampleTrails();
    expect(checkTrails(trails)).toEqual([]);
    const bytes = encodeTrails(trails);
    const back = decodeTrails(bytes);
    expect(checkTrails(back)).toEqual([]);
    expect(encodeTrails(back)).toEqual(bytes);
    expect(back.stopCount).toBe(4);
    expect(back.sections).toEqual(trails.sections);
    expect(back.accessPoints[0]?.stops[1]?.walkM).toBe(340);
    const [p, q] = back.pieces;
    expect(p?.name).toBe('שביל אדום #12');
    expect(p?.nameEn).toBe('Red trail #12');
    expect(p?.nameGenerated).toBe(true);
    expect(q && 'nameEn' in q).toBe(false);
    const orig = trails.pieces[0]?.points;
    for (const [i, v] of (p?.points.lat ?? []).entries())
      expect(v).toBeCloseTo(orig?.lat[i] ?? NaN, 5);
    expect(Array.from(p?.points.distM ?? [])).toEqual(Array.from(orig?.distM ?? []));
    expect(Array.from(p?.points.climbFwdM ?? [])).toEqual(Array.from(orig?.climbFwdM ?? []));
    expect(Array.from(p?.points.climbBwdM ?? [])).toEqual(Array.from(orig?.climbBwdM ?? []));
    expect(back.sections[0] && 'natureShare' in back.sections[0]).toBe(false);
  });

  it('carries the optional nature share', () => {
    const back = decodeTrails(encodeTrails(sampleTrails(0.734)));
    expect(back.sections.map((s) => s.natureShare)).toEqual([0.73, 0.73]);
  });

  it('round-trips through gzip, and rejects other files', async () => {
    const bytes = encodeTrails(sampleTrails());
    expect(decodeTrails(await gunzip(await gzip(bytes)))).toEqual(decodeTrails(bytes));
    expect(() => decodeTrails(encodeTimetable(sample().tt))).toThrow(/not a trails file/);
  });

  it('finds broken invariants', () => {
    const t = sampleTrails();
    const [p0, p1] = t.pieces;
    const a1 = t.accessPoints[1];
    const s0 = t.sections[0];
    if (!p0 || !p1 || !a1 || !s0) throw new Error('sample broken');
    const bad: Trails = {
      ...t,
      pieces: [{ ...p0, name: '' }, p1],
      accessPoints: [{ piece: 0, point: 2, stops: [{ stop: 9, walkM: 1 }] }, a1],
      sections: [{ ...s0, climbM: 100 }],
    };
    const problems = checkTrails(bad).join('\n');
    expect(problems).toMatch(/empty name/);
    expect(problems).toMatch(/out of range/);
    expect(problems).toMatch(/climbM disagrees/);
  });
});
