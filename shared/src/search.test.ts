import { describe, expect, it } from 'vitest';
import { backward, forward, journey, UNREACHED_BACKWARD, UNREACHED_FORWARD } from './raptor.ts';
import {
  arrivalViaSameStops,
  BUILT_UP_MIN_STOPS,
  chooseJourneys,
  legsViaSameStops,
  MAX_OTHER_OPTIONS,
  MIN_NATURE_SHARE,
  NATURE_FLOOR,
  sectionScore,
  journeyOptions,
  dayEnd,
  prepareTrails,
  searchHikes,
  searchRuns,
  tightenBack,
  tightenOut,
  scanSections,
  hitStretch,
  inArea,
  type Area,
  type SearchContext,
  type SearchParams,
  type SearchResult,
} from './search.ts';
import { itineraryProblems, sampleDataset, sectionPairReference, tinyNetwork } from './testing.ts';
import { buildIndex, stopsNear } from './timetable-index.ts';
import {
  pieceLapPoint,
  pieceLengthM,
  sectionTiming,
  type TrailPiece,
  type Trails,
} from './trails.ts';

const AZRIELI = { lat: 32.0745, lon: 34.7918 };

async function sampleContext(day = 0): Promise<SearchContext> {
  const sample = await sampleDataset();
  const tt = sample.days[day];
  if (!tt) throw new Error('no day');
  return {
    meta: sample.meta,
    trails: prepareTrails(sample.trails, sample.meta.stops),
    index: buildIndex(tt),
  };
}

const sampleParams: SearchParams = {
  date: '2026-12-15',
  origin: AZRIELI,
  earliestDeparture: 8 * 60,
  maxTransportMinutes: 180,
  hikeMinutes: { min: 30, max: 600 },
};

