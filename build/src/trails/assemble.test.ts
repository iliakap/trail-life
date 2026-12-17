// The trail build's core on a small made-up network, and the naming rules (TECH_DESIGN §6.3 MVP).
import { describe, expect, it } from 'vitest';
import {
  checkTrails,
  decodeTrails,
  encodeTrails,
  MAX_ACCESS_WALK_M,
  sectionTiming,
} from '@trail-transit/shared';
import { assembleTrails, type RelationInput } from './assemble.ts';
import { at, line, straight, xy } from './fixtures.ts';
import { namingProblems, pieceNames, trailColour } from './names.ts';

const reversed = (l: { lat: number[]; lon: number[] }) => ({
  lat: [...l.lat].reverse(),
  lon: [...l.lon].reverse(),
});

// Four 10 km trails running east, 5 km apart, each in two ways (the second reversed).
const trail = (id: number, y: number, tags: Record<string, string>): RelationInput => ({
  id,
  tags: { type: 'route', route: 'hiking', ...tags },
  ways: [straight(0, 5000, y), reversed(straight(5000, 10000, y))],
});
const relations: RelationInput[] = [
  trail(4, 15000, { 'name:en': 'English Only Trail' }),
  trail(1, 0, {
    name: 'שביל הבדיקה',
    'name:en': 'Test Trail',
    'osmc:symbol': 'blue:white:blue_stripe',
  }),
  trail(2, 5000, { 'osmc:symbol': 'red:white:red_stripe', ref: '12', network: 'lwn' }),
  trail(3, 10000, {}),
  // A short relation (< 1 km) is dropped.
  { id: 5, tags: { name: 'קצר' }, ways: [straight(0, 800, 20000)] },
];
// Stops 100 m north of each trail at km 0, 4 and 9.
const stops = [0, 5000, 10000, 15000, 20000].flatMap((y) =>
  [0, 4000, 9000].map((x) => at(x, y + 100)),
);
// Ground rising 1 m per 100 m east.
const dem = { elevation: (lat: number, lon: number) => xy(lat, lon).x / 100 };

describe('assembleTrails', () => {
  const { trails, stats } = assembleTrails(
    relations,
    { numbering: '0123456789abcdef', stops },
    dem,
  );

  it('builds valid, encodable trails', () => {
    expect(checkTrails(trails)).toEqual([]);
    // Values are pre-rounded, so a round trip through the file changes nothing.
    expect(decodeTrails(encodeTrails(trails))).toEqual(trails);
    expect(trails.stopCount).toBe(stops.length);
  });

  it('joins each relation into one piece in relation order and cuts sections both ways', () => {
    expect(trails.pieces.map((p) => p.relationId)).toEqual([1, 2, 3, 4]);
    expect(stats.relationsOneLine).toBe(5);
    expect(stats.piecesMin1km).toBe(4);
    for (const p of trails.pieces) {
      // Within 0.2%: the fixture's east-west scale is exact only at the origin's latitude.
      expect(Math.abs((p.points.distM.at(-1) ?? 0) - 10000)).toBeLessThan(20);
      // 100 m up going east, counted in 5 m steps (the hysteresis), so the last few may be lost.
      expect(p.points.climbFwdM.at(-1)).toBeGreaterThan(94);
      expect(p.points.climbFwdM.at(-1)).toBeLessThanOrEqual(100);
      expect(p.points.climbBwdM[0]).toBe(0); // nothing to climb going west
    }
    // Access points at km 0, 4, 9 on each piece: pairs 0-4, 0-9, 4-9 (5 km), both directions.
    expect(trails.accessPoints).toHaveLength(12);
    expect(trails.sections).toHaveLength(24);
    for (const a of trails.accessPoints) {
      expect(a.stops).toHaveLength(1);
      expect(a.stops[0]?.walkM).toBeCloseTo(130, -1);
      expect(a.stops[0]?.walkM).toBeLessThanOrEqual(MAX_ACCESS_WALK_M);
    }
    const east = trails.sections.filter(
      (s) => (trails.accessPoints[s.from]?.point ?? 0) < (trails.accessPoints[s.to]?.point ?? 0),
    );
    expect(east.every((s) => s.climbM > 0)).toBe(true);
    expect(trails.sections.filter((s) => !east.includes(s)).every((s) => s.climbM === 0)).toBe(
      true,
    );
  });

  it('names every piece, flagging the generated ones', () => {
    const names = trails.pieces.map((p) => [p.name, p.nameGenerated, p.nameEn, p.nameEnGenerated]);
    expect(names).toEqual([
      ['שביל הבדיקה', false, 'Test Trail', false],
      ['שביל אדום #12', true, 'Red trail #12', true],
      ['שביל', true, 'Trail', true],
      ['English Only Trail', false, 'English Only Trail', false],
    ]);
    expect(trails.pieces.map((p) => p.colour)).toEqual(['blue', 'red', '', '']);
    expect(namingProblems(trails.pieces)).toEqual([]);
    expect(stats.generatedNames).toBe(2);
  });
});

