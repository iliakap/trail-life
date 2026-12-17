// Built-up land and natureShare (TECH_DESIGN §6.4), and generated names from features (§6.3).
import { describe, expect, it } from 'vitest';
import { areaKind, multipolygonProblem, type NamedLine, type NamedPoint } from '../osm.ts';
import { at, straight } from './fixtures.ts';
import {
  areaKm2,
  BuiltUpIndex,
  BuiltUpLand,
  builtUpPrefix,
  isOversized,
  natureShare,
} from './landuse.ts';
import { generatedNames, NameFeatureIndex } from './names.ts';

/** A closed ring through [x, y] corners (meters from ORIGIN), flat [lat, lon, …]. */
function ring(...corners: [number, number][]): number[] {
  const out: number[] = [];
  for (const [x, y] of [...corners, corners[0] ?? [0, 0]]) {
    const p = at(x, y);
    out.push(p.lat, p.lon);
  }
  return out;
}
const square = (x0: number, y0: number, x1: number, y1: number) =>
  ring([x0, y0], [x1, y0], [x1, y1], [x0, y1]);

describe('BuiltUpIndex', () => {
  it('tells inside from outside, holes included', () => {
    const index = new BuiltUpIndex([
      { rings: [square(0, 0, 1000, 1000)] },
      // A multipolygon: an outer ring split into two ways, and a hole.
      {
        rings: [
          ring([3000, 0], [4000, 0], [4000, 1000]).slice(0, -2),
          ring([4000, 1000], [3000, 1000], [3000, 0]).slice(0, -2),
          square(3400, 400, 3600, 600),
        ],
      },
    ]);
    const inside = (x: number, y: number) => index.contains(at(x, y).lat, at(x, y).lon);
    expect(inside(500, 500)).toBe(true);
    expect(inside(1500, 500)).toBe(false);
    expect(inside(3200, 200)).toBe(true);
    expect(inside(3500, 500)).toBe(false);
    expect(inside(-100, 500)).toBe(false);
  });

  it('bands big polygons without changing the answer', () => {
    // A 200-corner circle of radius 1 km.
    const corners: [number, number][] = Array.from({ length: 200 }, (_, k) => [
      1000 * Math.cos((k / 200) * 2 * Math.PI),
      1000 * Math.sin((k / 200) * 2 * Math.PI),
    ]);
    const index = new BuiltUpIndex([{ rings: [ring(...corners)] }]);
    for (const [x, y, want] of [
      [0, 0, true],
      [990, 0, true],
      [0, -990, true],
      [800, 800, false],
      [0, 1010, false],
    ] as const)
      expect(index.contains(at(x, y).lat, at(x, y).lon), `${String(x)},${String(y)}`).toBe(want);
  });
});

describe('BuiltUpLand (green inside towns)', () => {
  // A town (place polygon) 0..3000 m with a forest at 1000..2000 m, a residential block
  // inside the forest at 1400..1600 m, and a forest outside the town.
  const land = new BuiltUpLand({
    builtUp: [
      { rings: [square(0, 0, 3000, 3000)], kind: 'place' },
      { rings: [square(1400, 1400, 1600, 1600)], kind: 'landuse' },
    ],
    green: [{ rings: [square(1000, 1000, 2000, 2000)] }, { rings: [square(5000, 0, 6000, 1000)] }],
  });
  const inLand = (x: number, y: number) => {
    const p = at(x, y);
    return land.contains(p.lat, p.lon);
  };
  it('counts green land inside a place polygon as nature', () => {
    expect(inLand(500, 500)).toBe(true);
    expect(inLand(1200, 1200)).toBe(false);
  });
  it('keeps explicit built-up land use built-up, even on green land', () => {
    expect(inLand(1500, 1500)).toBe(true);
  });
  it('is nature outside the town, green or not', () => {
    expect(inLand(5500, 500)).toBe(false);
    expect(inLand(4000, 500)).toBe(false);
  });
});

