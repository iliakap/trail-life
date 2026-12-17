import { describe, expect, it } from 'vitest';
import {
  buildIndex,
  decodeTrails,
  hitStretch,
  stretchOverlap,
  type Stretch,
  encodeTrails,
  prepareTrails,
  searchHikes,
  type SearchHit,
  type SearchParams,
} from '@trail-transit/shared';
import { sampleDataset } from '@trail-transit/shared/testing';
import {
  FAVOURITES_KEY,
  HOME_KEY,
  PACE_KEY,
  favouriteKey,
  favouriteOf,
  isFavourite,
  loadFavourites,
  loadHome,
  loadMapCollapsed,
  loadPace,
  MAP_COLLAPSED_KEY,
  MAX_NAME_LENGTH,
  sameHike,
  type Favourite,
  pacePercent,
  saveFavourites,
  saveHome,
  saveMapCollapsed,
  savePace,
  snapPace,
  toggleFavourite,
  type Store,
} from './personal.ts';

function fakeStore(initial: Record<string, string> = {}): Store & { data: Map<string, string> } {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem: (k) => data.get(k) ?? null,
    setItem: (k, v) => void data.set(k, v),
    removeItem: (k) => void data.delete(k),
  };
}

const throwingStore: Store = {
  getItem: () => {
    throw new Error('blocked');
  },
  setItem: () => {
    throw new Error('blocked');
  },
  removeItem: () => {
    throw new Error('blocked');
  },
};

const AZRIELI = { lat: 32.0745, lon: 34.7918 };
const params: SearchParams = {
  date: '2026-12-15',
  origin: AZRIELI,
  earliestDeparture: 8 * 60,
  maxTransportMinutes: 180,
  hikeMinutes: { min: 30, max: 600 },
};

async function sampleCtx(reverseSections: boolean) {
  const sample = await sampleDataset();
  const tt = sample.days[0];
  if (!tt) throw new Error('no day');
  // A "rebuild": the trails file written and read again, optionally with the sections in
  // another order (so every section index changes).
  const trails = decodeTrails(encodeTrails(sample.trails));
  if (reverseSections) trails.sections.reverse();
  return {
    meta: sample.meta,
    trails: prepareTrails(trails, sample.meta.stops),
    index: buildIndex(tt),
  };
}

async function sampleSearch(reverseSections: boolean): Promise<SearchHit[]> {
  const r = searchHikes(await sampleCtx(reverseSections), params);
  return r.hits.flatMap((h) => [h, ...h.otherOptions]);
}

describe('pace', () => {
  it('snaps to the offered steps and defaults to 1', () => {
    expect(snapPace(1.23)).toBe(1.2);
    expect(snapPace(0)).toBe(0.7);
    expect(snapPace(9)).toBe(1.5);
    expect(snapPace('fast')).toBe(1);
    expect(snapPace(NaN)).toBe(1);
    expect(pacePercent(1.2)).toBe(20);
    expect(pacePercent(0.8)).toBe(-20);
  });

  it('saves, loads, and falls back on corrupt data or a blocked store', () => {
    const s = fakeStore();
    expect(loadPace(s)).toBe(1);
    savePace(1.3, s);
    expect(loadPace(s)).toBe(1.3);
    savePace(1, s);
    expect(s.data.has(PACE_KEY)).toBe(false);
    s.data.set(PACE_KEY, '{not json');
    expect(loadPace(s)).toBe(1);
    s.data.set(PACE_KEY, '"fast"');
    expect(loadPace(s)).toBe(1);
    expect(loadPace(throwingStore)).toBe(1);
    expect(() => {
      savePace(1.2, throwingStore);
    }).not.toThrow();
    expect(loadPace(undefined)).toBe(1);
  });
});

describe('home', () => {
  it('saves, loads, renames and clears', () => {
    const s = fakeStore();
    expect(loadHome(s)).toBeUndefined();
    saveHome({ name: '', lat: 32.07, lon: 34.79 }, s);
    expect(loadHome(s)).toEqual({ name: '', lat: 32.07, lon: 34.79 });
    saveHome({ name: 'Dad’s flat', lat: 32.07, lon: 34.79 }, s);
    expect(loadHome(s)?.name).toBe('Dad’s flat');
    saveHome(undefined, s);
    expect(loadHome(s)).toBeUndefined();
    expect(s.data.has(HOME_KEY)).toBe(false);
  });

  it('falls back to no home on corrupt data', () => {
    for (const bad of [
      '{oops',
      'null',
      '[]',
      '"home"',
      '{"lat":"32","lon":34}',
      '{"lat":95,"lon":34}',
      '{"lat":32}',
    ])
      expect(loadHome(fakeStore({ [HOME_KEY]: bad })), bad).toBeUndefined();
    expect(loadHome(throwingStore)).toBeUndefined();
    // A bad name alone does not lose the place.
    expect(loadHome(fakeStore({ [HOME_KEY]: '{"lat":32,"lon":34,"name":7}' }))).toEqual({
      name: '',
      lat: 32,
      lon: 34,
    });
  });
});