describe('assembleTrails on a closed loop', () => {
  // A 12 km square ring (3 km sides) starting at the south-west corner, in two ways, with stops
  // 100 m outside it at 0, 1.5, 4.5, 7.5 and 10.4 km along.
  const ring: RelationInput = {
    id: 7,
    tags: { name: 'טבעת' },
    ways: [line([0, 0], [3000, 0], [3000, 3000]), line([3000, 3000], [0, 3000], [0, 0])],
  };
  const ringStops = [at(-70, -70), at(1500, -100), at(3100, 1500), at(1500, 3100), at(-100, 1600)];
  const { trails, stats } = assembleTrails(
    [ring],
    { numbering: '0123456789abcdef', stops: ringStops },
    { elevation: (lat, lon) => xy(lat, lon).y / 10 }, // 300 m up going north
  );
  const piece = trails.pieces[0];
  const pts = piece?.points;
  // The lap is shorter than LOOP_REPEAT_M, so all of it is repeated: point lapPoints is point 0.
  const lapPoints = ((pts?.lat.length ?? 1) - 1) / 2;
  const lapM = 12000;

  it('stores the ring with its start repeated after the end, and stays valid', () => {
    expect(stats.loops).toBe(1);
    expect(trails.pieces).toHaveLength(1);
    expect(checkTrails(trails)).toEqual([]);
    expect(decodeTrails(encodeTrails(trails))).toEqual(trails);
    // Shorter than LOOP_REPEAT_M: the whole lap is repeated, so the line goes round twice.
    const n = pts?.lat.length ?? 0;
    expect((n - 1) % 2).toBe(0);
    const half = (n - 1) / 2;
    expect(lapPoints).toBe(half);
    expect(pts?.lat[half]).toBe(pts?.lat[0]);
    expect(pts?.lon[n - 1]).toBe(pts?.lon[0]);
    expect(Math.abs((pts?.distM[half] ?? 0) - lapM)).toBeLessThan(30);
    expect(pts?.distM[n - 1]).toBe(2 * (pts?.distM[half] ?? 0));
    // Climb continues: the second lap climbs as much as the first.
    const up1 = pts?.climbFwdM[half] ?? 0;
    expect(up1).toBeGreaterThan(250);
    expect(Math.abs((pts?.climbFwdM[n - 1] ?? 0) - 2 * up1)).toBeLessThanOrEqual(5);
    expect(Math.abs(stats.pieceKm - lapM / 1000)).toBeLessThan(0.03);
  });

  it('cuts sections across the seam, at most one lap, each path once', () => {
    const half = lapPoints;
    const keys = new Set<string>();
    for (const sec of trails.sections) {
      const a = trails.accessPoints[sec.from]?.point ?? 0;
      const b = trails.accessPoints[sec.to]?.point ?? 0;
      expect(sec.trailM).toBeLessThanOrEqual((pts?.distM[half] ?? 0) + 0.5);
      // The same walk on the ground: start, end (both modulo the lap), direction and length.
      const key = `${String(a % half)}>${String(b % half)}:${String(a < b)}:${String(sec.trailM)}`;
      expect(keys.has(key), key).toBe(false);
      keys.add(key);
    }
    // 5 access points: 17 arcs of 3–25 km between two of them (of the 20, 0–1.5, 0–10.4 and
    // 7.5–10.4 are too short one way round), plus a full lap from each, all in both directions.
    expect(trails.sections).toHaveLength(44);
    expect(stats.seamSections).toBeGreaterThan(0);
    // From 10.4 km across the start to 1.5 km: 3.1 km, both ways.
    const apAt = (km: number, twin: boolean) =>
      trails.accessPoints.findIndex(
        (x) =>
          x.point >= (twin ? half : 0) &&
          x.point < (twin ? 2 * half + 1 : half) &&
          Math.abs((pts?.distM[x.point] ?? 0) - (twin ? lapM : 0) - km * 1000) < 100,
      );
    const across = trails.sections.find(
      (x) => x.from === apAt(10.4, false) && x.to === apAt(1.5, true),
    );
    expect(across?.trailM).toBeCloseTo(3100, -2);
    expect(
      trails.sections.find((x) => x.from === apAt(1.5, true) && x.to === apAt(10.4, false)),
    ).toBeDefined();
    // A full lap from the stop at 4.5 km back to it.
    const lap = trails.sections.find(
      (x) => x.from === apAt(4.5, false) && x.to === apAt(4.5, true),
    );
    expect(lap?.trailM).toBeCloseTo(lapM, -2);
    // Timing a seam section uses the twin's stops, the same as the original's.
    expect(trails.accessPoints[apAt(1.5, true)]?.stops).toEqual(
      trails.accessPoints[apAt(1.5, false)]?.stops,
    );
    const t = across && sectionTiming(trails, across, [0, 0, 0, 0, 0], [999, 999, 999, 999, 999]);
    expect(t?.fromStop).toBe(4);
    expect(t?.toStop).toBe(1);
  });
});

