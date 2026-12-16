import { describe, expect, it } from 'vitest';
import { haversineMeters } from './geo.ts';

describe('haversineMeters', () => {
  it('is zero for identical points', () => {
    expect(haversineMeters(32, 35, 32, 35)).toBe(0);
  });

  it('is about 111.2 km per degree of latitude', () => {
    expect(haversineMeters(32, 35, 33, 35)).toBeCloseTo(111_195, -2);
  });
});
