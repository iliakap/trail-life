import { describe, expect, it } from 'vitest';
import { shabbatCheck, shabbatEndsApprox } from './shabbat.ts';

describe('shabbatCheck', () => {
  it('flags a Saturday ride that leaves before Shabbat ends', () => {
    expect(shabbatCheck('2026-12-19', 6, 15 * 60 + 25)).toBe(shabbatEndsApprox('2026-12-19'));
  });
  it('does not flag a ride after Shabbat ends', () => {
    expect(shabbatCheck('2026-12-19', 6, 18 * 60)).toBeUndefined();
  });
  it('does not flag other weekdays or walk-only trips', () => {
    expect(shabbatCheck('2026-12-17', 4, 15 * 60)).toBeUndefined();
    expect(shabbatCheck('2026-12-19', 6, undefined)).toBeUndefined();
  });
  it('uses a later end in summer', () => {
    expect(shabbatEndsApprox('2026-06-20')).toBeGreaterThan(shabbatEndsApprox('2026-12-19'));
  });
});
