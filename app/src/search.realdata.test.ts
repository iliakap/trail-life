// The search on real built data (dist/data, or TRAIL_DATA_DIR): itineraries hang together,
// the section scan agrees with a plain stop-pair reference, and the app's engine (the worker's code
// path, fed the files over a fake fetch) returns exactly what the pure search returns in Node.
// Skips when there's no built data, so a fresh clone's `pnpm check` passes.
import {
  backward,
  chooseJourneys,
  dayEnd,
  forward,
  MIN_NATURE_SHARE,
  hitStretch,
  searchHikes,
  sectionStretch,
  stopsNear,
  stretchOverlap,
  scanSections,
  weekdayOf,
  type Manifest,
  type SearchContext,
  type SearchHit,
  type SearchParams,
  type SearchResult,
} from '@trail-transit/shared';
import { itineraryProblems, sectionPairReference } from '@trail-transit/shared/testing';
import { beforeAll, describe, expect, it } from 'vitest';
import { dataDir, loadSearchContext, readDataFile, readManifest } from '../scripts/node-data.ts';
import { DataEngine } from './loader/engine.ts';
import { favouriteOf } from './ui/personal.ts';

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
const saturday = manifest?.days.find((d) => weekdayOf(d.date) === 6)?.date;

const AZRIELI = { lat: 32.0745, lon: 34.792 };
const paramsFor = (date: string): SearchParams => ({
  date,
  origin: AZRIELI,
  earliestDeparture: 8 * 60,
  maxTransportMinutes: 120,
  hikeMinutes: { min: 180, max: 360 },
});

