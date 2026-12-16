import { describe, expect, it } from 'vitest';
import { climbProfile } from './profile.ts';
import { cutSections } from './sections.ts';

// A piece with a point every 1 km: 0..30 km. It climbs 100 m between km 0 and 10, descends
// 200 m between km 10 and 20, and is flat after that.
const distM = Array.from({ length: 31 }, (_, i) => i * 1000);
const ele = distM.map((d) => (d <= 10000 ? d / 100 : d <= 20000 ? 100 - (d - 10000) / 50 : -100));
const { climbFwdM, climbBwdM } = climbProfile(ele);
const points = { distM, climbFwdM, climbBwdM };

describe('cutSections', () => {
  it('cuts every pair 3–25 km apart, in both directions, with the climb of each direction', () => {
    // Access points at km 0, 2, 5, 10, 20, 30 (given out of order); globals start at 100.
    const ap = [10, 0, 2, 5, 20, 30];
    const sections = cutSections(points, ap, 100);
    const g = (km: number) => 100 + ap.indexOf(km);
    const pairs = sections.map((s) => [s.from, s.to, s.trailM, s.climbM]);
    // 0-2 is too short, 0-30 / 2-30 / 5-30 too long, 10-30 and 20-30 are fine.
    const expected = [
      [0, 5],
      [0, 10],
      [0, 20],
      [2, 5],
      [2, 10],
      [2, 20],
      [5, 10],
      [5, 20],
      [5, 30],
      [10, 20],
      [10, 30],
      [20, 30],
    ];
    expect(sections).toHaveLength(expected.length * 2);
    for (const [a = 0, b = 0] of expected) {
      const len = (b - a) * 1000;
      const up = Math.max(0, Math.min(b, 10) - a) * 10; // climbing only below km 10
      const down = Math.max(0, Math.min(b, 20) - Math.max(a, 10)) * 20; // climb walking back
      expect(pairs).toContainEqual([g(a), g(b), len, up]);
      expect(pairs).toContainEqual([g(b), g(a), len, down]);
    }
  });

  it('uses the given length limits', () => {
    expect(cutSections(points, [0, 3, 6], 0, 3000, 3000)).toHaveLength(4);
    expect(cutSections(points, [0, 1], 0)).toEqual([]);
  });
});