describe('favourites storage', () => {
  it('saves, loads, un-stars, and keeps the newest first', async () => {
    const hits = await sampleSearch(false);
    const [a, b] = [hits[0], hits.find((h) => h.relationId !== hits[0]?.relationId)];
    if (!a || !b) throw new Error('sample data needs two trails');
    const s = fakeStore();
    let list = toggleFavourite([], a);
    list = toggleFavourite(list, b);
    saveFavourites(list, s);
    expect(JSON.parse(s.data.get(FAVOURITES_KEY) ?? '{}')).toMatchObject({ v: 1 });
    const loaded = loadFavourites(s);
    expect(loaded).toEqual(list);
    expect(loaded.map((f) => f.key)).toEqual([
      favouriteKey(hitStretch(b)),
      favouriteKey(hitStretch(a)),
    ]);
    // What the list shows is stored with it.
    expect(loaded[1]).toMatchObject({
      name: a.name,
      trailM: Math.round(a.trailM),
      climbM: Math.round(a.climbM),
      relationId: a.relationId,
    });
    expect(isFavourite(loaded, a)).toBe(true);
    const less = toggleFavourite(loaded, a);
    expect(less.map((f) => f.key)).toEqual([favouriteKey(hitStretch(b))]);
    saveFavourites([], s);
    expect(s.data.has(FAVOURITES_KEY)).toBe(false);
  });

  it('drops unreadable entries and survives corrupt data', () => {
    const good = {
      relationId: 7,
      pieceLat: 32.5,
      pieceLon: 35.1,
      pieceLengthM: 8000,
      startAlongM: 0,
      endAlongM: 4000,
      name: 'Trail',
      trailM: 4000,
      climbM: 120,
    };
    const store = (value: unknown) => fakeStore({ [FAVOURITES_KEY]: JSON.stringify(value) });
    const list = loadFavourites(
      store({
        v: 1,
        list: [good, good, null, 'x', { ...good, name: '' }, { ...good, pieceLat: undefined }],
      }),
    );
    expect(list.map((f) => f.key)).toEqual(['7@32500,35100,80:0-4000']);
    expect(list[0]).toMatchObject({ loopM: 0, isLoop: false, nameGenerated: false });
    // A bare array (old data) or another version is not ours.
    expect(loadFavourites(store([good]))).toEqual([]);
    expect(loadFavourites(store({ v: 2, list: [good] }))).toEqual([]);
    for (const bad of ['{oops', '{}', '5', 'null'])
      expect(loadFavourites(fakeStore({ [FAVOURITES_KEY]: bad })), bad).toEqual([]);
    expect(loadFavourites(throwingStore)).toEqual([]);
  });

  it('caps the stored name length', () => {
    const long = 'x'.repeat(5000);
    const entry = {
      relationId: 7,
      pieceLat: 1,
      pieceLon: 1,
      pieceLengthM: 5000,
      startAlongM: 0,
      endAlongM: 4000,
      name: long,
      nameEn: long,
      trailM: 4000,
      climbM: 1,
    };
    const [f] = loadFavourites(
      fakeStore({ [FAVOURITES_KEY]: JSON.stringify({ v: 1, list: [entry] }) }),
    );
    expect(f?.name.length).toBe(MAX_NAME_LENGTH);
    expect(f?.nameEn?.length).toBe(MAX_NAME_LENGTH);
  });
});

const piece = { relationId: 5, pieceLat: 32.5, pieceLon: 35.1, pieceLengthM: 10_000 };
const loop = (startAlongM: number, endAlongM: number): Stretch => ({
  ...piece,
  loopM: 10_000,
  startAlongM,
  endAlongM,
});
const line = (startAlongM: number, endAlongM: number): Stretch => ({
  ...piece,
  loopM: 0,
  startAlongM,
  endAlongM,
});
const asFavourite = (s: Stretch): Favourite => ({
  ...s,
  key: favouriteKey(s),
  name: 'x',
  nameGenerated: false,
  nameEnGenerated: false,
  isLoop: s.loopM > 0,
  trailM: 1,
  climbM: 1,
});

