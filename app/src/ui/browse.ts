// The browse map's plain logic (no MapLibre here, so the main bundle stays light): the region
// presets, which map area becomes a search filter, the debounce after a move, the hover link
// between the list and the pins, and the map's place in the browser history.
import type { MessageKey } from '../i18n.ts';

/** A box in degrees (SearchParams.area). */
export type Bounds = { south: number; west: number; north: number; east: number };

/** Where the map looks: center [lon, lat] and zoom (MapLibre's order). */
export type MapView = { center: [lon: number, lat: number]; zoom: number };

/** The whole country, with a little margin: the initial view, and "Show all". */
export const ISRAEL: Bounds = { south: 29.45, west: 34.2, north: 33.35, east: 35.95 };

export type RegionId = 'north' | 'carmel' | 'center' | 'jerusalem' | 'judean' | 'negev' | 'arava';

export type Region = { id: RegionId; label: MessageKey; bounds: Bounds };

/** The region chips, north to south. The boxes overlap a little at their edges on purpose. */
export const REGIONS: readonly Region[] = [
  // Galilee and Golan: from the Jezreel valley up to the Hermon.
  {
    id: 'north',
    label: 'region.north',
    bounds: { south: 32.55, west: 35.05, north: 33.35, east: 35.9 },
  },
  // Mount Carmel, Haifa and the coastal plain down to Hadera.
  {
    id: 'carmel',
    label: 'region.carmel',
    bounds: { south: 32.4, west: 34.85, north: 32.95, east: 35.25 },
  },
  // The Sharon, Gush Dan and the Shephelah.
  {
    id: 'center',
    label: 'region.center',
    bounds: { south: 31.55, west: 34.6, north: 32.45, east: 35.1 },
  },
  {
    id: 'jerusalem',
    label: 'region.jerusalem',
    bounds: { south: 31.65, west: 34.95, north: 31.92, east: 35.27 },
  },
  {
    id: 'judean',
    label: 'region.judean',
    bounds: { south: 31.0, west: 35.15, north: 31.85, east: 35.6 },
  },
  {
    id: 'negev',
    label: 'region.negev',
    bounds: { south: 30.3, west: 34.25, north: 31.45, east: 35.2 },
  },
  {
    id: 'arava',
    label: 'region.arava',
    bounds: { south: 29.45, west: 34.85, north: 30.6, east: 35.45 },
  },
];

export function regionById(id: string | undefined): Region | undefined {
  return REGIONS.find((r) => r.id === id);
}

/** How far short of the country's box the view may fall and still count as all of it, degrees. */
const COVER_SLACK = 0.02;

/** The view shows all of Israel (then the search gets no area). */
export function coversIsrael(b: Bounds): boolean {
  return (
    b.south <= ISRAEL.south + COVER_SLACK &&
    b.west <= ISRAEL.west + COVER_SLACK &&
    b.north >= ISRAEL.north - COVER_SLACK &&
    b.east >= ISRAEL.east - COVER_SLACK
  );
}

/** Three decimals (about 100 m): small enough to be exact on the map, stable to compare. */
const round = (x: number) => Math.round(x * 1000) / 1000;

/** The search filter for a visible box: undefined when it shows the whole country. */
export function areaFor(visible: Bounds): Bounds | undefined {
  if (coversIsrael(visible)) return undefined;
  return {
    south: round(visible.south),
    west: round(visible.west),
    north: round(visible.north),
    east: round(visible.east),
  };
}

export function sameArea(a: Bounds | undefined, b: Bounds | undefined): boolean {
  if (a === undefined || b === undefined) return a === b;
  return a.south === b.south && a.west === b.west && a.north === b.north && a.east === b.east;
}

export function sameView(a: MapView | undefined, b: MapView | undefined): boolean {
  if (a === undefined || b === undefined) return a === b;
  return (
    Math.abs(a.center[0] - b.center[0]) < 1e-6 &&
    Math.abs(a.center[1] - b.center[1]) < 1e-6 &&
    Math.abs(a.zoom - b.zoom) < 1e-6
  );
}

/** Wait after the map stops before searching the new area, ms. */
export const AREA_DEBOUNCE_MS = 400;

/**
 * Calls `fn` with the last value once `ms` have passed without another call; `cancel` drops a
 * pending call (a new move started, or the map went away); `pending` tells whether one waits.
 */
export function debounce<T>(
  fn: (value: T) => void,
  ms: number,
): { call: (value: T) => void; cancel: () => void; pending: () => boolean } {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const cancel = () => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
  };
  return {
    call: (value) => {
      cancel();
      timer = setTimeout(() => {
        timer = undefined;
        fn(value);
      }, ms);
    },
    cancel,
    pending: () => timer !== undefined,
  };
}

/**
 * A map command to carry out: only one asked for after the map was made (`seen`: the last number
 * it has carried out, or the one current when it was made). The app keeps its last command, so a
 * map made again (shown again, or the layout switched) must not replay it: it opens where the
 * app says the view is now.
 */
export function newCommand<C extends { seq: number }>(
  command: C | undefined,
  seen: number,
): C | undefined {
  return command !== undefined && command.seq > seen ? command : undefined;
}

/**
 * The section under the pointer in the list (or focused), for the map to highlight its pin. A
 * tiny store outside React, so hovering doesn't re-render the whole list.
 */
export type HoverChannel = {
  get: () => number | undefined;
  set: (section: number | undefined) => void;
  subscribe: (fn: (section: number | undefined) => void) => () => void;
};

export function createHoverChannel(): HoverChannel {
  let value: number | undefined;
  const listeners = new Set<(section: number | undefined) => void>();
  return {
    get: () => value,
    set: (section) => {
      if (section === value) return;
      value = section;
      for (const l of listeners) l(section);
    },
    subscribe: (fn) => {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
  };
}

/**
 * What the history entry of the list remembers (history.state.browse), so Back restores the map
 * and its area. Only for this visit: App drops it on a reload.
 */
export type BrowseHistory = { view: MapView; area?: Bounds; region?: RegionId };

const isObject = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null;
const isNum = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);

function readBounds(x: unknown): Bounds | undefined {
  if (!isObject(x)) return undefined;
  const { south, west, north, east } = x;
  return isNum(south) && isNum(west) && isNum(north) && isNum(east)
    ? { south, west, north, east }
    : undefined;
}

/** The browse part of a history state, or undefined when it has none (or a broken one). */
export function readBrowseHistory(state: unknown): BrowseHistory | undefined {
  if (!isObject(state) || !isObject(state.browse)) return undefined;
  const { view, area, region } = state.browse;
  if (!isObject(view) || !Array.isArray(view.center) || !isNum(view.zoom)) return undefined;
  const [lon, lat] = view.center as unknown[];
  if (!isNum(lon) || !isNum(lat)) return undefined;
  const out: BrowseHistory = { view: { center: [lon, lat], zoom: view.zoom } };
  const a = readBounds(area);
  if (a) out.area = a;
  const r = regionById(typeof region === 'string' ? region : undefined);
  if (r) out.region = r.id;
  return out;
}

/** `state` with its browse part replaced (other keys kept), for history.replaceState. */
export function withBrowseHistory(
  state: unknown,
  browse: BrowseHistory | undefined,
): Record<string, unknown> | null {
  const rest: Record<string, unknown> = isObject(state) ? { ...state } : {};
  delete rest.browse;
  if (browse) rest.browse = browse;
  return Object.keys(rest).length > 0 ? rest : null;
}
