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
import { checkDataset } from './dataset.ts';
import { compareStopIds, stopNumberingId } from './numbering.ts';
import { sampleDataset } from './testing.ts';
import { fallbackTrailName, sectionTiming } from './trails.ts';
import { backward, forward, UNREACHED_BACKWARD, UNREACHED_FORWARD } from './raptor.ts';
import { buildIndex, stopsNear } from './timetable-index.ts';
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
      numbering: '0123456789abcdef',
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
    expect(() => parseMeta({ ...meta, stops: [{ name: 'x' }] })).toThrow(/stops\[0\]\.stopId/);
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
      numbering: '0123456789abcdef',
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
      nameEnGenerated: true,
      colour: 'red',
      network: 'lwn',
      points: { lat, lon, distM, climbFwdM, climbBwdM },
    };
  }

  function sampleTrails(natureShare?: number): Trails {
    const piece = samplePiece();
    const section = (from: number, to: number, trailM: number, climbM: number) => {
      const s: Section = { from, to, trailM, climbM };
      return natureShare === undefined ? s : { ...s, natureShare };
    };
    const plain: TrailPiece = samplePiece();
    delete plain.nameEn;
    return {
      numbering: '0123456789abcdef',
      stopCount: 4,
      pieces: [
        piece,
        {
          ...plain,
          relationId: 99,
          name: 'Plain',
          nameGenerated: false,
          nameEnGenerated: false,
          colour: '',
          network: '',
        },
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
      sections: [section(0, 1, 800, 26), section(1, 0, 800, 6)],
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
    expect(back.numbering).toBe('0123456789abcdef');
    expect(back.sections).toEqual(trails.sections);
    expect(back.accessPoints[0]?.stops[1]?.walkM).toBe(340);
    const [p, q] = back.pieces;
    expect(p?.name).toBe('שביל אדום #12');
    expect(p?.nameEn).toBe('Red trail #12');
    expect(p?.nameGenerated).toBe(true);
    expect(p?.nameEnGenerated).toBe(true);
    expect(q && 'nameEn' in q).toBe(false);
    expect(q?.nameGenerated).toBe(false);
    expect(q?.nameEnGenerated).toBe(false);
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

describe('stop numbering', () => {
  it('orders numeric stop ids numerically and hashes the list', async () => {
    const ids = ['10', '9', 'A1', '100', '2'];
    expect([...ids].sort(compareStopIds)).toEqual(['2', '9', '10', '100', 'A1']);
    const id = await stopNumberingId(['2', '9', '10']);
    expect(id).toMatch(/^[0-9a-f]{16}$/);
    expect(await stopNumberingId(['2', '9', '10'])).toBe(id);
    expect(await stopNumberingId(['2', '9', '11'])).not.toBe(id);
    await expect(stopNumberingId(['9', '2'])).rejects.toThrow(/sorted/);
  });

  it('is stored in the timetable header', () => {
    const tt = { ...sample().tt, numbering: '00ff00ff12345678' };
    expect(decodeTimetable(encodeTimetable(tt)).numbering).toBe('00ff00ff12345678');
    expect(() => encodeTimetable({ ...tt, numbering: 'nope' })).toThrow(/numbering/);
  });
});

describe('trail names', () => {
  it('makes the MVP fallback in both languages', () => {
    expect(fallbackTrailName('red', '12')).toEqual({
      name: 'שביל אדום #12',
      nameEn: 'Red trail #12',
    });
    expect(fallbackTrailName('Blue', '')).toEqual({ name: 'שביל כחול', nameEn: 'Blue trail' });
    expect(fallbackTrailName('', '7')).toEqual({ name: 'שביל #7', nameEn: 'Trail #7' });
  });
});

describe('sectionTiming', () => {
  // One section from access point 0 (stops 0, 1) to access point 1 (stops 2, 3).
  const trails: Trails = {
    numbering: '0123456789abcdef',
    stopCount: 5,
    pieces: [],
    accessPoints: [
      {
        piece: 0,
        point: 0,
        stops: [
          { stop: 0, walkM: 200 }, // 3 min walk
          { stop: 1, walkM: 1000 }, // 15 min walk
        ],
      },
      {
        piece: 0,
        point: 10,
        stops: [
          { stop: 2, walkM: 400 }, // 6 min
          { stop: 3, walkM: 2000 }, // 30 min
        ],
      },
    ],
    sections: [{ from: 0, to: 1, trailM: 8000, climbM: 300 }],
  };
  const section = trails.sections[0] ?? { from: 0, to: 1, trailM: 0, climbM: 0 };
  const U = UNREACHED_FORWARD;
  const B = UNREACHED_BACKWARD;

  it('picks the stops that give the most time on the trail', () => {
    // Stop 0 at 10:00 -> trail at 10:03; stop 1 at 09:30 -> trail at 09:45: stop 1 wins.
    // Stop 2 leaves 17:00 -> trail end 16:54; stop 3 leaves 18:00 -> 17:30: stop 3 wins.
    const earliest = [600, 570, U, U, U];
    const latest = [B, B, 1020, 1080, B];
    const t = sectionTiming(trails, section, earliest, latest);
    expect(t).toEqual({
      fromStop: 1,
      walkFromM: 1000,
      arriveStop: 570,
      trailStart: 585,
      toStop: 3,
      walkToM: 2000,
      leaveStop: 1080,
      trailEnd: 1050,
      hikeMinutes: naismithMinutes(8000 + 1000 + 2000, 300), // 195
      margin: 1080 - 570 - 195,
    });
    expect((t?.trailEnd ?? 0) - (t?.trailStart ?? 0) - naismithMinutes(8000, 300)).toBe(t?.margin);
  });

  it('skips unreached and excluded stops, and gives null when an end has none', () => {
    const earliest = [600, U, U, U, U];
    const latest = [B, B, 1020, 1080, B];
    expect(
      sectionTiming(trails, section, earliest, latest, { toOk: (s) => s !== 3 }),
    ).toMatchObject({
      fromStop: 0,
      toStop: 2,
      hikeMinutes: naismithMinutes(8000 + 200 + 400, 300),
    });
    expect(sectionTiming(trails, section, [U, U, U, U, U], latest)).toBeNull();
    expect(sectionTiming(trails, section, earliest, latest, { fromOk: () => false })).toBeNull();
  });
});

describe('sample dataset and checkDataset', () => {
  it('produces four consistent files that decode', async () => {
    const ds = await sampleDataset();
    const paths = [...ds.files.keys()].sort();
    expect(paths).toEqual([
      'manifest.json',
      'meta.json.gz',
      'trails.bin.gz',
      'tt-20261215.bin.gz',
      'tt-20261218.bin.gz',
    ]);
    const manifest = decodeManifest(ds.files.get('manifest.json') ?? new Uint8Array());
    const read = async (path: string) => {
      const bytes = ds.files.get(path);
      if (!bytes) throw new Error(`missing ${path}`);
      const file = path === manifest.meta.path ? manifest.meta : manifest.trails;
      if (file?.path === path) expect(await sha256Hex(bytes)).toBe(file.sha256);
      return gunzip(bytes);
    };
    const meta = decodeMeta(await read(manifest.meta.path));
    const trails = decodeTrails(await read(manifest.trails?.path ?? ''));
    expect(checkTrails(trails)).toEqual([]);
    for (const d of manifest.days) {
      const bytes = ds.files.get(d.file.path) ?? new Uint8Array();
      expect(await sha256Hex(bytes)).toBe(d.file.sha256);
      expect(bytes.length).toBe(d.file.bytes);
      const day = decodeTimetable(await gunzip(bytes));
      expect(checkTimetable(day)).toEqual([]);
      expect(checkDataset(manifest, meta, trails, day)).toEqual([]);
    }
    expect(
      trails.pieces.map((p) => [p.name, p.nameGenerated, p.nameEn, p.nameEnGenerated]),
    ).toEqual([
      ['שביל אדום #12', true, 'Red trail #12', true],
      ['נחל דוגמה', false, 'Nahal Dugma', false],
    ]);
    expect(meta.stops.map((s) => s.stopId)).toEqual(
      [...meta.stops.map((s) => s.stopId)].sort(compareStopIds),
    );
  });

  it('has hikes you can reach from Azrieli and get home from', async () => {
    const ds = await sampleDataset();
    const day = ds.days[0];
    if (!day) throw new Error('no day');
    const ix = buildIndex(day);
    const near = stopsNear(ix, 32.0745, 34.7918, 1000);
    const out = forward(
      ix,
      near.map((n) => ({ stop: n.stop, time: 420 + n.minutes, walkMinutes: n.minutes })),
    );
    const back = backward(
      ix,
      near.map((n) => ({ stop: n.stop, time: 1320 - n.minutes, walkMinutes: n.minutes })),
    );
    const feasible = ds.trails.sections
      .map((s) => sectionTiming(ds.trails, s, out.best, back.best))
      .filter((t) => t !== null && t.margin >= 0);
    expect(feasible.length).toBe(ds.trails.sections.length);
  });

  it('reports files from different builds', async () => {
    const ds = await sampleDataset();
    const day = ds.days[0];
    if (!day) throw new Error('no day');
    const other = '0000000000000000';
    expect(checkDataset(ds.manifest, { ...ds.meta, numbering: other }).join('\n')).toMatch(
      /meta uses stop numbering/,
    );
    expect(checkDataset(ds.manifest, undefined, { ...ds.trails, stopCount: 3 }).join('\n')).toMatch(
      /trails has 3 stops/,
    );
    expect(
      checkDataset(ds.manifest, undefined, undefined, { ...day, numbering: other }).join('\n'),
    ).toMatch(/timetable 2026-12-15 uses/);
    expect(
      checkDataset(ds.manifest, undefined, undefined, { ...day, date: 20261216 }).join('\n'),
    ).toMatch(/not one of the manifest/);
  });
});
