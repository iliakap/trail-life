// What the app remembers about the person, in localStorage only (never sent anywhere): the
// pace (speed factor, DESIGN Q10), a saved "home" starting point and starred hikes. Every
// loader tolerates a missing, corrupt or foreign value and falls back to the default.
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
// Favourites

export const FAVOURITES_KEY = 'trail-transit.favourites';
export const MAX_FAVOURITES = 200;

/**
 * A starred hike. Identity: the OSM relation plus where the section starts and ends along the
 * trail (startM, endM: meters from the piece's first point, SearchHit.startAlongM/endAlongM).
 * Not the section index, which changes with every data build. The rest is what the list shows
 * without any data loaded.
 */
export type Favourite = {
  key: string;
  relationId: number;
  startM: number;
  endM: number;
  /** One lap of a loop, 0 when the trail is not a loop (positions wrap there). */
  loopM: number;
  name: string;
  nameEn?: string;
  nameGenerated: boolean;
  nameEnGenerated: boolean;
  isLoop: boolean;
  trailM: number;
  climbM: number;
};

type HitIdentity = Pick<SearchHit, 'relationId' | 'startAlongM' | 'endAlongM'>;

/** The stable key: "relation:start-end", whole meters. */
export function favouriteKey(h: HitIdentity): string {
  return `${String(h.relationId)}:${String(Math.round(h.startAlongM))}-${String(Math.round(h.endAlongM))}`;
}

export function favouriteOf(h: SearchHit): Favourite {
  const f: Favourite = {
    key: favouriteKey(h),
    relationId: h.relationId,
    startM: Math.round(h.startAlongM),
    endM: Math.round(h.endAlongM),
    loopM: h.isLoop ? Math.round(h.pieceLengthM) : 0,
    name: h.name,
    nameGenerated: h.nameGenerated,
    nameEnGenerated: h.nameEnGenerated,
    isLoop: h.isLoop,
    trailM: Math.round(h.trailM),
    climbM: Math.round(h.climbM),
  };
  if (h.nameEn !== undefined) f.nameEn = h.nameEn;
  return f;
}

function parseFavourite(x: unknown): Favourite | undefined {
  if (!isObject(x)) return undefined;
  const { relationId, startM, endM, name, trailM, climbM } = x;
  if (!isNum(relationId) || !isNum(startM) || !isNum(endM) || !isNum(trailM) || !isNum(climbM))
    return undefined;
  if (typeof name !== 'string' || name === '') return undefined;
  const f: Favourite = {
    key: favouriteKey({ relationId, startAlongM: startM, endAlongM: endM }),
    relationId,
    startM,
    endM,
    loopM: isNum(x.loopM) ? x.loopM : 0,
    name,
    nameGenerated: x.nameGenerated === true,
    nameEnGenerated: x.nameEnGenerated === true,
    isLoop: x.isLoop === true,
    trailM,
    climbM,
  };
  if (typeof x.nameEn === 'string') f.nameEn = x.nameEn;
  return f;
}

/** The stored favourites, newest first; anything unreadable is dropped. */
export function loadFavourites(store: Store | undefined = browserStore()): Favourite[] {
  const x = read(store, FAVOURITES_KEY);
  if (!Array.isArray(x)) return [];
  const seen = new Set<string>();
  const out: Favourite[] = [];
  for (const item of x as unknown[]) {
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
  write(store, FAVOURITES_KEY, list.length === 0 ? undefined : list);
}

/** How far a section's ends may have moved between builds and still be the same hike, meters. */
export const SAME_HIKE_TOLERANCE_M = 150;

/** Distance between two positions on a trail; on a loop (loopM > 0) the short way round. */
function gap(a: number, b: number, loopM: number): number {
  const d = Math.abs(a - b);
  return loopM > 0 ? Math.min(d % loopM, loopM - (d % loopM)) : d;
}

/** The hit is the favourite's hike: the same relation, with both ends where they were. */
export function sameHike(f: Favourite, h: HitIdentity): boolean {
  return (
    f.relationId === h.relationId &&
    gap(f.startM, h.startAlongM, f.loopM) <= SAME_HIKE_TOLERANCE_M &&
    gap(f.endM, h.endAlongM, f.loopM) <= SAME_HIKE_TOLERANCE_M
  );
}

export const isFavourite = (list: readonly Favourite[], h: HitIdentity): boolean =>
  list.some((f) => sameHike(f, h));

/** Star or un-star a hike; a new star goes first. */
export function toggleFavourite(list: readonly Favourite[], h: SearchHit): Favourite[] {
  if (isFavourite(list, h)) return list.filter((f) => !sameHike(f, h));
  return [favouriteOf(h), ...list].slice(0, MAX_FAVOURITES);
}

/** The least overlap, of the shorter stretch, for a section to count as the favourite's. */
export const MIN_OVERLAP = 0.5;

/**
 * Of a result's sections (a trail's best one and its other options), the one that covers the
 * favourite's stretch best: the most overlap, at least MIN_OVERLAP of the shorter of the two
 * (the same direction first; the first wins a tie). Undefined when none does, i.e. the hike isn't feasible.
 */
export function matchFavourite(f: Favourite, family: readonly SearchHit[]): SearchHit | undefined {
  const lo = Math.min(f.startM, f.endM);
  const hi = Math.max(f.startM, f.endM);
  // A loop's sections can sit a lap apart on its repeated stretch: the same ground.
  const shifts = f.loopM > 0 ? [-f.loopM, 0, f.loopM] : [0];
  let best: SearchHit | undefined;
  const heading = Math.sign(f.endM - f.startM);
  let bestRank = -1;
  for (const h of family) {
    if (h.relationId !== f.relationId) continue;
    const hLo = Math.min(h.startAlongM, h.endAlongM);
    const hHi = Math.max(h.startAlongM, h.endAlongM);
    const shorter = Math.min(hi - lo, hHi - hLo);
    if (shorter <= 0) continue;
    for (const d of shifts) {
      const share = (Math.min(hi, hHi + d) - Math.max(lo, hLo + d)) / shorter;
      // The same direction first: the climb differs the other way.
      const rank = share + (Math.sign(h.endAlongM - h.startAlongM) === heading ? 1 : 0);
      if (share >= MIN_OVERLAP && rank > bestRank) {
        best = h;
        bestRank = rank;
      }
    }
  }
  return best;
}
