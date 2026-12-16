import { describe, expect, it } from 'vitest';
import { line, straight, xy } from './fixtures.ts';
import { joinWays, lineLength, type Line } from './join.ts';

const ends = (l: Line) => {
  const a = xy(l.lat[0] ?? 0, l.lon[0] ?? 0);
  const b = xy(l.lat.at(-1) ?? 0, l.lon.at(-1) ?? 0);
  return [Math.round(a.x), Math.round(a.y), Math.round(b.x), Math.round(b.y)];
};
const reversed = (l: Line): Line => ({ lat: [...l.lat].reverse(), lon: [...l.lon].reverse() });

describe('joinWays', () => {
  it('joins ways listed out of order and in opposite directions', () => {
    const a = straight(0, 1000);
    const b = reversed(straight(1000, 2000)); // runs 2000 -> 1000
    const c = reversed(straight(2000, 3000)); // runs 3000 -> 2000
    const lines = joinWays([b, a, c]);
    expect(lines).toHaveLength(1);
    const l = lines[0] as Line;
    expect(lineLength(l)).toBeCloseTo(3000, 0);
    // One end at 0, the other at 3000, and no repeated point at the joins.
    expect([ends(l)[0], ends(l)[2]].sort((x, y) => (x ?? 0) - (y ?? 0))).toEqual([0, 3000]);
    expect(l.lat.length).toBe(a.lat.length + b.lat.length + c.lat.length - 2);
  });

  it('bridges a gap under 30 m with a straight segment', () => {
    const lines = joinWays([straight(0, 1000), straight(1020, 2000)]);
    expect(lines).toHaveLength(1);
    expect(lineLength(lines[0] as Line)).toBeCloseTo(2000, 0);
  });

  it('bridges a sideways gap under 30 m too', () => {
    const lines = joinWays([straight(0, 1000), straight(1000, 2000, 25)]);
    expect(lines).toHaveLength(1);
  });

  it("doesn't bridge a gap of 30 m or more", () => {
    const lines = joinWays([straight(0, 1000), straight(1030, 2000)]);
    expect(lines).toHaveLength(2);
    expect(lines.map(lineLength).map(Math.round)).toEqual([1000, 970]);
  });

  it('joins a loop into one line whose ends meet, using each way once', () => {
    const lines = joinWays([
      line([0, 0], [1000, 0]),
      line([1000, 0], [500, 800]),
      line([0, 0], [500, 800]), // listed against the loop's direction
    ]);
    expect(lines).toHaveLength(1);
    const l = lines[0] as Line;
    const [x0, y0, x1, y1] = ends(l);
    expect([x0, y0]).toEqual([x1, y1]);
    expect(l.lat.length).toBe(4);
    expect(lineLength(l)).toBeCloseTo(1000 + 2 * Math.hypot(500, 800), 0);
  });

  it('keeps going along the main line at a junction, in member order', () => {
    // Main line 0 -> 1000 -> 2000 and a side branch leaving at 1000. Both touch the end of the
    // first way; the tie goes to the way next to it in member order, the main line.
    const main1 = straight(0, 1000);
    const main2 = straight(1000, 2000);
    const branch = line([1000, 0], [1000, 700]);
    const lines = joinWays([main1, main2, branch]);
    expect(lines.map(lineLength).map(Math.round)).toEqual([2000, 700]);
  });

  it('prefers a touching way over a bridged one', () => {
    const lines = joinWays([straight(0, 1000), straight(1010, 1500, 0), straight(1000, 2000, 0)]);
    // The touching way (1000 -> 2000) continues the line; the other one is left over.
    expect(lines.map(lineLength).map(Math.round)).toEqual([2000, 490]);
  });

  it('drops ways with fewer than two points', () => {
    expect(joinWays([line([0, 0])])).toEqual([]);
  });
});
