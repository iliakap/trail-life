// What the app remembers about the person, in localStorage only (never sent anywhere): the
// pace (speed factor, TECH_DESIGN Q10), a saved "home" starting point and starred hikes. Every
// loader tolerates a missing, corrupt or foreign value and falls back to the default.
import { hitStretch, samePiece, type Stretch } from '@trail-transit/shared';
import type { SearchHit } from '../protocol.ts';

/** The part of Storage used here; tests pass a fake. */
export type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

/** The browser's localStorage, or undefined where it is missing or blocked. */
export function browserStore(): Store | undefined {
  try {
    return typeof localStorage === 'undefined' ? undefined : localStorage;
  } catch {
    return undefined;
  }
}

function read(store: Store | undefined, key: string): unknown {
  try {
    const raw = store?.getItem(key);
    return raw == null ? undefined : (JSON.parse(raw) as unknown);
  } catch {
    return undefined;
  }
}

function write(store: Store | undefined, key: string, value: unknown): void {
  try {
    if (value === undefined) store?.removeItem(key);
    else store?.setItem(key, JSON.stringify(value));
  } catch {
    // Storage full or blocked: the setting lasts until the page closes.
  }
}

const isObject = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null;
const isNum = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);

// ---------------------------------------------------------------------------------------------
// Pace

export const PACE_KEY = 'trail-transit.pace';
/** The speed factors the slider offers: 0.7 = brisk (30% less time), 1.5 = relaxed (50% more). */
export const PACE_STEPS: readonly number[] = [0.7, 0.8, 0.9, 1, 1.1, 1.2, 1.3, 1.4, 1.5];
export const DEFAULT_PACE = 1;

/** The step nearest to `x`, or the default when x is not a number. */
export function snapPace(x: unknown): number {
  if (!isNum(x)) return DEFAULT_PACE;
  let best = DEFAULT_PACE;
  for (const s of PACE_STEPS) if (Math.abs(s - x) < Math.abs(best - x)) best = s;
  return best;
}

export function loadPace(store: Store | undefined = browserStore()): number {
  return snapPace(read(store, PACE_KEY));
}

export function savePace(pace: number, store: Store | undefined = browserStore()): void {
  write(store, PACE_KEY, pace === DEFAULT_PACE ? undefined : snapPace(pace));
}

/** The change in hiking time as a whole percent: 1.2 -> +20, 0.8 -> -20. */
export function pacePercent(pace: number): number {
  return Math.round((pace - 1) * 100);
}

// ---------------------------------------------------------------------------------------------
// Home

export const HOME_KEY = 'trail-transit.home';
export const MAX_HOME_NAME = 40;

export type Home = {
  /** What the person called it; '' means the default name ("Home"). */
  name: string;
  lat: number;
  lon: number;
};

export function loadHome(store: Store | undefined = browserStore()): Home | undefined {
  const x = read(store, HOME_KEY);
  if (!isObject(x) || !isNum(x.lat) || !isNum(x.lon)) return undefined;
  if (Math.abs(x.lat) > 90 || Math.abs(x.lon) > 180) return undefined;
  const name = typeof x.name === 'string' ? x.name.slice(0, MAX_HOME_NAME) : '';
  return { name, lat: x.lat, lon: x.lon };
}

/** Save the home place; undefined clears it. */
export function saveHome(home: Home | undefined, store: Store | undefined = browserStore()): void {
  write(store, HOME_KEY, home);
}

// ---------------------------------------------------------------------------------------------
// Browse map (narrow screens): hidden or shown above the list

export const MAP_COLLAPSED_KEY = 'trail-transit.mapCollapsed';

/** True when the person hid the map strip; shown by default. */
export function loadMapCollapsed(store: Store | undefined = browserStore()): boolean {
  return read(store, MAP_COLLAPSED_KEY) === true;
}

export function saveMapCollapsed(
  collapsed: boolean,
  store: Store | undefined = browserStore(),
): void {
  write(store, MAP_COLLAPSED_KEY, collapsed ? true : undefined);
}

// ---------------------------------------------------------------------------------------------
// Favourites

export const FAVOURITES_KEY = 'trail-transit.favourites';
export const FAVOURITES_VERSION = 1;
export const MAX_FAVOURITES = 200;
export const MAX_NAME_LENGTH = 120;

/**
 * A starred hike. Identity: a Stretch (shared search.ts): the OSM relation, the piece of it
 * (first point and length) and where the section starts and ends along the piece. Never the
 * section index, which changes with every data build. The rest is what the list shows without
 * any data loaded.
 */
export type Favourite = Stretch & {
  key: string;
  name: string;
  nameEn?: string;
  nameGenerated: boolean;
  nameEnGenerated: boolean;
  isLoop: boolean;
  trailM: number;
  climbM: number;
};

/**
 * The stable key: relation, piece (first point to ~100 m, length to 100 m) and the section's
 * ends in whole meters. Two hikes of different pieces of one relation never share a key.
 */