describe('searchHikes on the sample dataset', () => {
  it('finds hikes whose itineraries hang together, one per trail, ranked', async () => {
    const ctx = await sampleContext();
    const r = searchHikes(ctx, sampleParams);
    expect(r.originStops).toBeGreaterThan(0);
    expect(r.hits.length).toBeGreaterThan(0);
    for (const h of r.hits)
      for (const x of [h, ...h.otherOptions])
        expect(itineraryProblems(x, sampleParams, r.homeBy)).toEqual([]);
    expect(new Set(r.hits.map((h) => h.relationId)).size).toBe(r.hits.length);
    for (let i = 1; i < r.hits.length; i++)
      expect(r.hits[i - 1]?.score).toBeGreaterThanOrEqual(r.hits[i]?.score ?? 0);
    const h = r.hits[0];
    expect(h?.linesOut).toContain('405');
    expect(h?.legsOut[1]).toMatchObject({ kind: 'ride', line: '405', agency: 'Egged' });
    expect(h?.isFriday).toBe(false);
  });

  it('is deterministic', async () => {
    const ctx = await sampleContext();
    const strip = (r: ReturnType<typeof searchHikes>) => ({
      ...r,
      elapsedMs: 0,
      timings: null,
    });
    expect(strip(searchHikes(ctx, sampleParams))).toEqual(strip(searchHikes(ctx, sampleParams)));
  });

  it('respects the hiking range, the transport limit and home by', async () => {
    const ctx = await sampleContext();
    expect(searchHikes(ctx, { ...sampleParams, hikeMinutes: { min: 600, max: 700 } }).hits).toEqual(
      [],
    );
    // The 405 alone takes over an hour each way.
    expect(searchHikes(ctx, { ...sampleParams, maxTransportMinutes: 45 }).hits).toEqual([]);
    const late = searchHikes(ctx, { ...sampleParams, homeBy: 16 * 60 });
    for (const h of late.hits) expect(h.homeArrival).toBeLessThanOrEqual(16 * 60);
    expect(searchHikes(ctx, { ...sampleParams, homeBy: 11 * 60 }).hits).toEqual([]);
  });

  it('flags Fridays and the last bus', async () => {
    const ctx = await sampleContext(1); // Friday 2026-12-18, last trips around 14:00–15:00
    const params = { ...sampleParams, date: '2026-12-18', earliestDeparture: 11 * 60 };
    const r = searchHikes(ctx, params);
    expect(r.hits.length).toBeGreaterThan(0);
    for (const h of r.hits) {
      expect(h.isFriday).toBe(true);
      expect(itineraryProblems(h, params, r.homeBy)).toEqual([]);
    }
    expect(r.hits.some((h) => h.lastBusWarning)).toBe(true);
  });

  it('gives one result per trail (relation), with other stretches as options', async () => {
    const ctx = await sampleContext();
    const one = searchHikes(ctx, sampleParams);
    const pieces = new Set(one.hits.map((h) => h.piece));
    expect(pieces.size).toBeGreaterThan(1);
    // Make every piece part of one relation: a single result, the best, with the best of the
    // other piece among its options.
    const trails = ctx.trails.trails;
    const merged = {
      ...trails,
      pieces: trails.pieces.map((p) => ({ ...p, relationId: 42 })),
    };
    const ctx2 = { ...ctx, trails: prepareTrails(merged, ctx.meta.stops) };
    const r = searchHikes(ctx2, sampleParams);
    expect(r.hits).toHaveLength(1);
    expect(r.feasibleTrails).toBe(1);
    expect(r.feasiblePieces).toBe(pieces.size);
    const hit = r.hits[0];
    expect(hit?.section).toBe(one.hits[0]?.section);
    const options = hit?.otherOptions ?? [];
    expect(options.length).toBeGreaterThan(0);
    expect(options.length).toBeLessThanOrEqual(MAX_OTHER_OPTIONS);
    expect(options.map((o) => o.piece)).toContain(one.hits[1]?.piece);
    for (const o of options) {
      expect(o.relationId).toBe(42);
      expect(o.otherOptions).toEqual([]);
      expect(o.score).toBeLessThanOrEqual(hit?.score ?? 0);
      expect(itineraryProblems(o, sampleParams, r.homeBy)).toEqual([]);
    }
    // Every option is on another stretch: no two of them share more than half of the shorter.
    const all = [hit, ...options].flatMap((h) => (h ? [h] : []));
    const span = (h: (typeof all)[number]) =>
      [ctx2.trails.secLoM[h.section] ?? 0, ctx2.trails.secHiM[h.section] ?? 0] as const;
    for (const a of all)
      for (const b of all) {
        if (a === b || a.piece !== b.piece) continue;
        const [a0, a1] = span(a);
        const [b0, b1] = span(b);
        expect(Math.min(a1, b1) - Math.max(a0, b0)).toBeLessThanOrEqual(
          0.5 * Math.min(a1 - a0, b1 - b0),
        );
      }
  });

  it('suggests relaxed inputs when nothing fits', async () => {
    const ctx = await sampleContext();
    // The sample's hikes are under 2 h: 2.5–3.3 h fits nothing, 1.5–4.3 h does.
    const r = searchHikes(ctx, { ...sampleParams, hikeMinutes: { min: 150, max: 200 } });
    expect(r.hits).toEqual([]);
    // No home-by given: it's already the end of the day, so no 'homeBy' suggestion.
    expect(r.relaxations?.map((x) => x.kind)).toEqual(['transport', 'hikeRange', 'departure']);
    const wider = r.relaxations?.find((x) => x.kind === 'hikeRange');
    expect(wider).toMatchObject({ hikeMinutes: { min: 90, max: 260 } });
    expect(wider?.trails).toBeGreaterThan(0);
    // Home by 12:00 fits nothing; home by the end of the day does.
    const early = searchHikes(ctx, { ...sampleParams, homeBy: 12 * 60 });
    expect(early.hits).toEqual([]);
    const later = early.relaxations?.find((x) => x.kind === 'homeBy');
    expect(later?.trails).toBeGreaterThan(0);
    // With results, no relaxations.
    expect(searchHikes(ctx, sampleParams).relaxations).toBeUndefined();
  });

  it('finds nothing without stops near the origin', async () => {
    const ctx = await sampleContext();
    const r = searchHikes(ctx, { ...sampleParams, origin: { lat: 29.55, lon: 34.95 } });
    expect(r).toMatchObject({ originStops: 0, hits: [] });
  });

  it('scans every stop pair, as the reference does, on every section', async () => {
    const ctx = await sampleContext();
    const { index: ix, trails: prep } = ctx;
    const near = stopsNear(ix, AZRIELI.lat, AZRIELI.lon, 1000);
    const walk = new Int32Array(ix.tt.stopCount);
    for (const n of near) walk[n.stop] = n.minutes;
    const out = forward(
      ix,
      near.map((n) => ({ stop: n.stop, time: 480 + n.minutes })),
    );
    const back = backward(
      ix,
      near.map((n) => ({ stop: n.stop, time: dayEnd(ix.tt) - n.minutes })),
    );
    const f = chooseJourneys(ix, out, prep.accessStops, walk, 600, 'tightened');
    const b = chooseJourneys(ix, back, prep.accessStops, walk, 600, 'tightened');
    for (const [lo, hi] of [
      [0, 10_000],
      [60, 240],
    ] as const) {
      const scan = scanSections(prep, f, b, lo, hi);
      let timed = 0;
      prep.trails.sections.forEach((s, i) => {
        const ref = sectionPairReference(prep.trails, s, f, b, lo, hi, prep.secNature[i] ?? NaN);
        if (!ref) {
          expect(scan.fromIdx[i]).toBe(-1);
          return;
        }
        timed++;
        expect({
          fromStop: prep.apStop[scan.fromIdx[i] ?? -1],
          toStop: prep.apStop[scan.toIdx[i] ?? -1],
          hike: scan.hike[i],
          margin: scan.margin[i],
          score: scan.score[i],
        }).toEqual(ref);
      });
      expect(timed).toBe(scan.feasible);
      expect(timed).toBeGreaterThan(0);
    }
  });

  it('finds the stop pair that keeps the hike in range (not each end alone)', () => {
    // Access point 0: stops 0 (200 m) and 1 (1000 m); access point 1: stops 2 (400 m), 3 (2 km).
    const trails: Trails = {
      numbering: '0123456789abcdef',
      stopCount: 4,
      pieces: [],
      accessPoints: [
        {
          piece: 0,
          point: 0,
          stops: [
            { stop: 0, walkM: 200 },
            { stop: 1, walkM: 1000 },
          ],
        },
        {
          piece: 0,
          point: 10,
          stops: [
            { stop: 2, walkM: 400 },
            { stop: 3, walkM: 2000 },
          ],
        },
      ],
      sections: [{ from: 0, to: 1, trailM: 8000, climbM: 300 }],
    };
    const section = trails.sections[0] ?? { from: 0, to: 1, trailM: 0, climbM: 0 };
    const prep = prepareTrails(trails, []);
    const U = UNREACHED_FORWARD;
    const B = UNREACHED_BACKWARD;
    // Each end alone (sectionTiming) picks stops 1 and 3: the most time on the trail, but
    // 8 + 1 + 2 km and 300 m up is a 195-minute hike. With at most 180 minutes, only shorter
    // walks fit: stops 0 and 2 (8.6 km, 159 min), 0 and 3 (10.2 km, 183: too long), 1 and 2
    // (9.4 km, 171). Same travel times everywhere, so the longer hike scores better: 1 and 2.
    const out = { time: [600, 570, U, U], home: [540, 510, 0, 0] };
    const back = { time: [B, B, 1020, 1080], home: [0, 0, 1080, 1140] };
    expect(sectionTiming(trails, section, out.time, back.time)).toMatchObject({
      fromStop: 1,
      toStop: 3,
      hikeMinutes: 195,
    });
    const scan = scanSections(prep, out, back, 120, 180);
    expect([scan.fromIdx[0], scan.toIdx[0], scan.hike[0]]).toEqual([1, 2, 171]);
    expect(scan.margin[0]).toBe(1020 - 570 - 171);
    expect(sectionPairReference(trails, section, out, back, 120, 180, 1)).toMatchObject({
      fromStop: 1,
      toStop: 2,
    });
    // Nothing fits under two hours.
    expect(scanSections(prep, out, back, 0, 120).fromIdx[0]).toBe(-1);
  });
});

