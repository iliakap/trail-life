import { describe, expect, it } from 'vitest';
import { line, straight } from './fixtures.ts';
import { closeLoop, isClosedLoop, loopRepeatCount, repeatLoopStart } from './loop.ts';

describe('loops', () => {
  it('detects rings, bridging a small gap at the start', () => {
    const ring = line([0, 0], [1000, 0], [1000, 1000], [0, 1000], [0, 10]);
    expect(isClosedLoop(ring)).toBe(true);
    const closed = closeLoop(ring);
    expect(closed.lat.at(-1)).toBe(closed.lat[0]);
    expect(closed.lon.at(-1)).toBe(closed.lon[0]);
    expect(isClosedLoop(straight(0, 5000))).toBe(false);
    expect(isClosedLoop(line([0, 0], [1000, 0], [1000, 1000], [0, 1000], [0, 100]))).toBe(false);
    // Ends that meet on a line too short to be a loop.
    expect(isClosedLoop(line([0, 0], [50, 0], [50, 50], [0, 1]))).toBe(false);
  });

  it('repeats the first 25 km of a longer loop, distances continuing', () => {
    // A 40 km loop sampled every 1 km (the last point is the first again).
    const distM = Array.from({ length: 41 }, (_, i) => i * 1000);
    const k = loopRepeatCount(distM);
    expect(k).toBe(25);
    const cols = {
      lat: distM.map((d) => d / 1e6),
      lon: distM.map(() => 0),
      distM,
      ele: distM.map((d) => d / 100),
    };
    cols.lat[40] = cols.lat[0] ?? 0;
    cols.ele[40] = cols.ele[0] ?? 0;
    const out = repeatLoopStart(cols, k);
    expect(out.lat).toHaveLength(41 + 25);
    expect(out.distM.at(-1)).toBe(65000);
    expect(out.lat[40 + 7]).toBe(cols.lat[7]);
    expect(out.ele[40 + 25]).toBe(cols.ele[25]);
    // A loop shorter than 25 km is repeated whole.
    expect(loopRepeatCount([0, 5000, 10000])).toBe(2);
  });
});