describe('oversized built-up land use', () => {
  // A 3 × 3 km residential polygon (9 km²) with a forest in it, and a 1 × 1 km one beside it,
  // also with a forest.
  const large = { rings: [square(0, 0, 3000, 3000)], kind: 'landuse' as const };
  const small = { rings: [square(5000, 0, 6000, 1000)], kind: 'landuse' as const };
  const builtUp = [large, small];
  const green = [
    { rings: [square(1000, 1000, 2000, 2000)] },
    { rings: [square(5200, 200, 5800, 800)] },
  ];
  const inLand = (land: BuiltUpLand, x: number, y: number) => {
    const p = at(x, y);
    return land.contains(p.lat, p.lon);
  };
  it('measures areas', () => {
    expect(areaKm2(large)).toBeCloseTo(9, 1);
    expect(isOversized(large, 5)).toBe(true);
    expect(isOversized(small, 5)).toBe(false);
  });
  it('treats an oversized land use polygon like a place polygon, a normal one as built-up', () => {
    const land = new BuiltUpLand({ builtUp, green }, 5);
    expect(land.oversized).toBe(1);
    expect(inLand(land, 1500, 1500)).toBe(false);
    expect(inLand(land, 500, 500)).toBe(true);
    expect(inLand(land, 5500, 500)).toBe(true);
  });
  it('keeps every land use polygon built-up under a higher threshold', () => {
    const land = new BuiltUpLand({ builtUp, green }, 10);
    expect(land.oversized).toBe(0);
    expect(inLand(land, 1500, 1500)).toBe(true);
  });
});

describe('areaKind', () => {
  it('sorts tags into built-up land use, green land and place polygons', () => {
    expect(areaKind({ landuse: 'residential' })).toBe('landuse');
    expect(areaKind({ landuse: 'forest' })).toBe('green');
    expect(areaKind({ landuse: 'grass' })).toBeUndefined();
    expect(areaKind({ natural: 'scrub' })).toBe('green');
    expect(areaKind({ leisure: 'nature_reserve' })).toBe('green');
    expect(areaKind({ boundary: 'protected_area' })).toBe('green');
    expect(areaKind({ place: 'city' })).toBe('place');
    expect(areaKind({ leisure: 'park' })).toBeUndefined();
    expect(areaKind({ place: 'island' })).toBeUndefined();
    // Explicit built-up land use wins over everything.
    expect(areaKind({ landuse: 'residential', natural: 'scrub', place: 'town' })).toBe('landuse');
  });
});

describe('multipolygonProblem', () => {
  const has = (id: number) => id < 100;
  it('accepts members that close into rings, with an outer', () => {
    const ok = [
      { role: 'outer', refs: [1, 2, 3] },
      { role: 'outer', refs: [3, 4, 1] },
      { role: 'inner', refs: [5, 6, 7, 5] },
    ];
    expect(multipolygonProblem(ok, has)).toBeUndefined();
  });
  it('rejects missing members or nodes, no outer, and open rings', () => {
    expect(multipolygonProblem([{ role: 'outer', refs: undefined }], has)).toBe('missing');
    expect(multipolygonProblem([{ role: 'outer', refs: [1, 200, 1] }], has)).toBe('missing');
    expect(multipolygonProblem([{ role: 'inner', refs: [1, 2, 3, 1] }], has)).toBe('noOuter');
    expect(
      multipolygonProblem(
        [
          { role: 'outer', refs: [1, 2, 3] },
          { role: 'outer', refs: [3, 4, 5] },
        ],
        has,
      ),
    ).toBe('open');
  });
});

describe('natureShare', () => {
  it('is the share of the stretch outside built-up land, in whole percent', () => {
    // A 5 km line east, every 50 m; built-up from 1 km to 2 km.
    const line = straight(0, 5000, 0, 50);
    const index = new BuiltUpIndex([{ rings: [square(1000, -100, 2000, 100)] }]);
    const pre = builtUpPrefix(index, line.lat, line.lon);
    expect(natureShare(pre, 0, 100)).toBe(0.8);
    expect(natureShare(pre, 100, 0)).toBe(0.8);
    expect(natureShare(pre, 20, 40)).toBe(0);
    expect(natureShare(pre, 40, 100)).toBe(1);
    // Points 0..29, of which 20..29 are built-up: 2/3.
    expect(natureShare(pre, 0, 30)).toBe(0.67);
  });
});

