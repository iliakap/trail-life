import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  areaFor,
  coversIsrael,
  createHoverChannel,
  debounce,
  ISRAEL,
  newCommand,
  readBrowseHistory,
  REGIONS,
  regionById,
  sameArea,
  sameView,
  withBrowseHistory,
  type Bounds,
} from './browse.ts';

const inside = (b: Bounds, outer: Bounds) =>
  b.south >= outer.south && b.west >= outer.west && b.north <= outer.north && b.east <= outer.east;

describe('regions', () => {
  it('are well-formed boxes inside the country, with distinct ids', () => {
    expect(new Set(REGIONS.map((r) => r.id)).size).toBe(REGIONS.length);
    for (const r of REGIONS) {
      expect(r.bounds.south, r.id).toBeLessThan(r.bounds.north);
      expect(r.bounds.west, r.id).toBeLessThan(r.bounds.east);
      expect(inside(r.bounds, ISRAEL), r.id).toBe(true);
      expect(coversIsrael(r.bounds), r.id).toBe(false);
    }
  });

  it('put known places in the right region', () => {
    const at = (lat: number, lon: number) =>
      REGIONS.filter(
        (r) =>
          lat >= r.bounds.south &&
          lat <= r.bounds.north &&
          lon >= r.bounds.west &&
          lon <= r.bounds.east,
      ).map((r) => r.id);
    expect(at(33.0, 35.5)).toContain('north'); // Upper Galilee
    expect(at(32.75, 35.0)).toContain('carmel'); // Mount Carmel
    expect(at(31.78, 35.1)).toContain('jerusalem'); // Jerusalem Hills
    expect(at(31.45, 35.38)).toContain('judean'); // Ein Gedi
    expect(at(30.6, 34.8)).toContain('negev'); // Mitzpe Ramon
    expect(at(29.55, 34.95)).toContain('arava'); // Eilat
    expect(at(31.9, 34.9)).toContain('center'); // Modiin area
  });

  it('are found by id', () => {
    expect(regionById('negev')?.id).toBe('negev');
    expect(regionById('mars')).toBeUndefined();
    expect(regionById(undefined)).toBeUndefined();
  });
});

describe('area of a view', () => {
  it('is no area when the view shows the whole country (or just about)', () => {
    expect(coversIsrael(ISRAEL)).toBe(true);
    expect(areaFor({ south: 28, west: 33, north: 34, east: 37 })).toBeUndefined();
    expect(areaFor({ ...ISRAEL, north: ISRAEL.north - 0.01 })).toBeUndefined();
  });

  it('is the view, rounded, when part of the country is out of sight', () => {
    expect(areaFor({ south: 31.12345, west: 34.98765, north: 31.9, east: 35.4 })).toEqual({
      south: 31.123,
      west: 34.988,
      north: 31.9,
      east: 35.4,
    });
    expect(areaFor({ ...ISRAEL, north: 33 })).toBeDefined();
  });

  it('compares areas and views', () => {
    const a = { south: 1, west: 2, north: 3, east: 4 };
    expect(sameArea(a, { ...a })).toBe(true);
    expect(sameArea(a, { ...a, east: 5 })).toBe(false);
    expect(sameArea(undefined, undefined)).toBe(true);
    expect(sameArea(a, undefined)).toBe(false);
    const v = { center: [35, 31.5] as [number, number], zoom: 8 };
    expect(sameView(v, { center: [35, 31.5], zoom: 8 })).toBe(true);
    expect(sameView(v, { center: [35, 31.5], zoom: 9 })).toBe(false);
    expect(sameView(undefined, v)).toBe(false);
  });
});

describe('debounce', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('calls once with the last value after the quiet time, and not after cancel', () => {
    vi.useFakeTimers();
    const fn = vi.fn();
    const d = debounce(fn, 400);
    d.call(1);
    vi.advanceTimersByTime(300);
    d.call(2);
    vi.advanceTimersByTime(399);
    expect(fn).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(fn).toHaveBeenCalledTimes(1);
    expect(fn).toHaveBeenCalledWith(2);
    d.call(3);
    d.cancel();
    vi.advanceTimersByTime(1000);
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it('tells whether a call is waiting', () => {
    vi.useFakeTimers();
    const d = debounce(() => undefined, 400);
    expect(d.pending()).toBe(false);
    d.call(1);
    expect(d.pending()).toBe(true);
    vi.advanceTimersByTime(400);
    expect(d.pending()).toBe(false);
    d.call(2);
    d.cancel();
    expect(d.pending()).toBe(false);
  });
});

describe('map commands', () => {
  const fit = (seq: number) => ({ seq, kind: 'fit' as const });

  it('skips the command that was current when the map was made (no replay on remount)', () => {
    // Made while command 3 was current: seen starts at 3.
    expect(newCommand(fit(3), 3)).toBeUndefined();
  });

  it('carries out a command asked for later, once', () => {
    const c = fit(4);
    expect(newCommand(c, 3)).toBe(c);
    // After carrying it out, seen is 4: the same command (a re-render) is not done again.
    expect(newCommand(c, 4)).toBeUndefined();
  });

  it('has nothing to do without a command', () => {
    expect(newCommand(undefined, 0)).toBeUndefined();
    expect(newCommand(fit(1), 0)?.seq).toBe(1);
  });
});

describe('hover channel', () => {
  it('tells subscribers about changes only, until they unsubscribe', () => {
    const h = createHoverChannel();
    const seen: (number | undefined)[] = [];
    const off = h.subscribe((s) => seen.push(s));
    h.set(3);
    h.set(3);
    h.set(undefined);
    off();
    h.set(4);
    expect(seen).toEqual([3, undefined]);
    expect(h.get()).toBe(4);
  });
});

describe('history state', () => {
  const view = { center: [35.2, 31.7] as [number, number], zoom: 9.5 };
  const area = { south: 31.5, west: 34.9, north: 31.9, east: 35.4 };

  it('round-trips, keeping other keys', () => {
    const s = withBrowseHistory({ other: 1 }, { view, area, region: 'jerusalem' });
    expect(s).toEqual({ other: 1, browse: { view, area, region: 'jerusalem' } });
    expect(readBrowseHistory(s)).toEqual({ view, area, region: 'jerusalem' });
    expect(withBrowseHistory(s, undefined)).toEqual({ other: 1 });
    expect(withBrowseHistory({ browse: { view } }, undefined)).toBeNull();
  });

  it('ignores missing or broken entries', () => {
    expect(readBrowseHistory(null)).toBeUndefined();
    expect(readBrowseHistory({})).toBeUndefined();
    expect(readBrowseHistory({ browse: { view: { center: [1], zoom: 3 } } })).toBeUndefined();
    expect(readBrowseHistory({ browse: { view, area: { south: 'x' }, region: 'mars' } })).toEqual({
      view,
    });
  });
});
