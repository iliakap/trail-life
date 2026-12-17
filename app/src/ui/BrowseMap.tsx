// The browse map (results screen): a pin at each result's start trailhead and a marker for the
// starting point. Loaded lazily (Browse.tsx), like the detail map. Moving it by hand (or a region
// chip) reports the visible area, which becomes the search's area filter (browse.ts).
import type { FilterSpecification, GeoJSONSource, MapMouseEvent } from 'maplibre-gl';
import { useEffect, useRef, useState } from 'react';
import { t, useLang } from '../i18n.ts';
import type { SearchHit } from '../protocol.ts';
import {
  AREA_DEBOUNCE_MS,
  debounce,
  ISRAEL,
  newCommand,
  type Bounds,
  type HoverChannel,
  type MapView,
} from './browse.ts';
import { trailColours } from './colours.ts';
import { createTopoMap, maplibregl } from './mapBase.ts';

/** A move the app asks for: fit a box (a region chip, "Show all") or go back to a view. */
export type MapCommand =
  { seq: number; kind: 'fit'; bounds: Bounds } | { seq: number; kind: 'jump'; view: MapView };

/** What the app may ask of a live map. */
export type BrowseMapHandle = {
  /**
   * Drop the search a move by hand is waiting to start (before the detail view opens, or a
   * region chip moves the map) and return the visible box it would have searched.
   */
  takePending: () => Bounds | undefined;
};

export type BrowseMapProps = {
  hits: readonly SearchHit[];
  /** The search's starting point, [lat, lon]. */
  origin: [number, number] | undefined;
  /** The pin tapped (its preview card is open). */
  pinned: number | undefined;
  /** The card under the pointer in the list. */
  hover: HoverChannel;
  /** The pin under the pointer on the map (set here, for the list to mark its card). */
  pinHover: HoverChannel;
  /** Where to open; undefined: fit `initialBox`. */
  initialView: MapView | undefined;
  /** The box to open on when there is no view yet; undefined: the whole country. */
  initialBox: Bounds | undefined;
  command: MapCommand | undefined;
  /** Two fingers (or Ctrl and the wheel) to move the map, so the page still scrolls. */
  cooperative: boolean;
  /** Every settled view (for the history entry). */
  onView: (view: MapView) => void;
  /** The visible box after a move by hand (debounced) or a region fit. */
  onArea: (visible: Bounds, byRegion: boolean) => void;
  /** A pin was tapped (or the map elsewhere: undefined). */
  onPin: (section: number | undefined) => void;
  /** The map exists (its handle) or went away (undefined). */
  onReady: (handle: BrowseMapHandle | undefined) => void;
};

/** Pins within this many pixels of a tap count as tapped (the dots are small for a finger). */
const TAP_SLOP = 14;
/** Where the map may go: Israel with room around it (a narrow strip needs width to fit it). */
const MAX_BOUNDS: [[number, number], [number, number]] = [
  [27.5, 26.5],
  [42.5, 36.5],
];
const FIT_PADDING = 24;

const box = (b: Bounds): [[number, number], [number, number]] => [
  [b.west, b.south],
  [b.east, b.north],
];

/** The (enter, end) source of a move this component made itself, for the moveend handler. */
type MoveSource = 'region' | 'restore';

function pinsData(hits: readonly SearchHit[]) {
  return {
    type: 'FeatureCollection' as const,
    features: hits.map((h) => {
      const { line, outline } = trailColours(h.colour);
      return {
        type: 'Feature' as const,
        id: h.section,
        properties: { section: h.section, colour: line, outline },
        geometry: { type: 'Point' as const, coordinates: [h.startLon, h.startLat] },
      };
    }),
  };
}

const idFilter = (section: number | undefined): FilterSpecification => [
  '==',
  ['id'],
  section ?? -1,
];