describe('generated names', () => {
  const names = (he: string, en?: string) => ({ name: he, he, ...(en ? { en } : {}) });
  const streamAlong = (y: number, x0: number, x1: number, he: string, en?: string): NamedLine => {
    const l = straight(x0, x1, y, 200);
    return {
      kind: 'stream',
      names: names(he, en),
      coords: l.lat.flatMap((la, i) => [la, l.lon[i] ?? 0]),
    };
  };
  const point = (kind: NamedPoint['kind'], x: number, y: number, he: string, en?: string) => ({
    kind,
    names: names(he, en),
    ...at(x, y),
  });
  // The piece: 5 km east along y = 0.
  const piece = straight(0, 5000, 0, 50);
  const make = (lines: NamedLine[], points: NamedPoint[]) =>
    generatedNames('red', '12', piece.lat, piece.lon, new NameFeatureIndex({ lines, points }));

  it('1. a stream along at least 30% of the piece, within 300 m', () => {
    const lines = [
      streamAlong(200, 0, 2000, 'נחל כזיב', 'Nahal Kziv'),
      // Closer, but along only 20%.
      streamAlong(50, 3000, 4000, 'נחל אחר', 'Other Stream'),
      // Along all of it, but too far.
      streamAlong(400, 0, 5000, 'נחל רחוק'),
    ];
    expect(make(lines, [point('peak', 100, 100, 'הר')])).toEqual({
      name: 'שביל אדום · נחל כזיב',
      nameGenerated: true,
      nameEn: 'Red trail · Nahal Kziv',
      nameEnGenerated: true,
      level: 'stream',
      levelEn: 'stream',
    });
  });

  it('2. else the nearest peak or viewpoint within 1 km', () => {
    const points = [
      point('peak', 2500, 900, 'הר רחוק', 'Far Mountain'),
      point('viewpoint', 4000, -300, 'מצפור'),
      point('settlement', 100, 10, 'כפר'),
    ];
    // The English recipe uses only features with a (Latin) name:en: here a farther peak.
    expect(make([streamAlong(100, 0, 1000, 'נחל קצר')], points)).toMatchObject({
      name: 'שביל אדום · מצפור',
      nameEn: 'Red trail · Far Mountain',
      level: 'peak',
      levelEn: 'peak',
    });
  });

  it('runs the English recipe on English names only, down to the plain colour', () => {
    const lines = [streamAlong(100, 0, 5000, 'נחל כזיב', 'נחל כזיב')]; // name:en in Hebrew
    const points = [
      point('peak', 100, 100, 'הר'),
      point('settlement', 2500, -3000, 'צור הדסה', 'Tzur Hadassah'),
    ];
    expect(make(lines, points)).toMatchObject({
      name: 'שביל אדום · נחל כזיב',
      nameEn: 'Red trail near Tzur Hadassah',
      levelEn: 'settlement',
    });
    const none = generatedNames(
      'red',
      '',
      piece.lat,
      piece.lon,
      new NameFeatureIndex({ lines, points: [point('peak', 100, 100, 'הר')] }),
    );
    expect([none.name, none.nameEn, none.levelEn]).toEqual([
      'שביל אדום · נחל כזיב',
      'Red trail',
      'ref',
    ]);
  });

  it('3. else the nearest settlement within 10 km; 4. else the ref', () => {
    const points = [
      point('peak', 2500, 1500, 'הר'),
      point('settlement', 2500, -6000, 'צור הדסה', 'Tzur Hadassah'),
      point('settlement', 2500, 8000, 'כפר רחוק'),
    ];
    expect(make([], points)).toMatchObject({
      name: 'שביל אדום ליד צור הדסה',
      nameEn: 'Red trail near Tzur Hadassah',
      level: 'settlement',
    });
    expect(make([], [point('settlement', 2500, 12_000, 'רחוק')])).toMatchObject({
      name: 'שביל אדום #12',
      nameEn: 'Red trail #12',
      level: 'ref',
    });
  });
});
