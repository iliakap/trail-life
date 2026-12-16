import { describe, expect, it } from 'vitest';
import { backward, forward, journey } from './raptor.ts';
import {
  bestAccessStops,
  chooseJourneys,
  dayEnd,
  prepareTrails,
  searchHikes,
  searchRuns,
  tightenBack,
  tightenOut,
  timeSections,
  type SearchContext,
  type SearchParams,
} from './search.ts';
import { itineraryProblems, sampleDataset, tinyNetwork } from './testing.ts';
import { buildIndex, stopsNear } from './timetable-index.ts';
import { pieceLapPoint, pieceLengthM, sectionTiming, type TrailPiece } from './trails.ts';

const AZRIELI = { lat: 32.0745, lon: 34.7918 };

async function sampleContext(day = 0): Promise<SearchContext> {
  const sample = await sampleDataset();
  const tt = sample.days[day];
  if (!tt) throw new Error('no day');
  return { meta: sample.meta, trails: prepareTrails(sample.trails), index: buildIndex(tt) };
}

const sampleParams: SearchParams = {
  date: '2026-12-15',
  origin: AZRIELI,
  earliestDeparture: 8 * 60,
  maxTransportMinutes: 180,
  hikeMinutes: { min: 30, max: 600 },
};

describe('searchHikes on the sample dataset', () => {
  it('finds hikes whose itineraries hang together, one per piece, ranked', async () => {
    const ctx = await sampleContext();
    const r = searchHikes(ctx, sampleParams);
    expect(r.originStops).toBeGreaterThan(0);
    expect(r.hits.length).toBeGreaterThan(0);
    for (const h of r.hits) expect(itineraryProblems(h, sampleParams, r.homeBy)).toEqual([]);
    expect(new Set(r.hits.map((h) => h.piece)).size).toBe(r.hits.length);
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

  it('finds nothing without stops near the origin', async () => {
    const ctx = await sampleContext();
    const r = searchHikes(ctx, { ...sampleParams, origin: { lat: 29.55, lon: 34.95 } });
    expect(r).toMatchObject({ originStops: 0, hits: [] });
  });

  it('agrees with sectionTiming() on every section', async () => {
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
    const best = bestAccessStops(prep, f.time, b.time);
    const { hike, margin } = timeSections(prep, best, f.time, b.time);
    let timed = 0;
    prep.trails.sections.forEach((s, i) => {
      const ref = sectionTiming(prep.trails, s, f.time, b.time);
      if (!ref) {
        expect(hike[i]).toBeNaN();
        return;
      }
      timed++;
      expect(hike[i]).toBe(ref.hikeMinutes);
      expect(margin[i]).toBe(ref.margin);
      expect(prep.apStop[best.startIdx[s.from] ?? -1]).toBe(ref.fromStop);
      expect(prep.apStop[best.endIdx[s.to] ?? -1]).toBe(ref.toStop);
      expect(best.start[s.from]).toBe(ref.trailStart);
      expect(best.end[s.to]).toBe(ref.trailEnd);
    });
    expect(timed).toBeGreaterThan(0);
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

  it('prefers fewer rides when they are only a few minutes slower', () => {
    // With a loose limit D is 09:50 (2 rides) vs 10:00 (1 ride): 10 minutes, so 2 rides.
    const c = chooseJourneys(ix, out, [at('D')], walk, 1000, 'tightened');
    expect(c.rides[at('D')]).toBe(2);
  });
});

describe('searchRuns', () => {
  const p = { ...sampleParams, hikeMinutes: { min: 180, max: 360 } };
  it('adds earlier deadlines well before home by', () => {
    expect(searchRuns(p, 29 * 60, 'extraRuns').deadlines).toEqual([29 * 60, 1320, 1140, 960]);
    expect(searchRuns(p, 20 * 60, 'extraRuns').deadlines).toEqual([1200, 1140, 960]);
    expect(searchRuns(p, 17 * 60, 'extraRuns').deadlines).toEqual([1020, 960]);
    expect(searchRuns(p, 29 * 60, 'tightened')).toEqual({ departures: [480], deadlines: [1740] });
  });
});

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
