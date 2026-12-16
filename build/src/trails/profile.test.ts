import { describe, expect, it } from 'vitest';
import { straight, line } from './fixtures.ts';
import { climbProfile, cumulativeClimb, fillGaps, resample } from './profile.ts';

describe('resample', () => {
  it('puts a point every 50 m plus the last point', () => {
    const s = resample(straight(0, 1020, 0, 300));
    expect(s.distM.map(Math.round)).toEqual([
      0, 50, 100, 150, 200, 250, 300, 350, 400, 450, 500, 550, 600, 650, 700, 750, 800, 850, 900,
      950, 1000, 1020,
    ]);
  });

  it("doesn't repeat the last point when a sample lands on it", () => {
    const s = resample(straight(0, 1000, 0, 250));
    expect(s.distM.at(-1)).toBeCloseTo(1000, 6);
    expect(s.distM.at(-2)).toBeCloseTo(950, 6);
  });

  it('measures distance along the original line, corners included', () => {
    const s = resample(line([0, 0], [30, 0], [30, 40]));
    expect(s.distM.map(Math.round)).toEqual([0, 50, 70]);
  });
});

describe('cumulativeClimb (5 m hysteresis)', () => {
  it('counts a steady climb in full once it passes 5 m', () => {
    expect(cumulativeClimb([0, 4, 8, 12, 16, 20, 25])).toEqual([0, 0, 8, 12, 16, 20, 25]);
  });

  it('counts small rises on a descent from their low point, and the whole of each', () => {
    // Down with two 7 m rises: 0 → -10 → -3 → -20 → -13 → -30: 14 m of climb.
    expect(cumulativeClimb([0, -10, -3, -20, -13, -30]).at(-1)).toBe(14);
    // A 4 m dip inside a climb doesn't end it: 0 → 10 → 6 → 20 is 20 m, not 10 + 14.
    expect(cumulativeClimb([0, 10, 6, 20]).at(-1)).toBe(20);
  });

  it('ignores noise smaller than the hysteresis', () => {
    expect(cumulativeClimb([100, 104, 100, 104, 101, 104, 100]).at(-1)).toBe(0);
  });

  it('counts each real climb after a descent', () => {
    // Up 20, down 20, up 20: 40 m of climb.
    expect(cumulativeClimb([0, 10, 20, 10, 0, 10, 20]).at(-1)).toBe(40);
  });

  it('resets the reference on a descent so the climb after it is counted from the bottom', () => {
    // Down 30 in small steps, then up 6: the 6 m climb counts.
    expect(cumulativeClimb([30, 26, 22, 18, 14, 10, 6, 2, 0, 6]).at(-1)).toBe(6);
  });
});

describe('climbProfile', () => {
  it('gives climb in both directions in the contract form', () => {
    const ele = [100, 150, 120, 200, 180];
    const { climbFwdM, climbBwdM } = climbProfile(ele);
    expect(climbFwdM).toEqual([0, 50, 50, 130, 130]);
    // Walking back from the end: 180 -> 200 (+20), -> 120, -> 150 (+30), -> 100.
    expect(climbBwdM).toEqual([50, 50, 20, 20, 0]);
    // Section 1 -> 3 forward: 130 - 50 = 80; backward 3 -> 1: climbBwd[1] - climbBwd[3] = 30.
    expect((climbFwdM[3] ?? 0) - (climbFwdM[1] ?? 0)).toBe(80);
    expect((climbBwdM[1] ?? 0) - (climbBwdM[3] ?? 0)).toBe(30);
  });
});

describe('fillGaps', () => {
  it('fills missing elevations from the nearest earlier value, or the first known one', () => {
    expect(fillGaps([NaN, 10, NaN, 30, NaN])).toEqual([10, 10, 10, 30, 30]);
    expect(fillGaps([NaN, NaN])).toEqual([0, 0]);
  });
});
