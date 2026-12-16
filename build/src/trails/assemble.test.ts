// The trail build's core on a small made-up network, and the naming rules (DESIGN §6.3 MVP).
import { describe, expect, it } from 'vitest';
import { checkTrails, decodeTrails, encodeTrails, MAX_ACCESS_WALK_M } from '@trail-transit/shared';
import { assembleTrails, type RelationInput } from './assemble.ts';
import { at, straight, xy } from './fixtures.ts';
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