describe('the transport limit', () => {
  // A -> B: line 1 every 10 minutes (20 min ride). B -> C: line 2 at 09:00 only.
  // A -> D: line 3 at 09:00 (60 min); A -> X -> D: lines 4 and 5, faster but leaving at 08:00.
  const trips = [];
  for (let m = 0; m <= 60; m += 10) {
    const dep = `08:${String(m).padStart(2, '0')}`.replace('08:60', '09:00');
    const arrMin = 8 * 60 + m + 20;
    const arr = `${String(Math.floor(arrMin / 60)).padStart(2, '0')}:${String(arrMin % 60).padStart(2, '0')}`;
    trips.push({ route: '1', stopTimes: [['A', dep] as const, ['B', arr] as const] });
  }
  trips.push(
    { route: '2', stopTimes: [['B', '09:00'] as const, ['C', '09:30'] as const] },
    { route: '3', stopTimes: [['A', '09:00'] as const, ['D', '10:00'] as const] },
    { route: '4', stopTimes: [['A', '08:00'] as const, ['X', '08:30'] as const] },
    { route: '5', stopTimes: [['X', '09:00'] as const, ['D', '09:50'] as const] },
  );
  const net = tinyNetwork({ stops: ['A', 'B', 'C', 'D', 'X'], trips });
  const ix = net.index;
  const walk = new Int32Array(ix.tt.stopCount);
  const at = (s: string) => net.stop(s);
  const out = forward(ix, [{ stop: at('A'), time: net.time('08:00') }]);
  const stops = [at('C'), at('D')];

  it('tightening moves rides later and keeps the arrival', () => {
    const j = journey(ix, out, at('C'));
    expect(j?.home).toBe(net.time('08:00'));
    const legs = tightenOut(ix, j?.legs ?? [], j?.to.time ?? 0);
    expect(legs.map((l) => [l.departure, l.arrival])).toEqual([
      [net.time('08:30'), net.time('08:50')],
      [net.time('09:00'), net.time('09:30')],
    ]);
  });

  it('tightening the way home moves rides earlier and keeps the departure', () => {
    // C -> B: line 7 at 10:00 only. B -> A: line 6 every 10 minutes until 11:40 (20 min ride).
    const home = [];
    for (let m = 10 * 60; m <= 11 * 60 + 40; m += 10)
      home.push({
        route: '6',
        stopTimes: [
          ['B', `${String(Math.floor(m / 60))}:${String(m % 60).padStart(2, '0')}`] as const,
          [
            'A',
            `${String(Math.floor((m + 20) / 60))}:${String((m + 20) % 60).padStart(2, '0')}`,
          ] as const,
        ],
      });
    home.push({ route: '7', stopTimes: [['C', '10:00'] as const, ['B', '10:10'] as const] });
    const n2 = tinyNetwork({ stops: ['A', 'B', 'C'], trips: home });
    const back = backward(n2.index, [{ stop: n2.stop('A'), time: n2.time('12:00') }]);
    const jb = journey(n2.index, back, n2.stop('C'));
    expect([jb?.from.time, jb?.home]).toEqual([n2.time('10:00'), n2.time('12:00')]);
    const legs = tightenBack(n2.index, jb?.legs ?? [], jb?.from.time ?? 0);
    expect(legs.map((l) => [l.departure, l.arrival])).toEqual([
      [n2.time('10:00'), n2.time('10:10')],
      [n2.time('10:20'), n2.time('10:40')],
    ]);
    const walk2 = new Int32Array(n2.index.tt.stopCount);
    const c = chooseJourneys(n2.index, back, [n2.stop('C')], walk2, 45, 'tightened');
    expect(c.home[n2.stop('C')]).toBe(n2.time('10:40'));
    expect(
      chooseJourneys(n2.index, back, [n2.stop('C')], walk2, 45, 'best').rides[n2.stop('C')],
    ).toBe(-1);
  });

  it('every mode agrees when the limit is loose', () => {
    for (const mode of ['best', 'anyRides', 'tightened'] as const) {
      const c = chooseJourneys(ix, out, stops, walk, 1000, mode);
      expect(c.time[at('C')]).toBe(net.time('09:30'));
      expect(c.time[at('D')]).toBe(net.time('09:50'));
    }
  });

  it('a tight limit needs tightening (C) and other ride counts (D)', () => {
    // C: 90 min as found, 60 min tightened. D: 110 min with 2 rides, 60 min with 1 ride.
    const best = chooseJourneys(ix, out, stops, walk, 60, 'best');
    expect(best.rides[at('C')]).toBe(-1);
    expect(best.rides[at('D')]).toBe(-1);
    const any = chooseJourneys(ix, out, stops, walk, 60, 'anyRides');
    expect(any.rides[at('C')]).toBe(-1);
    expect([any.rides[at('D')], any.time[at('D')]]).toEqual([1, net.time('10:00')]);
    const tight = chooseJourneys(ix, out, stops, walk, 60, 'tightened');
    expect([tight.time[at('C')], tight.home[at('C')]]).toEqual([
      net.time('09:30'),
      net.time('08:30'),
    ]);
    expect(tight.rides[at('D')]).toBe(1);
  });

  it('decides by the fastest journey; the slower ones stay available as options', () => {
    // With a loose limit D is 09:50 (2 rides) vs 10:00 (1 ride).
    const c = chooseJourneys(ix, out, [at('D')], walk, 1000, 'tightened');
    expect([c.rides[at('D')], c.time[at('D')]]).toEqual([2, net.time('09:50')]);
    expect(journeyOptions(ix, out, at('D'), walk, 1000, 'tightened')).toEqual([
      { rides: 1, time: net.time('10:00'), home: net.time('09:00') },
      { rides: 2, time: net.time('09:50'), home: net.time('08:00') },
    ]);
  });
});