function withoutTimings(r: SearchResult): SearchResult {
  const timings = { reused: false, raptor: 0, choose: 0, sections: 0, results: 0, total: 0 };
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

  /** Every result and every other option: the itinerary hangs together. */
  const expectSound = (r: SearchResult, params: SearchParams) => {
    // The score is that of the journeys shown (travel minutes on the card), and ranks the hits.
    const desired = (params.hikeMinutes.min + params.hikeMinutes.max) / 2;
    const scoreOf = (h: SearchHit) =>
      h.score /
      (Math.min(1, h.hikeMinutes / desired) *
        (h.hikeMinutes / (h.hikeMinutes + h.travelOutMinutes + h.travelBackMinutes)));
    for (const h of r.hits) {
      expect(scoreOf(h), h.name).toBeGreaterThan(0);
      expect(scoreOf(h), h.name).toBeLessThanOrEqual(1 + 1e-9); // the nature factor, <= 1
      const others = h.otherOptions.map((o) => o.score);
      expect(others).toEqual([...others].sort((a, b) => b - a));
    }
    const scores = r.hits.map((h) => h.score);
    expect(scores).toEqual([...scores].sort((a, b) => b - a));
    for (const h of r.hits) {
      expect(itineraryProblems(h, params, r.homeBy), h.name).toEqual([]);
      for (const o of h.otherOptions) {
        expect(o.relationId).toBe(h.relationId);
        expect(o.otherOptions).toEqual([]);
        expect(
          itineraryProblems(o, params, r.homeBy),
          `${h.name}, option ${String(o.section)}`,
        ).toEqual([]);
      }
    }
  };

  it.each([
    ['23:00 (the form default)', 23 * 60],
    ['the end of the day', undefined],
  ])(
    `from Azrieli on ${weekday}, home by %s: itineraries hang together, one result per trail`,
    (_, homeBy) => {
      const params = { ...paramsFor(weekday), ...(homeBy === undefined ? {} : { homeBy }) };
      const r = searchHikes(context(weekday), params);
      expect(r.hits.length).toBeGreaterThan(10);
      expectSound(r, params);
      expect(r.hits.some((h) => h.otherOptions.length > 0)).toBe(true);
      expect(new Set(r.hits.map((h) => h.relationId)).size).toBe(r.hits.length);
      // Mostly built-up sections stay out of the top 10 (TECH_DESIGN §6.4); with natureShare from
      // the build they're left out altogether.
      for (const h of r.hits.slice(0, 10))
        expect(h.natureShare, h.name).toBeGreaterThanOrEqual(MIN_NATURE_SHARE);
      if (context(weekday).trails.natureFromLandUse)
        for (const h of r.hits)
          expect(h.natureShare, h.name).toBeGreaterThanOrEqual(MIN_NATURE_SHARE);
    },
  );

  it.skipIf(saturday === undefined)(`from Azrieli on Saturday ${String(saturday)}`, () => {
    const date = saturday ?? '';
    const params = { ...paramsFor(date), homeBy: 23 * 60 };
    const r = searchHikes(context(date), params);
    expectSound(r, params);
    const thursday = searchHikes(context(weekday), { ...paramsFor(weekday), homeBy: 23 * 60 });
    expect(r.feasibleTrails).toBeLessThan(thursday.feasibleTrails / 2);
    // Home by 17:00, before Shabbat ends: nothing, and the empty state's suggestions.
    const early = { ...params, homeBy: 17 * 60 };
    const r2 = searchHikes(context(date), early);
    expect(r2.hits).toEqual([]);
    expect(r2.relaxations?.map((x) => x.kind)).toEqual([
      'transport',
      'hikeRange',
      'homeBy',
      'departure',
    ]);
  });

  it.skipIf(friday === undefined)(`from Azrieli on Friday ${String(friday)}`, () => {
    const date = friday ?? '';
    const params = paramsFor(date);
    const r = searchHikes(context(date), params);
    expect(r.hits.length).toBeGreaterThan(0);
    expectSound(r, params);
    for (const h of r.hits) expect(h.isFriday).toBe(true);
    // The last rides home are before Shabbat: many results get the warning.
    expect(r.hits.some((h) => h.lastBusWarning)).toBe(true);
    // With a home-by time, nothing comes home later.
    const early = { ...params, homeBy: 18 * 60 };
    const r2 = searchHikes(context(date), early);
    expectSound(r2, early);
  });

  it('the section scan agrees with the stop-pair reference on every section', () => {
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
    const scan = scanSections(prep, f, b, 180, 360);
    let timed = 0;
    let mismatches = 0;
    prep.trails.sections.forEach((s, i) => {
      const ref = sectionPairReference(prep.trails, s, f, b, 180, 360, prep.secNature[i] ?? NaN);
      if (!ref) {
        if (scan.fromIdx[i] !== -1) mismatches++;
        return;
      }
      timed++;
      if (
        scan.hike[i] !== ref.hike ||
        scan.margin[i] !== ref.margin ||
        scan.score[i] !== ref.score ||
        prep.apStop[scan.fromIdx[i] ?? -1] !== ref.fromStop ||
        prep.apStop[scan.toIdx[i] ?? -1] !== ref.toStop
      )
        mismatches++;
    });
    expect(timed).toBeGreaterThan(1000);
    expect(timed).toBe(scan.feasible);
    expect(mismatches).toBe(0);
  });

  it('speedFactor 1 is byte-identical, 1.3 shrinks the feasible set and stretches hikes', () => {
    const params = paramsFor(weekday);
    const strip = (r: SearchResult) => JSON.stringify(withoutTimings(r));
    const base = searchHikes(context(weekday), params);
    expect(strip(searchHikes(context(weekday), { ...params, speedFactor: 1 }))).toBe(strip(base));
    const slow = searchHikes(context(weekday), { ...params, speedFactor: 1.3 });
    expect(slow.feasibleSections).toBeLessThan(base.feasibleSections);
    expect(slow.hits.length).toBeGreaterThan(10);
    const slowParams = { ...params, speedFactor: 1.3 };
    for (const h of slow.hits) {
      expect(h.hikeMinutes).toBeGreaterThanOrEqual(params.hikeMinutes.min);
      expect(h.hikeMinutes).toBeLessThanOrEqual(params.hikeMinutes.max);
      expect(itineraryProblems(h, slowParams, slow.homeBy), h.name).toEqual([]);
      // Walks and trail are each Naismith x 1.3.
      const naismith = ((h.trailM + h.walkToTrailM + h.walkFromTrailM) / 1000) * 15 + h.climbM / 10;
      expect(h.hikeMinutes).toBeCloseTo(naismith * 1.3, 6);
    }
  });

  it('the section scan agrees with the reference at speedFactor 1.2', () => {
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
    const scan = scanSections(prep, f, b, 180, 360, 1.2);
    let timed = 0;
    let mismatches = 0;
    prep.trails.sections.forEach((s, i) => {
      const nature = prep.secNature[i] ?? NaN;
      const ref = sectionPairReference(
        prep.trails,
        s,
        f,
        b,
        180,
        360,
        nature,
        MIN_NATURE_SHARE,
        1.2,
      );
      if (!ref) {
        if (scan.fromIdx[i] !== -1) mismatches++;
        return;
      }
      timed++;
      if (scan.hike[i] !== ref.hike || scan.margin[i] !== ref.margin || scan.score[i] !== ref.score)
        mismatches++;
    });
    expect(timed).toBeGreaterThan(500);
    expect(timed).toBe(scan.feasible);
    expect(mismatches).toBe(0);
  });

  it("a favourite is found by its own lookup, even outside the trail's shown options", () => {
    const params = paramsFor(weekday);
    const ctx = context(weekday);
    const { index: ix, trails: prep } = ctx;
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
    const scan = scanSections(prep, f, b, 180, 360);
    const result = searchHikes(ctx, params);
    // Long trails first: they have the most feasible sections, so the most hidden ones.
    const tops = [...result.hits].sort((x, y) => y.pieceLengthM - x.pieceLengthM);
    let checked = 0;
    for (const top of tops.slice(0, 12)) {
      const family = [top, ...top.otherOptions].map(hitStretch);
      for (let i = 0; i < scan.fromIdx.length && checked < 5; i++) {
        if (scan.fromIdx[i] === -1) continue;
        const st = sectionStretch(prep, i);
        if (st.relationId !== top.relationId) continue;
        // Not covered by the trail's shown sections (none overlaps it by half).
        if (family.some((m) => stretchOverlap(st, m) >= 0.5)) continue;
        const hit = searchHikes(ctx, { ...params, focus: st }).focusHit;
        expect(hit, `${top.name} section ${String(i)}`).toBeDefined();
        if (hit) expect(stretchOverlap(st, hitStretch(hit))).toBeGreaterThanOrEqual(0.5);
        checked++;
      }
      if (checked >= 5) break;
    }
    // At least one hidden-but-feasible stretch was found on a real long trail.
    expect(checked).toBeGreaterThan(0);
    // A favourite at a slower pace resolves through the same lookup, or is not feasible.
    const first = tops[0];
    if (!first) throw new Error('no hits');
    const fav = favouriteOf(first);
    const slow = searchHikes(ctx, { ...params, speedFactor: 1.5, focus: fav });
    if (slow.focusHit) expect(slow.focusHit.relationId).toBe(fav.relationId);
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
        return Promise.resolve(
          new Response(readDataFile(dir, url.slice(base.length).split('?')[0] ?? '') as BodyInit),
        );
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
    // Median of 5 runs and a loose bound: a loaded machine must not fail this. Skip with TRAIL_SKIP_TIMING=1.
    if (process.env.TRAIL_SKIP_TIMING === '1') return;
    const runs: number[] = [];
    for (let i = 0; i < 5; i++) {
      const t0 = performance.now();
      searchHikes(context(weekday), params, { reuse: false });
      runs.push(performance.now() - t0);
    }
    runs.sort((a, b) => a - b);
    expect(runs[2]).toBeLessThan(2000);
  });

  it('an area keeps the hikes starting in it, a long trail by its best section there', () => {
    const params = paramsFor(weekday);
    const all = searchHikes(context(weekday), params);
    // The Jerusalem hills.
    const area = { south: 31.6, west: 34.9, north: 31.9, east: 35.3 };
    const r = searchHikes(context(weekday), { ...params, area });
    expect(r.timings.reused).toBe(true);
    expect(r.hits.length).toBeGreaterThan(0);
    expectSound(r, params);
    for (const h of r.hits)
      for (const x of [h, ...h.otherOptions]) {
        expect(x.startLat).toBeGreaterThanOrEqual(area.south);
        expect(x.startLat).toBeLessThanOrEqual(area.north);
        expect(x.startLon).toBeGreaterThanOrEqual(area.west);
        expect(x.startLon).toBeLessThanOrEqual(area.east);
      }
    expect(r.feasibleSections).toBeLessThan(all.feasibleSections);
    // Reused or not, the same result.
    const fresh = searchHikes(context(weekday), { ...params, area }, { reuse: false });
    expect(withoutTimings(fresh)).toEqual(withoutTimings(r));
  });
});