export function favouriteKey(s: Stretch): string {
  const piece = [
    Math.round(s.pieceLat * 1000),
    Math.round(s.pieceLon * 1000),
    Math.round(s.pieceLengthM / 100),
  ].join(',');
  return `${String(s.relationId)}@${piece}:${String(Math.round(s.startAlongM))}-${String(Math.round(s.endAlongM))}`;
}

export function favouriteOf(h: SearchHit): Favourite {
  const st = hitStretch(h);
  const f: Favourite = {
    ...st,
    startAlongM: Math.round(st.startAlongM),
    endAlongM: Math.round(st.endAlongM),
    pieceLengthM: Math.round(st.pieceLengthM),
    loopM: Math.round(st.loopM),
    key: '',
    name: h.name.slice(0, MAX_NAME_LENGTH),
    nameGenerated: h.nameGenerated,
    nameEnGenerated: h.nameEnGenerated,
    isLoop: h.isLoop,
    trailM: Math.round(h.trailM),
    climbM: Math.round(h.climbM),
  };
  f.key = favouriteKey(f);
  if (h.nameEn !== undefined) f.nameEn = h.nameEn.slice(0, MAX_NAME_LENGTH);
  return f;
}

function parseFavourite(x: unknown): Favourite | undefined {
  if (!isObject(x)) return undefined;
  const { relationId, startAlongM, endAlongM, name, trailM, climbM } = x;
  const { pieceLat, pieceLon, pieceLengthM } = x;
  if (
    !isNum(relationId) ||
    !isNum(startAlongM) ||
    !isNum(endAlongM) ||
    !isNum(trailM) ||
    !isNum(climbM) ||
    !isNum(pieceLat) ||
    !isNum(pieceLon) ||
    !isNum(pieceLengthM)
  )
    return undefined;
  if (typeof name !== 'string' || name === '') return undefined;
  const f: Favourite = {
    key: '',
    relationId,
    pieceLat,
    pieceLon,
    pieceLengthM,
    loopM: isNum(x.loopM) ? x.loopM : 0,
    startAlongM,
    endAlongM,
    name: name.slice(0, MAX_NAME_LENGTH),
    nameGenerated: x.nameGenerated === true,
    nameEnGenerated: x.nameEnGenerated === true,
    isLoop: x.isLoop === true,
    trailM,
    climbM,
  };
  f.key = favouriteKey(f);
  if (typeof x.nameEn === 'string') f.nameEn = x.nameEn.slice(0, MAX_NAME_LENGTH);
  return f;
}

/**
 * The stored favourites, newest first; anything unreadable is dropped. The stored form is
 * `{ v: 1, list }`; a bare array (or another version) is not ours and counts as empty.
 */
export function loadFavourites(store: Store | undefined = browserStore()): Favourite[] {
  const x = read(store, FAVOURITES_KEY);
  if (!isObject(x) || x.v !== FAVOURITES_VERSION || !Array.isArray(x.list)) return [];
  const seen = new Set<string>();
  const out: Favourite[] = [];
  for (const item of x.list as unknown[]) {
    const f = parseFavourite(item);
    if (!f || seen.has(f.key)) continue;
    seen.add(f.key);
    out.push(f);
  }
  return out.slice(0, MAX_FAVOURITES);
}

export function saveFavourites(
  list: readonly Favourite[],
  store: Store | undefined = browserStore(),
): void {
  write(store, FAVOURITES_KEY, list.length === 0 ? undefined : { v: FAVOURITES_VERSION, list });
}

/** How far a section's ends may have moved between builds and still be the same hike, meters. */
export const SAME_HIKE_TOLERANCE_M = 150;

/** Distance between two positions on a trail; on a loop (loopM > 0) round the lap. */
function gap(a: number, b: number, loopM: number): number {
  const d = Math.abs(a - b);
  if (loopM <= 0) return d;
  const r = d % loopM;
  return Math.min(r, loopM - r);
}

/** The stretch is the favourite's hike: the same piece, with both ends where they were. */
export function sameHike(f: Favourite, h: Stretch): boolean {
  return (
    samePiece(f, h) &&
    gap(f.startAlongM, h.startAlongM, f.loopM) <= SAME_HIKE_TOLERANCE_M &&
    gap(f.endAlongM, h.endAlongM, f.loopM) <= SAME_HIKE_TOLERANCE_M
  );
}

export const isFavourite = (list: readonly Favourite[], h: SearchHit): boolean => {
  const st = hitStretch(h);
  return list.some((f) => sameHike(f, st));
};

/** Star or un-star a hike; a new star goes first. */
export function toggleFavourite(list: readonly Favourite[], h: SearchHit): Favourite[] {
  if (isFavourite(list, h)) {
    const st = hitStretch(h);
    return list.filter((f) => !sameHike(f, st));
  }
  return [favouriteOf(h), ...list].slice(0, MAX_FAVOURITES);
}