export default function BrowseMap(props: BrowseMapProps) {
  const { hits, origin, pinned, command, cooperative } = props;
  const el = useRef<HTMLDivElement>(null);
  const [failed, setFailed] = useState(false);
  const live = useRef<{ map: maplibregl.Map; loaded: boolean; cancelPending: () => void } | null>(
    null,
  );
  // The latest props, for the handlers set up once.
  const now = useRef(props);
  now.current = props;
  // The last command carried out. One the app made before this map existed is not replayed: the
  // map opens on the view the app has now (initialView), which already includes it.
  const seen = useRef(command?.seq ?? 0);
  const lang = useLang();

  useEffect(() => {
    const container = el.current;
    if (!container) return;
    const start = now.current.initialView;
    const map = createTopoMap({
      container,
      ...(start
        ? { center: start.center, zoom: start.zoom }
        : {
            bounds: box(now.current.initialBox ?? ISRAEL),
            fitBoundsOptions: { padding: FIT_PADDING, animate: false },
          }),
      maxBounds: MAX_BOUNDS,
      cooperativeGestures: cooperative,
    });
    if (!map) {
      setFailed(true);
      return;
    }
    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right');
    if (import.meta.env.DEV) Object.assign(window, { __trailTransitBrowseMap: map });

    const visible = (): Bounds => {
      const b = map.getBounds();
      return { south: b.getSouth(), west: b.getWest(), north: b.getNorth(), east: b.getEast() };
    };
    // Hidden (the detail view is open, or the map's pane): its size is 0.
    const hidden = () => container.offsetWidth === 0 || container.offsetHeight === 0;
    const area = debounce(() => {
      if (!hidden()) now.current.onArea(visible(), false);
    }, AREA_DEBOUNCE_MS);
    const state = { map, loaded: false, cancelPending: area.cancel };
    live.current = state;
    now.current.onReady({
      takePending: () => {
        if (!area.pending()) return undefined;
        area.cancel();
        return visible();
      },
    });

    // Any new move (by hand again, a region chip, going back in history, a resize) replaces
    // the one a search was waiting on.
    map.on('movestart', () => {
      area.cancel();
    });
    map.on('moveend', (e) => {
      const source = (e as { source?: MoveSource }).source;
      if (hidden()) {
        area.cancel();
        return;
      }
      const c = map.getCenter();
      now.current.onView({ center: [c.lng, c.lat], zoom: map.getZoom() });
      // Moved by hand: search there once the map rests. A region chip: search there now. Other
      // moves (opening, resizing, going back in history) don't change the search.
      if (e.originalEvent) area.call(undefined);
      else if (source === 'region') now.current.onArea(visible(), true);
    });

    map.on('load', () => {
      state.loaded = true;
      map.addSource('pins', { type: 'geojson', data: pinsData(now.current.hits) });
      // Idle pins: the start marker's look (white, ringed in ink), small.
      map.addLayer({
        id: 'pins',
        type: 'circle',
        source: 'pins',
        paint: {
          'circle-radius': 5.5,
          'circle-color': '#ffffff',
          'circle-stroke-color': '#111827',
          'circle-stroke-width': 2,
        },
      });
      // The card under the pointer: bigger, in the trail's blaze colour with its casing.
      map.addLayer({
        id: 'pin-hover',
        type: 'circle',
        source: 'pins',
        filter: idFilter(now.current.hover.get() ?? now.current.pinHover.get()),
        paint: {
          'circle-radius': 8,
          'circle-color': ['get', 'colour'],
          'circle-stroke-color': ['get', 'outline'],
          'circle-stroke-width': 2.5,
        },
      });
      // The tapped pin: the blaze colour inside the selection ring (green).
      map.addLayer({
        id: 'pin-selected',
        type: 'circle',
        source: 'pins',
        filter: idFilter(now.current.pinned),
        paint: {
          'circle-radius': 9,
          'circle-color': ['get', 'colour'],
          'circle-stroke-color': '#2f7d4f',
          'circle-stroke-width': 3,
        },
      });
    });

    const near = (e: MapMouseEvent) =>
      live.current?.loaded
        ? map.queryRenderedFeatures(
            [
              [e.point.x - TAP_SLOP, e.point.y - TAP_SLOP],
              [e.point.x + TAP_SLOP, e.point.y + TAP_SLOP],
            ],
            { layers: ['pins'] },
          )
        : [];
    /** The nearest pin to a tap or the pointer, if any is close enough. */
    const nearest = (e: MapMouseEvent): number | undefined => {
      let best: number | undefined;
      let bestD = Infinity;
      for (const f of near(e)) {
        const h = now.current.hits.find((x) => x.section === f.id);
        if (!h) continue;
        const p = map.project([h.startLon, h.startLat]);
        const d = Math.hypot(p.x - e.point.x, p.y - e.point.y);
        if (d < bestD) {
          bestD = d;
          best = h.section;
        }
      }
      return best;
    };
    map.on('click', (e) => {
      now.current.onPin(nearest(e));
    });
    // The pin under the pointer: marked here and its card in the list (pinHover).
    map.on('mousemove', (e) => {
      const section = nearest(e);
      map.getCanvas().style.cursor = section === undefined ? '' : 'pointer';
      now.current.pinHover.set(section);
    });
    map.on('mouseout', () => {
      now.current.pinHover.set(undefined);
    });

    // A card under the pointer wins over a pin under it (they are usually the same one).
    const showHover = () => {
      if (state.loaded)
        map.setFilter('pin-hover', idFilter(now.current.hover.get() ?? now.current.pinHover.get()));
    };
    const offHover = now.current.hover.subscribe(showHover);
    const offPinHover = now.current.pinHover.subscribe(showHover);

    return () => {
      offHover();
      offPinHover();
      area.cancel();
      now.current.pinHover.set(undefined);
      live.current = null;
      now.current.onReady(undefined);
      map.remove();
    };
    // The map is made once; a change of gesture mode remounts it (Browse.tsx keys it).
  }, []);

  useEffect(() => {
    const state = live.current;
    if (!state) return;
    const apply = () => {
      void state.map.getSource<GeoJSONSource>('pins')?.setData(pinsData(hits));
    };
    if (state.loaded) apply();
    else state.map.once('load', apply);
  }, [hits]);

  useEffect(() => {
    const state = live.current;
    if (!state?.loaded) return;
    state.map.setFilter('pin-selected', idFilter(pinned));
  }, [pinned]);

  useEffect(() => {
    const state = live.current;
    if (!state || !origin) return;
    const dot = document.createElement('div');
    dot.className = 'map-origin';
    dot.title = t('browse.origin');
    const m = new maplibregl.Marker({ element: dot }).setLngLat([origin[1], origin[0]]);
    m.addTo(state.map);
    return () => {
      m.remove();
    };
    // `lang`: its tooltip in the language shown.
  }, [origin, lang]);

  useEffect(() => {
    const state = live.current;
    const next = newCommand(command, seen.current);
    if (!state || !next) return;
    seen.current = next.seq;
    // The command's move decides the area now, not a hand move before it.
    state.cancelPending();
    if (next.kind === 'fit')
      state.map.fitBounds(box(next.bounds), { padding: FIT_PADDING }, {
        source: 'region',
      } satisfies { source: MoveSource });
    else
      state.map.jumpTo({ center: next.view.center, zoom: next.view.zoom }, {
        source: 'restore',
      } satisfies { source: MoveSource });
  }, [command]);

  if (failed) return <p className="hint browse-nomap">{t('map.unsupported')}</p>;
  return <div ref={el} className="map browse-map" role="region" aria-label={t('browse.label')} />;
}
