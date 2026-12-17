import { describe, expect, it } from 'vitest';
import {
  buildIndex,
  decodeTrails,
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
  loadPace,
  matchFavourite,
  pacePercent,
  saveFavourites,
  saveHome,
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

async function sampleSearch(reverseSections: boolean): Promise<SearchHit[]> {
  const sample = await sampleDataset();
  const tt = sample.days[0];
  if (!tt) throw new Error('no day');
  // A "rebuild": the trails file written and read again, optionally with the sections in
  // another order (so every section index changes).
  const trails = decodeTrails(encodeTrails(sample.trails));
  if (reverseSections) trails.sections.reverse();
  const ctx = {
    meta: sample.meta,
    trails: prepareTrails(trails, sample.meta.stops),
    index: buildIndex(tt),
  };
  const r = searchHikes(ctx, params);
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
    const loaded = loadFavourites(s);
    expect(loaded).toEqual(list);
    expect(loaded.map((f) => f.key)).toEqual([favouriteKey(b), favouriteKey(a)]);
    // What the list shows is stored with it.
    expect(loaded[1]).toMatchObject({
      name: a.name,
      trailM: Math.round(a.trailM),
      climbM: Math.round(a.climbM),
      relationId: a.relationId,
    });
    expect(isFavourite(loaded, a)).toBe(true);
    const less = toggleFavourite(loaded, a);
    expect(less.map((f) => f.key)).toEqual([favouriteKey(b)]);
    saveFavourites([], s);
    expect(s.data.has(FAVOURITES_KEY)).toBe(false);
  });

  it('drops unreadable entries and survives corrupt data', () => {
    const good = {
      relationId: 7,
      startM: 0,
      endM: 4000,
      name: 'Trail',
      trailM: 4000,
      climbM: 120,
    };
    const s = fakeStore({
      [FAVOURITES_KEY]: JSON.stringify([
        good,
        good,
        null,
        'x',
        { ...good, name: '' },
        { relationId: 'a' },
      ]),
    });
    const list = loadFavourites(s);
    expect(list.map((f) => f.key)).toEqual(['7:0-4000']);
    expect(list[0]).toMatchObject({ loopM: 0, isLoop: false, nameGenerated: false });
    for (const bad of ['{oops', '{}', '5', 'null'])
      expect(loadFavourites(fakeStore({ [FAVOURITES_KEY]: bad })), bad).toEqual([]);
    expect(loadFavourites(throwingStore)).toEqual([]);
  });
});

describe('favourite identity', () => {
  it('is the same after a rebuild that renumbers every section', async () => {
    const before = await sampleSearch(false);
    const after = await sampleSearch(true);
    expect(before.length).toBeGreaterThan(1);
    // The section indices really changed ...
    const sectionOf = (hits: SearchHit[]) => new Map(hits.map((h) => [favouriteKey(h), h.section]));
    const a = sectionOf(before);
    const b = sectionOf(after);
    expect([...a.keys()].sort()).toEqual([...b.keys()].sort());
    expect([...a].some(([k, sec]) => b.get(k) !== sec)).toBe(true);
    // ... but a starred hike is still found, and is still starred.
    const stars = before.map(favouriteOf);
    for (const h of after) expect(isFavourite(stars, h)).toBe(true);
    for (const f of stars) {
      const found = matchFavourite(f, after);
      expect(found && favouriteKey(found), f.key).toBe(f.key);
    }
  });

  it('matches by overlap, prefers the same direction, and says nothing when absent', async () => {
    const hits = await sampleSearch(false);
    const h = hits[0];
    if (!h) throw new Error('no hit');
    const f = favouriteOf(h);
    expect(matchFavourite(f, [h])).toBe(h);
    // Another trail, or a relation no longer in the data, finds nothing.
    expect(matchFavourite({ ...f, relationId: 1 }, hits)).toBeUndefined();
    expect(matchFavourite(f, [])).toBeUndefined();
    // A section far along the same trail does not count; the reverse of the stretch does,
    // but the same direction wins when both are there.
    const far = { ...h, startAlongM: h.endAlongM + 5000, endAlongM: h.endAlongM + 9000 };
    expect(matchFavourite(f, [far])).toBeUndefined();
    const reverse = { ...h, startAlongM: h.endAlongM, endAlongM: h.startAlongM };
    expect(matchFavourite(f, [reverse])).toBe(reverse);
    expect(matchFavourite(f, [reverse, h])).toBe(h);
  });

  it('wraps positions on a loop', async () => {
    const hits = await sampleSearch(false);
    const h = hits[0];
    if (!h) throw new Error('no hit');
    const f = { ...favouriteOf(h), loopM: 10_000, startM: 9_000, endM: 9_900 };
    const lapLater = { ...h, startAlongM: 9_050, endAlongM: 9_900 };
    expect(isFavourite([f], { ...lapLater, startAlongM: 9_050 })).toBe(true);
    expect(isFavourite([f], { ...lapLater, startAlongM: 40, endAlongM: 800 })).toBe(false);
    // The start 100 m past the seam is within reach of 9_950 by wrapping.
    const g = { ...f, startM: 9_950, endM: 9_990 };
    expect(isFavourite([g], { ...h, startAlongM: 40, endAlongM: 60 })).toBe(true);
  });
});