describe('home if leaving right after the hike', () => {
  it('rides between the same stops on any trip, not only the pattern ridden late', () => {
    // Line 1 by day A -> X -> B (another pattern); at night A -> B only. Line 2 B -> C.
    const net = tinyNetwork({
      stops: ['A', 'X', 'B', 'C', 'D'],
      trips: [
        ...['14:00', '15:00'].map((t, i) => ({
          route: '1',
          stopTimes: [
            ['A', t],
            ['X', i === 0 ? '14:10' : '15:10'],
            ['B', i === 0 ? '14:20' : '15:20'],
          ] as const,
        })),
        {
          route: '1',
          stopTimes: [
            ['A', '23:00'],
            ['B', '23:15'],
          ],
        },
        // Line 3 also goes from A to B (via D, a pattern of its own): the same stops, so it
        // counts too.
        {
          route: '3',
          stopTimes: [
            ['A', '15:05'],
            ['D', '15:10'],
            ['B', '15:15'],
          ],
        },
        ...['14:30', '15:30', '23:30'].map((t) => ({
          route: '2',
          stopTimes: [
            ['B', t],
            ['C', t === '23:30' ? '23:50' : t.replace(':30', ':50')],
          ] as const,
        })),
      ],
    });
    // The night journey, from a backward search home to C by 23:50.
    const b = backward(net.index, [{ stop: net.stop('C'), time: net.time('23:50') }]);
    const j = journey(net.index, b, net.stop('A'));
    expect(j?.legs.map((l) => (l.kind === 'ride' ? [l.departure, l.arrival] : l.kind))).toEqual([
      [net.time('23:00'), net.time('23:15')],
      [net.time('23:30'), net.time('23:50')],
    ]);
    const legs = j?.legs ?? [];
    // Same pattern only: nothing before 23:00. Any trip from A to B: the 14:00, then line 2
    // at 14:30, home at C 14:50.
    expect(tightenBack(net.index, legs, net.time('13:55'))[1]?.arrival).toBe(net.time('23:50'));
    expect(arrivalViaSameStops(net.index, legs, net.time('13:55'))).toBe(net.time('14:50'));
    expect(arrivalViaSameStops(net.index, legs, net.time('14:01'))).toBe(net.time('15:50'));
    expect(arrivalViaSameStops(net.index, legs, net.time('15:01'))).toBe(net.time('15:50'));
    expect(arrivalViaSameStops(net.index, legs, net.time('15:06'))).toBe(net.time('23:50'));
    // The legs behind it: line 1 at 14:00 (B at 14:20), then line 2 at 14:30.
    const after = legsViaSameStops(net.index, legs, net.time('13:55'));
    expect(after.map((l) => (l.kind === 'ride' ? [l.departure, l.arrival] : l.kind))).toEqual([
      [net.time('14:00'), net.time('14:20')],
      [net.time('14:30'), net.time('14:50')],
    ]);
    // Line 3 (via D) at 15:05 when leaving after 15:01; its own route and pattern.
    const viaD = legsViaSameStops(net.index, legs, net.time('15:01'))[0];
    expect(viaD).toMatchObject({
      kind: 'ride',
      route: net.route('3'),
      departure: net.time('15:05'),
    });
  });
});

