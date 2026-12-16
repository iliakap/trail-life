import { describe, expect, it } from 'vitest';
import { isIsraelDst, shabbatCheck, shabbatEndsApprox, shabbatStartsApprox } from './shabbat.ts';

describe('isIsraelDst', () => {
  it('starts on the Friday before the last Sunday of March', () => {
    // 2026: the last Sunday of March is the 29th, so DST starts on Friday the 27th.
    expect(isIsraelDst('2026-03-26')).toBe(false);
    expect(isIsraelDst('2026-03-27')).toBe(true);
    expect(isIsraelDst('2026-03-28')).toBe(true);
  });
  it('ends on the last Sunday of October', () => {
    // 2026: the last Sunday of October is the 25th.
    expect(isIsraelDst('2026-10-24')).toBe(true);
    expect(isIsraelDst('2026-10-25')).toBe(false);
    expect(isIsraelDst('2026-12-19')).toBe(false);
    expect(isIsraelDst('2026-07-04')).toBe(true);
  });
});

describe('shabbat times', () => {
  it('are an hour later on the clock under DST', () => {
    expect(shabbatEndsApprox('2026-03-28') - shabbatEndsApprox('2026-03-21')).toBe(60);
    expect(shabbatEndsApprox('2026-10-17') - shabbatEndsApprox('2026-10-31')).toBe(60);
    expect(shabbatStartsApprox('2026-03-27')).toBe(shabbatStartsApprox('2026-03-20') + 60);
  });
  it('are biased late in winter and later in summer', () => {
    expect(shabbatEndsApprox('2026-12-19')).toBe(17 * 60 + 30);
    expect(shabbatEndsApprox('2027-01-16')).toBe(17 * 60 + 40);
    expect(shabbatEndsApprox('2026-06-20')).toBeGreaterThan(shabbatEndsApprox('2026-12-19'));
    expect(shabbatStartsApprox('2026-12-18')).toBeLessThan(shabbatEndsApprox('2026-12-19'));
  });
});

describe('shabbatCheck', () => {
  it('flags a Saturday first ride that leaves before Shabbat ends', () => {
    expect(shabbatCheck('2026-12-19', 6, [15 * 60 + 25, 16 * 60])).toEqual({
      kind: 'ends',
      time: shabbatEndsApprox('2026-12-19'),
    });
  });
  it('does not flag a Saturday ride after Shabbat ends, or a walk-only trip', () => {
    expect(shabbatCheck('2026-12-19', 6, [18 * 60])).toBeUndefined();
    expect(shabbatCheck('2026-12-19', 6, [])).toBeUndefined();
  });
  it('flags a Friday ride after candle-lighting, out or back, including past 24:00', () => {
    const starts = shabbatStartsApprox('2026-12-18');
    expect(shabbatCheck('2026-12-18', 5, [8 * 60], [starts + 5])).toEqual({
      kind: 'starts',
      time: starts,
    });
    expect(shabbatCheck('2026-12-18', 5, [starts])).toEqual({ kind: 'starts', time: starts });
    expect(shabbatCheck('2026-12-18', 5, [8 * 60], [24 * 60 + 20])).toEqual({
      kind: 'starts',
      time: starts,
    });
  });
  it('does not flag Friday rides before candle-lighting, or other weekdays', () => {
    expect(shabbatCheck('2026-12-18', 5, [8 * 60], [15 * 60])).toBeUndefined();
    expect(shabbatCheck('2026-12-17', 4, [15 * 60], [23 * 60])).toBeUndefined();
  });
});