describe('favourite identity', () => {
  it('is the same after a rebuild that renumbers every section, and is found by a lookup', async () => {
    const before = await sampleSearch(false);
    const rebuilt = await sampleCtx(true);
    const after = searchHikes(rebuilt, params);
    const afterHits = after.hits.flatMap((h) => [h, ...h.otherOptions]);
    expect(before.length).toBeGreaterThan(1);
    // The section indices really changed ...
    const sectionOf = (hits: SearchHit[]) =>
      new Map(hits.map((h) => [favouriteKey(hitStretch(h)), h.section]));
    const a = sectionOf(before);
    const b = sectionOf(afterHits);
    expect([...a.keys()].sort()).toEqual([...b.keys()].sort());
    expect([...a].some(([k, sec]) => b.get(k) !== sec)).toBe(true);
    // ... but a starred hike is still starred, and a lookup by its stretch finds it again.
    const stars = before.map(favouriteOf);
    for (const h of afterHits) expect(isFavourite(stars, h)).toBe(true);
    for (const f of stars) {
      const found = searchHikes(rebuilt, { ...params, focus: f }).focusHit;
      expect(found && favouriteKey(hitStretch(found)), f.key).toBe(f.key);
    }
  });

  it('a lookup finds nothing for another relation, and for a stretch elsewhere on the trail', async () => {
    const ctx = await sampleCtx(false);
    const h = searchHikes(ctx, params).hits[0];
    if (!h) throw new Error('no hit');
    const f = favouriteOf(h);
    const focusHit = (s: Stretch) => searchHikes(ctx, { ...params, focus: s }).focusHit;
    expect(focusHit(f)?.relationId).toBe(h.relationId);
    expect(focusHit({ ...f, relationId: 1 })).toBeUndefined();
    expect(focusHit({ ...f, startAlongM: 900_000, endAlongM: 905_000 })).toBeUndefined();
    // Another piece (first point) of the same relation is not this hike.
    expect(focusHit({ ...f, pieceLat: f.pieceLat + 0.5 })).toBeUndefined();
  });

  it('keeps pieces of one relation apart (distances restart at 0 on each)', () => {
    const a = line(1000, 5000);
    const b = { ...a, pieceLat: 32.9, pieceLon: 35.3, pieceLengthM: 7000 };
    expect(favouriteKey(a)).not.toBe(favouriteKey(b));
    expect(stretchOverlap(a, b)).toBe(0);
    expect(sameHike(asFavourite(a), b)).toBe(false);
    expect(sameHike(asFavourite(a), a)).toBe(true);
    // A rebuild nudging the piece's first point by tens of meters is still the same piece.
    expect(
      sameHike(asFavourite(a), { ...a, pieceLat: a.pieceLat + 0.0004, pieceLengthM: 10_040 }),
    ).toBe(true);
  });
});

describe('overlap on a loop', () => {
  // A 10 000 m lap: 9000 -> 11000 crosses the start (it is 9000 -> 1000 round the circle).
  const across = loop(9000, 11_000);

  it('does not read a wrapped section as the other arc', () => {
    expect(stretchOverlap(across, loop(1000, 9000))).toBe(0);
    expect(stretchOverlap(loop(1000, 9000), across)).toBe(0);
  });

  it('matches a stretch inside the wrapped one, on either side of the start', () => {
    expect(stretchOverlap(across, loop(9200, 9800))).toBe(1);
    expect(stretchOverlap(across, loop(200, 800))).toBe(1);
    expect(stretchOverlap(across, loop(10_200, 10_800))).toBe(1);
    expect(stretchOverlap(across, loop(9500, 10_500))).toBe(1);
    // Half in, half out.
    expect(stretchOverlap(across, loop(500, 1500))).toBeCloseTo(0.5, 6);
  });

  it('a twin a lap later is the same hike, the other arc is not', () => {
    const f = asFavourite(loop(0, 4000));
    expect(sameHike(f, loop(10_000, 14_000))).toBe(true);
    expect(sameHike(f, loop(4000, 0))).toBe(false);
    expect(stretchOverlap(f, loop(10_000, 14_000))).toBe(1);
    const g = asFavourite(across);
    expect(sameHike(g, loop(9050, 10_950))).toBe(true);
    expect(sameHike(g, loop(1000, 9000))).toBe(false);
  });

  it('a line does not wrap', () => {
    expect(stretchOverlap(line(9000, 11_000), line(200, 800))).toBe(0);
  });
});

describe('map strip collapsed', () => {
  it('is shown by default, remembers a hide, and forgets it when shown again', () => {
    const store = fakeStore();
    expect(loadMapCollapsed(store)).toBe(false);
    saveMapCollapsed(true, store);
    expect(store.data.get(MAP_COLLAPSED_KEY)).toBe('true');
    expect(loadMapCollapsed(store)).toBe(true);
    saveMapCollapsed(false, store);
    expect(store.data.has(MAP_COLLAPSED_KEY)).toBe(false);
    expect(loadMapCollapsed(store)).toBe(false);
  });

  it('tolerates foreign values and blocked storage', () => {
    expect(loadMapCollapsed(fakeStore({ [MAP_COLLAPSED_KEY]: '"yes"' }))).toBe(false);
    expect(loadMapCollapsed(fakeStore({ [MAP_COLLAPSED_KEY]: '{' }))).toBe(false);
    expect(loadMapCollapsed(throwingStore)).toBe(false);
    expect(() => {
      saveMapCollapsed(true, throwingStore);
    }).not.toThrow();
  });
});