describe('names', () => {
  it('takes the colour from osmc:symbol, else the colour tag', () => {
    expect(trailColour({ 'osmc:symbol': 'Green:white:green_bar' })).toBe('green');
    expect(trailColour({ colour: 'Black' })).toBe('black');
    expect(trailColour({ 'osmc:symbol': ':white', colour: 'red' })).toBe('red');
    expect(trailColour({})).toBe('');
  });

  it('prefers name, then name:he, then name:en; generates only without any', () => {
    expect(pieceNames({ name: 'א', 'name:he': 'ב', 'name:en': 'C' })).toEqual({
      name: 'א',
      nameGenerated: false,
      nameEn: 'C',
      nameEnGenerated: false,
    });
    expect(pieceNames({ 'name:he': 'ב' })).toEqual({
      name: 'ב',
      nameGenerated: false,
      nameEnGenerated: false,
    });
    expect(pieceNames({ name: '  ', 'osmc:symbol': 'black:white:black_stripe' })).toEqual({
      name: 'שביל שחור',
      nameGenerated: true,
      nameEn: 'Black trail',
      nameEnGenerated: true,
    });
  });

  it('flags names whose generated flag is wrong', () => {
    const base = {
      relationId: 1,
      colour: 'red',
      network: '',
      points: { lat: [], lon: [], distM: [], climbFwdM: [], climbBwdM: [] },
    } as never;
    const piece = (o: object) =>
      ({ ...(base as object), ...o }) as Parameters<typeof namingProblems>[0][number];
    expect(
      namingProblems([
        piece({ name: 'שביל אדום #3', nameGenerated: false, nameEnGenerated: false }),
      ]),
    ).toHaveLength(1);
    expect(
      namingProblems([piece({ name: 'שביל אדום', nameGenerated: true, nameEnGenerated: false })]),
    ).toHaveLength(1);
    expect(
      namingProblems([piece({ name: '', nameGenerated: false, nameEnGenerated: false })]),
    ).toHaveLength(1);
  });
});
