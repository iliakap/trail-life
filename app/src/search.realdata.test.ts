// The search on real built data (dist/data, or TRAIL_DATA_DIR): itineraries hang together,
// the fast section scan agrees with sectionTiming(), and the app's engine (the worker's code
// path, fed the files over a fake fetch) returns exactly what the pure search returns in Node.
// Skips when there's no built data, so a fresh clone's `pnpm check` passes.
import {
  backward,
  bestAccessStops,
  chooseJourneys,
  dayEnd,
  forward,
  searchHikes,
  sectionTiming,
  stopsNear,
  timeSections,
  weekdayOf,
  type Manifest,
  type SearchContext,
  type SearchParams,
  type SearchResult,
} from '@trail-transit/shared';
import { itineraryProblems } from '@trail-transit/shared/testing';
import { beforeAll, describe, expect, it } from 'vitest';
import { dataDir, loadSearchContext, readDataFile, readManifest } from '../scripts/node-data.ts';
import { DataEngine } from './loader/engine.ts';

const dir = dataDir();
const manifest: Manifest | undefined = (() => {
  try {
    return readManifest(dir);
  } catch {
    return undefined;
  }
})();
const hasData = manifest?.trails !== undefined && manifest.days.length > 0;

/** Tomorrow in the build (the second day), and the first Friday if there is one. */
const weekday = manifest?.days[1]?.date ?? manifest?.days[0]?.date ?? '';
const friday = manifest?.days.find((d) => weekdayOf(d.date) === 5)?.date;

const AZRIELI = { lat: 32.0745, lon: 34.792 };
const paramsFor = (date: string): SearchParams => ({
  date,
  origin: AZRIELI,
  earliestDeparture: 8 * 60,
  maxTransportMinutes: 120,
  hikeMinutes: { min: 180, max: 360 },
});

function withoutTimings(r: SearchResult): SearchResult {
  const timings = { raptor: 0, choose: 0, sections: 0, results: 0, total: 0 };
  return { ...r, elapsedMs: 0, timings };
}

describe.skipIf(!hasData)(`search on real data (${dir})`, () => {
  const contexts = new Map<string, SearchContext>();
  const context = (date: string) => {
    let c = contexts.get(date);
    if (!c && manifest) {
      c = loadSearchContext(dir, manifest, date);
      contexts.set(date, c);
    }
    if (!c) throw new Error('no data');
    return c;
  };
  beforeAll(() => {
    context(weekday);
  });

  it(`from Azrieli on ${weekday}: every itinerary hangs together`, () => {
    const params = paramsFor(weekday);
    const r = searchHikes(context(weekday), params);
    expect(r.hits.length).toBeGreaterThan(10);
    for (const h of r.hits) expect(itineraryProblems(h, params, r.homeBy), h.name).toEqual([]);
    expect(new Set(r.hits.map((h) => h.piece)).size).toBe(r.hits.length);
  });

  it.skipIf(friday === undefined)(`from Azrieli on Friday ${String(friday)}`, () => {
    const date = friday ?? '';
    const params = paramsFor(date);
    const r = searchHikes(context(date), params);
    expect(r.hits.length).toBeGreaterThan(0);
    for (const h of r.hits) {
      expect(itineraryProblems(h, params, r.homeBy), h.name).toEqual([]);
      expect(h.isFriday).toBe(true);
    }
    // With a home-by time, nothing comes home later.
    const early = { ...params, homeBy: 18 * 60 };
    const r2 = searchHikes(context(date), early);
    for (const h of r2.hits) expect(itineraryProblems(h, early, 18 * 60), h.name).toEqual([]);
  });

  it('the fast section scan agrees with sectionTiming() on every section', () => {
    const { index: ix, trails: prep } = context(weekday);
    const near = stopsNear(ix, AZRIELI.lat, AZRIELI.lon, 1000);
    const walk = new Int32Array(ix.tt.stopCount);
    for (const n of near) walk[n.stop] = n.minutes;
    const out = forward(
      ix,
      near.map((n) => ({ stop: n.stop, time: 480 + n.minutes, walkMinutes: n.minutes })),
    );
    const back = backward(
      ix,
      near.map((n) => ({ stop: n.stop, time: dayEnd(ix.tt) - n.minutes, walkMinutes: n.minutes })),
    );
    const f = chooseJourneys(ix, out, prep.accessStops, walk, 120, 'tightened');
    const b = chooseJourneys(ix, back, prep.accessStops, walk, 120, 'tightened');
    const best = bestAccessStops(prep, f.time, b.time);
    const { hike, margin } = timeSections(prep, best, f.time, b.time);
    let timed = 0;
    let mismatches = 0;
    prep.trails.sections.forEach((s, i) => {
      const ref = sectionTiming(prep.trails, s, f.time, b.time);
      if (!ref) {
        if (!Number.isNaN(hike[i])) mismatches++;
        return;
      }
      timed++;
      if (
        hike[i] !== ref.hikeMinutes ||
        margin[i] !== ref.margin ||
        prep.apStop[best.startIdx[s.from] ?? -1] !== ref.fromStop ||
        prep.apStop[best.endIdx[s.to] ?? -1] !== ref.toStop
      )
        mismatches++;
    });
    expect(timed).toBeGreaterThan(1000);
    expect(mismatches).toBe(0);
  });

  it("the engine (the worker's code) returns exactly the pure search's result", async () => {
    if (!manifest) throw new Error('no data');
    const base = 'http://test.local/data/';
    const engine = new DataEngine({
      manifestUrl: `${base}manifest.json`,
      manifest,
      verifyHashes: true,
      fetch: (input: string | URL | Request) => {
        const url =
          typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        return Promise.resolve(new Response(readDataFile(dir, url.slice(base.length)) as BodyInit));
      },
    });
    await engine.load(weekday, () => undefined);
    const params = paramsFor(weekday);
    const viaEngine = engine.search(params);
    const pure = searchHikes(context(weekday), params);
    expect(viaEngine.hits.length).toBeGreaterThan(10);
    expect(withoutTimings(structuredClone(viaEngine))).toEqual(withoutTimings(pure));
  });

  it('takes well under a second', () => {
    const params = paramsFor(weekday);
    searchHikes(context(weekday), params);
    const t0 = performance.now();
    searchHikes(context(weekday), params);
    expect(performance.now() - t0).toBeLessThan(1000);
  });
});
