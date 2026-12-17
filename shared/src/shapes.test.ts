import { describe, expect, it } from 'vitest';
import { checkDataset } from './dataset.ts';
import type { Manifest } from './manifest.ts';
import {
  decodeShapes,
  encodeShapes,
  findPair,
  legPath,
  pairPath,
  quantize,
  type ShapePairInput,
} from './shapes.ts';

const NUMBERING = '0123456789abcdef';
// Five stops along a street running east, 0.01° (about 950 m) apart.
const stopLat = [32.0, 32.0, 32.0, 32.0, 32.0];
const stopLon = [34.8, 34.81, 34.82, 34.83, 34.84];
const qLat = stopLat.map(quantize);
const qLon = stopLon.map(quantize);

/** A pair's polyline: from near stop a to near stop b with a bend north in the middle. */
function bent(a: number, b: number): ShapePairInput {
  const la = qLat[a] ?? 0;
  const lb = qLat[b] ?? 0;
  const oa = qLon[a] ?? 0;
  const ob = qLon[b] ?? 0;
  return {
    a,
    b,
    lat: [la + 3, Math.round((la + lb) / 2) + 200, lb + 3],
    lon: [oa - 2, Math.round((oa + ob) / 2), ob + 1],
  };
}

const pairs = [bent(2, 3), bent(0, 1), bent(1, 2), bent(3, 2), bent(2, 4)];

describe('shapes format', () => {
  it('round-trips pairs and their points', () => {
    const bytes = encodeShapes(NUMBERING, qLat, qLon, pairs);
    const s = decodeShapes(bytes);
    expect(s.numbering).toBe(NUMBERING);
    expect(s.stopCount).toBe(5);
    expect([...s.pairA]).toEqual([0, 1, 2, 2, 3]);
    expect([...s.pairB]).toEqual([1, 2, 3, 4, 2]);
    for (const p of pairs) {
      const i = findPair(s, p.a, p.b);
      expect(i).toBeGreaterThanOrEqual(0);
      const path = pairPath(s, i, stopLat, stopLon);
      expect(path.lat.map(quantize)).toEqual(p.lat);
      expect(path.lon.map(quantize)).toEqual(p.lon);
    }
    expect(findPair(s, 1, 0)).toBe(-1);
    expect(findPair(s, 4, 3)).toBe(-1);
    // Deterministic: the input order doesn't matter.
    expect(encodeShapes(NUMBERING, qLat, qLon, [...pairs].reverse())).toEqual(bytes);
  });

  it('rejects a bad file and bad input', () => {
    const bytes = encodeShapes(NUMBERING, qLat, qLon, pairs);
    expect(() => decodeShapes(bytes.subarray(0, bytes.length - 3))).toThrow(/shapes/);
    const bad = bytes.slice();
    bad[0] = 0;
    expect(() => decodeShapes(bad)).toThrow(/not a shapes file/);
    expect(() => decodeShapes(Uint8Array.from([...bytes, 0]))).toThrow(/trailing/);
    expect(() => encodeShapes(NUMBERING, qLat, qLon, [bent(0, 1), bent(0, 1)])).toThrow(/twice/);
    expect(() => encodeShapes(NUMBERING, qLat, qLon, [{ ...bent(0, 1), b: 0 }])).toThrow(
      /one stop/,
    );
    expect(() => encodeShapes(NUMBERING, qLat, qLon, [{ ...bent(0, 1), b: 9 }])).toThrow(/range/);
  });

  it('is checked against the manifest (numbering, stop count)', () => {
    const manifest = { numbering: NUMBERING, stopCount: 5, routeCount: 1, days: [] };
    const s = decodeShapes(encodeShapes(NUMBERING, qLat, qLon, pairs));
    const m = manifest as unknown as Manifest;
    expect(checkDataset(m, undefined, undefined, undefined, s)).toEqual([]);
    expect(
      checkDataset({ ...m, numbering: 'ffffffffffffffff' }, undefined, undefined, undefined, s),
    ).toEqual([expect.stringContaining('shapes uses stop numbering')]);
    expect(checkDataset({ ...m, stopCount: 6 }, undefined, undefined, undefined, s)).toEqual([
      expect.stringContaining('shapes has 5 stops'),
    ]);
  });
});

describe('legPath', () => {
  const s = decodeShapes(encodeShapes(NUMBERING, qLat, qLon, pairs));
  const pts = (line: number[]) =>
    Array.from({ length: line.length / 2 }, (_, i) => [line[2 * i] ?? 0, line[2 * i + 1] ?? 0]);
  const meters = (a: number[], lat: number, lon: number) =>
    Math.hypot(((a[0] ?? 0) - lat) * 110_540, ((a[1] ?? 0) - lon) * 94_400);

  it('joins the pairs of an A→B ride: starts near A, ends near B, follows the bends', () => {
    const p = legPath(s, [0, 1, 2, 3], stopLat, stopLon);
    expect(p).toMatchObject({ shaped: 3, straight: 0 });
    const line = pts(p.line);
    expect(meters(line[0] ?? [], stopLat[0] ?? 0, stopLon[0] ?? 0)).toBeLessThan(100);
    expect(meters(line[line.length - 1] ?? [], stopLat[3] ?? 0, stopLon[3] ?? 0)).toBeLessThan(100);
    // The bend north of each pair is on the line.
    expect(line.filter((c) => (c[0] ?? 0) > 32.0019).length).toBe(3);
  });

  it('goes straight where a pair has no polyline, and without shapes at all', () => {
    const p = legPath(s, [2, 3, 4], stopLat, stopLon); // 3→4 has none
    expect(p).toMatchObject({ shaped: 1, straight: 1 });
    const line = pts(p.line);
    expect(line[line.length - 1]).toEqual([stopLat[4], stopLon[4]]);
    expect(legPath(undefined, [0, 1, 2], stopLat, stopLon)).toEqual({
      line: [32, 34.8, 32, 34.81, 32, 34.82],
      shaped: 0,
      straight: 2,
    });
  });

  it('handles a loop that serves a stop twice (out and back), by position', () => {
    // 1 → 2 → 3 → 2 → 4: stop 2 is visited on the way out and on the way back.
    const whole = legPath(s, [1, 2, 3, 2, 4], stopLat, stopLon);
    expect(whole).toMatchObject({ shaped: 4, straight: 0 });
    // Boarding at the second visit of 2 (positions 3..4) draws only 2 → 4.
    const tail = legPath(s, [2, 4], stopLat, stopLon);
    expect(tail).toMatchObject({ shaped: 1, straight: 0 });
    expect(pts(tail.line)).toEqual(pts(whole.line).slice(-3));
    // From 3 back to 2: the pair 3→2, not 2→3.
    const back = pts(legPath(s, [3, 2], stopLat, stopLon).line);
    expect(back[0]?.[1]).toBeGreaterThan(back[back.length - 1]?.[1] ?? 0);
  });

  it('skips a stop listed twice in a row', () => {
    expect(legPath(s, [0, 0, 1], stopLat, stopLon)).toEqual(legPath(s, [0, 1], stopLat, stopLon));
  });
});