describe('tightening', () => {
  const hhmm = (m: number) =>
    `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
  /** Line 1 from A to B every 10 minutes from 08:00 to 08:40, 20 minutes, with B's rule. */
  const line1 = (rule?: 'no-pickup') =>
    [0, 10, 20, 30, 40].map((m) => ({
      route: '1',
      stopTimes: [
        ['A', hhmm(480 + m)] as const,
        rule ? (['B', hhmm(500 + m), rule] as const) : (['B', hhmm(500 + m)] as const),
      ],
    }));

  it('across a walking transfer: the walk and the change both fit', () => {
    // B and B2 are ~45 m apart (a 1-minute walk); line 2 leaves B2 at 09:00 only.
    const net = tinyNetwork({
      stops: { A: [31.5, 34.8], B: [31.6, 34.8], B2: [31.6004, 34.8], C: [31.8, 34.8] },
      trips: [
        ...line1(),
        {
          route: '2',
          stopTimes: [
            ['B2', '09:00'],
            ['C', '09:30'],
          ],
        },
      ],
    });
    const r = forward(net.index, [{ stop: net.stop('A'), time: net.time('08:00') }]);
    const j = journey(net.index, r, net.stop('C'));
    expect(j?.legs.map((l) => l.kind)).toEqual(['ride', 'walk', 'ride']);
    const legs = tightenOut(net.index, j?.legs ?? [], j?.to.time ?? 0);
    // Must be at B2 by 08:58 (2-minute change), so off line 1 at B by 08:57: the 08:30 trip.
    expect(legs.map((l) => [l.kind, l.departure, l.arrival])).toEqual([
      ['ride', net.time('08:30'), net.time('08:50')],
      ['walk', net.time('08:50'), net.time('08:51')],
      ['ride', net.time('09:00'), net.time('09:30')],
    ]);
    // And the way home, mirrored: C -> B2 at 08:00, walk, line 3 from B every 10 minutes.
    const home = tinyNetwork({
      stops: { A: [31.5, 34.8], B: [31.6, 34.8], B2: [31.6004, 34.8], C: [31.8, 34.8] },
      trips: [
        {
          route: '2',
          stopTimes: [
            ['C', '08:00'],
            ['B2', '08:30'],
          ],
        },
        ...[0, 10, 20, 30, 40, 50, 60].map((m) => ({
          route: '3',
          stopTimes: [['B', hhmm(510 + m)] as const, ['A', hhmm(530 + m)] as const],
        })),
      ],
    });
    const b = backward(home.index, [{ stop: home.stop('A'), time: home.time('10:00') }]);
    const jb = journey(home.index, b, home.stop('C'));
    expect(jb?.legs.map((l) => l.kind)).toEqual(['ride', 'walk', 'ride']);
    const back = tightenBack(home.index, jb?.legs ?? [], jb?.from.time ?? 0);
    // Off at B2 08:30, walk 1 minute, 2-minute change: the 08:40 from B, home 09:00.
    expect(back.map((l) => [l.kind, l.departure, l.arrival])).toEqual([
      ['ride', home.time('08:00'), home.time('08:30')],
      ['walk', home.time('08:30'), home.time('08:31')],
      ['ride', home.time('08:40'), home.time('09:00')],
    ]);
  });

  it('keeps to the pattern: a trip with other stop rules is never swapped in', () => {
    // Line 1 sets down only at B (no pickup there). An 08:35 trip that doesn't set down at B
    // (another pattern) would connect better but can't be used.
    const net = tinyNetwork({
      stops: ['A', 'B', 'C'],
      trips: [
        ...line1('no-pickup'),
        {
          route: '1',
          stopTimes: [
            ['A', '08:35'],
            ['B', '08:55', 'no-dropoff'],
          ],
        },
        {
          route: '2',
          stopTimes: [
            ['B', '09:20'],
            ['C', '09:50'],
          ],
        },
      ],
    });
    const r = forward(net.index, [{ stop: net.stop('A'), time: net.time('08:00') }]);
    const j = journey(net.index, r, net.stop('C'));
    const legs = tightenOut(net.index, j?.legs ?? [], j?.to.time ?? 0);
    expect(legs.map((l) => [l.departure, l.arrival])).toEqual([
      [net.time('08:40'), net.time('09:00')],
      [net.time('09:20'), net.time('09:50')],
    ]);
    const first = legs[0];
    expect(first?.kind === 'ride' && first.pattern).toBe(
      j?.legs[0]?.kind === 'ride' && j.legs[0].pattern,
    );
  });
});

describe('searchRuns', () => {
  const p = { ...sampleParams, hikeMinutes: { min: 180, max: 360 } };
  const hours = (...h: number[]) => h.map((x) => x * 60);
  it('home by, then the even hours before it, from 24:00 down to 14:00', () => {
    expect(searchRuns(p, 29 * 60, 'extraRuns').deadlines).toEqual([
      29 * 60,
      ...hours(24, 22, 20, 18, 16, 14),
    ]);
    expect(searchRuns(p, 23 * 60, 'extraRuns').deadlines).toEqual(hours(23, 22, 20, 18, 16, 14));
    expect(searchRuns(p, 20 * 60, 'extraRuns').deadlines).toEqual(hours(20, 18, 16, 14));
    expect(searchRuns(p, 17 * 60 + 30, 'extraRuns').deadlines).toEqual([
      17 * 60 + 30,
      ...hours(16, 14),
    ]);
    expect(searchRuns(p, 29 * 60, 'tightened')).toEqual({ departures: [480], deadlines: [1740] });
    // Not before the earliest departure + the shortest hike.
    const late = { ...p, earliestDeparture: 13 * 60 };
    expect(searchRuns(late, 20 * 60, 'extraRuns').deadlines).toEqual(hours(20, 18, 16));
  });

  it('an earlier home by on an even hour runs a subset of the deadlines', () => {
    const all = new Set(searchRuns(p, 29 * 60 + 3, 'extraRuns').deadlines);
    for (const h of [14, 16, 18, 20, 22, 24])
      for (const d of searchRuns(p, h * 60, 'extraRuns').deadlines) expect(all.has(d)).toBe(true);
  });
});

describe('score and nature', () => {
  it('scores per TECH_DESIGN §6.4', () => {
    // 240 min hike, desired 270, 30 + 30 min travel, nature 0.5.
    expect(sectionScore(0.5, 240, 270, 30, 30)).toBeCloseTo(0.5 * (240 / 270) * (240 / 300), 12);
    expect(sectionScore(1, 300, 270, 0, 0)).toBe(1);
  });

  it('measures the share of a section near dense stops', () => {
    // A 2 km straight piece north along lon 34.8; BUILT_UP_MIN_STOPS stops next to its first
    // kilometre (spread along it), none near the second.
    const n = 41;
    const lat = Float64Array.from({ length: n }, (_, i) => 31.5 + (i * 50) / 111_195);
    const piece: TrailPiece = {
      relationId: 1,
      name: 'x',
      nameGenerated: false,
      nameEnGenerated: false,
      colour: '',
      network: '',
      points: {
        lat,
        lon: new Float64Array(n).fill(34.8),
        distM: Float64Array.from({ length: n }, (_, i) => i * 50),
        climbFwdM: new Float64Array(n),
        climbBwdM: new Float64Array(n),
      },
    };
    // Stops 100 m east of points 0..20, every 5 points: within 400 m of the first ~1.2 km.
    const stops = Array.from({ length: BUILT_UP_MIN_STOPS * 2 }, (_, k) => ({
      lat: lat[Math.min(20, Math.floor((k * 20) / (BUILT_UP_MIN_STOPS * 2 - 1)))] ?? 0,
      lon: 34.8 + 100 / 95_000,
    }));
    const trails: Trails = {
      numbering: '0123456789abcdef',
      stopCount: stops.length,
      pieces: [piece],
      accessPoints: [
        { piece: 0, point: 0, stops: [{ stop: 0, walkM: 130 }] },
        { piece: 0, point: 20, stops: [{ stop: 1, walkM: 130 }] },
        { piece: 0, point: 40, stops: [{ stop: 1, walkM: 1500 }] },
      ],
      sections: [
        { from: 0, to: 2, trailM: 2000, climbM: 0 },
        { from: 2, to: 1, trailM: 1000, climbM: 0 },
      ],
    };
    const prep = prepareTrails(trails, stops);
    expect(prep.natureFromLandUse).toBe(false);
    const whole = prep.secNatureShare[0] ?? NaN;
    expect(whole).toBeGreaterThan(0.2);
    expect(whole).toBeLessThan(0.6);
    expect(prep.secNature[0]).toBeCloseTo(whole, 12);
    expect(prep.secNatureShare[1]).toBeGreaterThan(0.7);
    expect([prep.secLoM[1], prep.secHiM[1]]).toEqual([1000, 2000]);
    // Fully built-up never goes below the floor.
    const dense = prepareTrails(trails, [
      ...stops,
      ...stops.map((s) => ({ ...s, lat: s.lat + 0.0095 })),
    ]);
    expect(dense.secNature[0]).toBeGreaterThanOrEqual(NATURE_FLOOR);

    // With natureShare from the build: used as is (no proxy), and under MIN_NATURE_SHARE left out.
    const withNature: Trails = {
      ...trails,
      sections: trails.sections.map((s, i) => ({ ...s, natureShare: i === 0 ? 0.9 : 0.4 })),
    };
    const measured = prepareTrails(withNature, stops);
    expect(measured.natureFromLandUse).toBe(true);
    expect([...measured.secNatureShare]).toEqual([0.9, 0.4]);
    expect([...measured.secNature]).toEqual([0.9, 0]);
    expect(MIN_NATURE_SHARE).toBe(0.5);
    expect([...prepareTrails(withNature, stops, { minNatureShare: 0 }).secNature]).toEqual([
      0.9, 0.4,
    ]);
  });

  it('leaves sections under MIN_NATURE_SHARE out of the scan', () => {
    const { prep, out, back } = natureScanFixture();
    expect(scanSections(prep(0.6), out, back, 0, 1000).fromIdx[0]).toBe(0);
    expect(scanSections(prep(0.49), out, back, 0, 1000).fromIdx[0]).toBe(-1);
    const t = prep(0.49).trails;
    const s = t.sections[0] ?? { from: 0, to: 1, trailM: 0, climbM: 0 };
    expect(sectionPairReference(t, s, out, back, 0, 1000, 0.49)).toBeNull();
  });
});

/** One 3 km section with a stop at each end, reachable both ways, and a given natureShare. */
function natureScanFixture() {
  const trails = (natureShare: number): Trails => ({
    numbering: '0123456789abcdef',
    stopCount: 2,
    pieces: [],
    accessPoints: [
      { piece: 0, point: 0, stops: [{ stop: 0, walkM: 0 }] },
      { piece: 0, point: 60, stops: [{ stop: 1, walkM: 0 }] },
    ],
    sections: [{ from: 0, to: 1, trailM: 3000, climbM: 0, natureShare }],
  });
  return {
    prep: (natureShare: number) => prepareTrails(trails(natureShare), []),
    out: { time: [480, 480], home: [450, 450] },
    back: { time: [1200, 1200], home: [1230, 1230] },
  };
}

describe('loops', () => {
  const piece = (lat: number[], lon: number[], distM: number[]): TrailPiece => ({
    relationId: 1,
    name: 'x',
    nameGenerated: false,
    nameEnGenerated: false,
    colour: '',
    network: '',
    points: {
      lat: Float64Array.from(lat),
      lon: Float64Array.from(lon),
      distM: Float64Array.from(distM),
      climbFwdM: new Float64Array(lat.length),
      climbBwdM: new Float64Array(lat.length),
    },
  });
  it('a loop is one lap long; a line is its whole length', () => {
    // A square lap of 4 km, then its first 2 km repeated.
    const loop = piece(
      [0, 0, 1, 1, 0, 0, 1],
      [0, 1, 1, 0, 0, 1, 1],
      [0, 1, 2, 3, 4, 5, 6].map((k) => k * 1000),
    );
    expect(pieceLapPoint(loop)).toBe(4);
    expect(pieceLengthM(loop)).toBe(4000);
    const line = piece([0, 0, 1], [0, 1, 1], [0, 1000, 2000]);
    expect(pieceLapPoint(line)).toBe(-1);
    expect(pieceLengthM(line)).toBe(2000);
  });
});

describe('speedFactor', () => {
  const strip = (r: ReturnType<typeof searchHikes>) => {
    return JSON.stringify({ ...r, timings: undefined, elapsedMs: undefined });
  };

  it('1.0 gives the same result as no factor', async () => {
    const ctx = await sampleContext();
    const base = searchHikes(ctx, sampleParams);
    const one = searchHikes(ctx, { ...sampleParams, speedFactor: 1 });
    expect(strip(one)).toBe(strip(base));
  });

  it('1.3 lengthens the hike by exactly 30% and shrinks the feasible set', async () => {
    const ctx = await sampleContext();
    const params = { ...sampleParams, hikeMinutes: { min: 30, max: 120 } };
    const base = searchHikes(ctx, params);
    const slow = searchHikes(ctx, { ...params, speedFactor: 1.3 });
    expect(slow.hits.length).toBeGreaterThan(0);
    expect(slow.feasibleSections).toBeLessThanOrEqual(base.feasibleSections);
    const slowScan = scanSections(ctx.trails, ...scanInputs(ctx), 30, 120, 1.3);
    const baseScan = scanSections(ctx.trails, ...scanInputs(ctx), 30, 120);
    expect(slowScan.feasible).toBeLessThan(baseScan.feasible);
    for (let i = 0; i < baseScan.hike.length; i++) {
      const same =
        slowScan.fromIdx[i] === baseScan.fromIdx[i] && slowScan.toIdx[i] === baseScan.toIdx[i];
      if (slowScan.fromIdx[i] === -1 || !same) continue;
      expect(slowScan.hike[i]).toBeCloseTo((baseScan.hike[i] ?? NaN) * 1.3, 9);
    }
    for (const h of slow.hits) {
      expect(h.hikeMinutes).toBeGreaterThanOrEqual(30);
      expect(h.hikeMinutes).toBeLessThanOrEqual(120);
      expect(itineraryProblems(h, { ...params, speedFactor: 1.3 }, slow.homeBy)).toEqual([]);
      expect(h.trailMinutes).toBeCloseTo((h.trailM / 1000) * 15 * 1.3 + (h.climbM / 10) * 1.3, 9);
    }
  });

  it('the reference agrees with the scan at 1.2', async () => {
    const ctx = await sampleContext();
    const [f, b] = scanInputs(ctx);
    const scan = scanSections(ctx.trails, f, b, 0, 10_000, 1.2);
    let timed = 0;
    ctx.trails.trails.sections.forEach((s, i) => {
      const ref = sectionPairReference(
        ctx.trails.trails,
        s,
        f,
        b,
        0,
        10_000,
        ctx.trails.secNature[i] ?? NaN,
        MIN_NATURE_SHARE,
        1.2,
      );
      if (!ref) {
        expect(scan.fromIdx[i]).toBe(-1);
        return;
      }
      timed++;
      expect(scan.hike[i]).toBe(ref.hike);
    });
    expect(timed).toBe(scan.feasible);
  });
});

function scanInputs(ctx: SearchContext) {
  const near = stopsNear(ctx.index, AZRIELI.lat, AZRIELI.lon, 1000);
  const walk = new Int32Array(ctx.index.tt.stopCount);
  for (const n of near) walk[n.stop] = n.minutes;
  const out = forward(
    ctx.index,
    near.map((n) => ({ stop: n.stop, time: 480 + n.minutes })),
  );
  const back = backward(
    ctx.index,
    near.map((n) => ({ stop: n.stop, time: dayEnd(ctx.index.tt) - n.minutes })),
  );
  return [
    chooseJourneys(ctx.index, out, ctx.trails.accessStops, walk, 600, 'tightened'),
    chooseJourneys(ctx.index, back, ctx.trails.accessStops, walk, 600, 'tightened'),
  ] as const;
}

describe('area', () => {
  /** A tiny box round a point. */
  const box = (lat: number, lon: number, d = 1e-9): Area => ({
    south: lat - d,
    west: lon - d,
    north: lat + d,
    east: lon + d,
  });
  /** The coordinates of a section's start access point, read straight from the trails. */
  const startOf = (ctx: SearchContext, section: number) => {
    const t = ctx.trails.trails;
    const ap = t.accessPoints[t.sections[section]?.from ?? -1];
    const pts = t.pieces[ap?.piece ?? -1]?.points;
    return { lat: pts?.lat[ap?.point ?? -1], lon: pts?.lon[ap?.point ?? -1] };
  };
  const strip = (r: SearchResult) => ({ ...r, elapsedMs: 0, timings: null });
  /** Every piece one relation: one result, with other stretches (other pieces) as options. */
  async function oneTrailContext(): Promise<SearchContext> {
    const ctx = await sampleContext();
    const trails = ctx.trails.trails;
    const merged = { ...trails, pieces: trails.pieces.map((p) => ({ ...p, relationId: 42 })) };
    return { ...ctx, trails: prepareTrails(merged, ctx.meta.stops) };
  }

  it('gives each hit the coordinates of its section start (startLat/startLon)', async () => {
    const ctx = await oneTrailContext();
    const r = searchHikes(ctx, sampleParams);
    expect(r.hits.length).toBeGreaterThan(0);
    for (const h of r.hits)
      for (const x of [h, ...h.otherOptions]) {
        const s = startOf(ctx, x.section);
        expect(Number.isFinite(x.startLat) && Number.isFinite(x.startLon)).toBe(true);
        expect([x.startLat, x.startLon]).toEqual([s.lat, s.lon]);
      }
  });

  it('keeps only sections starting in the area (edges included)', async () => {
    const ctx = await sampleContext();
    const all = searchHikes(ctx, sampleParams);
    const first = all.hits[0];
    if (!first) throw new Error('no hits');
    // A point-sized box on the first hit's start: inclusive edges keep it.
    const exact: Area = {
      south: first.startLat,
      north: first.startLat,
      west: first.startLon,
      east: first.startLon,
    };
    const r = searchHikes(ctx, { ...sampleParams, area: exact });
    expect(r.hits.map((h) => h.section)).toContain(first.section);
    for (const h of r.hits)
      for (const x of [h, ...h.otherOptions])
        expect(inArea(exact, x.startLat, x.startLon)).toBe(true);
    expect(r.hits.length).toBeLessThan(all.hits.length);
    expect(r.feasibleSections).toBeLessThan(all.feasibleSections);
    expect(r.feasibleTrails).toBe(r.hits.length);
    // An area over everything changes nothing.
    const world: Area = { south: -90, west: -180, north: 90, east: 180 };
    expect(strip(searchHikes(ctx, { ...sampleParams, area: world }))).toEqual(strip(all));
  });

  it("picks a trail's best section starting in the area, and its options there only", async () => {
    const ctx = await oneTrailContext();
    const all = searchHikes(ctx, sampleParams);
    expect(all.hits).toHaveLength(1);
    const best = all.hits[0];
    const option = best?.otherOptions.find(
      (o) => o.startLat !== best.startLat || o.startLon !== best.startLon,
    );
    if (!best || !option) throw new Error('no option starting elsewhere');
    const area = box(option.startLat, option.startLon);
    const r = searchHikes(ctx, { ...sampleParams, area });
    expect(r.hits).toHaveLength(1);
    const hit = r.hits[0];
    expect(hit?.relationId).toBe(42);
    expect(hit?.section).not.toBe(best.section);
    expect(inArea(area, hit?.startLat ?? NaN, hit?.startLon ?? NaN)).toBe(true);
    for (const o of hit?.otherOptions ?? [])
      expect(inArea(area, o.startLat, o.startLon)).toBe(true);
    // The whole country's best starts elsewhere.
    expect(inArea(area, best.startLat, best.startLon)).toBe(false);
  });

  it('still finds the focus stretch outside the area', async () => {
    const ctx = await sampleContext();
    const first = searchHikes(ctx, sampleParams).hits[0];
    if (!first) throw new Error('no hits');
    const focus = hitStretch(first);
    const nowhere: Area = { south: 0, west: 0, north: 1, east: 1 };
    const inside = searchHikes(ctx, { ...sampleParams, focus });
    const outside = searchHikes(ctx, { ...sampleParams, focus, area: nowhere });
    expect(outside.hits).toEqual([]);
    expect(outside.focusHit?.section).toBe(first.section);
    expect(outside.focusHit).toEqual(inside.focusHit);
  });

  it('counts the relaxations in the area', async () => {
    const ctx = await sampleContext();
    const params = { ...sampleParams, hikeMinutes: { min: 150, max: 200 } };
    const everywhere = searchHikes(ctx, params);
    const wider = (r: SearchResult) => r.relaxations?.find((x) => x.kind === 'hikeRange')?.trails;
    expect(wider(everywhere)).toBeGreaterThan(0);
    // Nothing starts in the sea: every suggestion finds 0 there.
    const sea: Area = { south: 31.5, west: 33.5, north: 32, east: 34 };
    const r = searchHikes(ctx, { ...params, area: sea });
    expect(r.hits).toEqual([]);
    expect(r.relaxations?.map((x) => x.kind)).toEqual(everywhere.relaxations?.map((x) => x.kind));
    for (const x of r.relaxations ?? []) expect(x.trails).toBe(0);
    // Round one trail's start: the wider range finds it there.
    const one = searchHikes(ctx, { ...params, hikeMinutes: { min: 90, max: 260 } }).hits[0];
    if (!one) throw new Error('no hits');
    const near = searchHikes(ctx, { ...params, area: box(one.startLat, one.startLon) });
    expect(near.hits).toEqual([]);
    expect(wider(near)).toBeGreaterThan(0);
    expect(wider(near)).toBeLessThanOrEqual(wider(everywhere) ?? 0);
  });

  it('reuses the RAPTOR runs when only area or limit change, with the same results', async () => {
    const ctx = await sampleContext();
    const first = searchHikes(ctx, sampleParams);
    expect(first.timings.reused).toBe(false);
    const area: Area = { south: 31, west: 34, north: 32, east: 35.5 };
    const again = searchHikes(ctx, { ...sampleParams, area, limit: 3 });
    expect(again.timings.reused).toBe(true);
    expect(again.timings.raptor).toBe(0);
    const fresh = searchHikes(ctx, { ...sampleParams, area, limit: 3 }, { reuse: false });
    expect(fresh.timings.reused).toBe(false);
    expect(strip(again)).toEqual(strip(fresh));
    // Any other input runs RAPTOR again.
    const later = { ...sampleParams, area, earliestDeparture: 9 * 60 };
    expect(searchHikes(ctx, later).timings.reused).toBe(false);
    const tighter = { ...sampleParams, area, maxTransportMinutes: 170 };
    expect(searchHikes(ctx, tighter).timings.reused).toBe(false);
  });
});
