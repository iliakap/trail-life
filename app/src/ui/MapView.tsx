// The detail view's map (MapLibre GL). Loaded lazily (Detail.tsx), so the main bundle doesn't
// carry it. OpenTopoMap raster tiles: terrain and marked trails, no prefetching, normal
// browser caching (tile usage policy: https://operations.osmfoundation.org/policies/tiles/ and
// https://opentopomap.org).
import * as maplibregl from 'maplibre-gl';
import type { GeoJSONSource, StyleSpecification } from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
import { useEffect, useRef, useState } from 'react';
import { t } from '../i18n.ts';
import type { RideShape, SearchHit, SectionGeometry } from '../protocol.ts';
import { COLOURS, trailColours } from './colours.ts';
import { mapPaths, mapRides, type LatLon, type MapPaths } from './detail.ts';

// The library finds its worker next to its own file, which a bundle doesn't keep: name it.
maplibregl.setWorkerUrl(workerUrl);

export const TILE_ATTRIBUTION =
  '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap contributors</a>, SRTM | Map style: © <a href="https://opentopomap.org" target="_blank" rel="noopener noreferrer">OpenTopoMap</a> (<a href="https://creativecommons.org/licenses/by-sa/3.0/" target="_blank" rel="noopener noreferrer">CC-BY-SA</a>)';

const STYLE: StyleSpecification = {
  version: 8,
  sources: {
    topo: {
      type: 'raster',
      tiles: [
        'https://a.tile.opentopomap.org/{z}/{x}/{y}.png',
        'https://b.tile.opentopomap.org/{z}/{x}/{y}.png',
        'https://c.tile.opentopomap.org/{z}/{x}/{y}.png',
      ],
      tileSize: 256,
      maxzoom: 17,
      attribution: TILE_ATTRIBUTION,
    },
  },
  layers: [
    {
      id: 'topo',
      type: 'raster',
      source: 'topo',
      // A quieter base, so the hike and its legs read over the topo map's roads.
      paint: {
        'raster-saturation': -0.7,
        'raster-contrast': -0.15,
        'raster-brightness-min': 0.12,
      },
    },
  ],
};

export { COLOURS, trailColours };

const lonLat = (c: LatLon): [number, number] => [c[1], c[0]];
const feature = (coords: LatLon[], properties = {}) => ({
  type: 'Feature' as const,
  properties,
  geometry: { type: 'LineString' as const, coordinates: coords.map(lonLat) },
});
const collection = (features: ReturnType<typeof feature>[]) => ({
  type: 'FeatureCollection' as const,
  features: features.filter((f) => f.geometry.coordinates.length >= 2),
});

function marker(label: string, className: string, offset: [number, number]) {
  const el = document.createElement('div');
  el.className = `map-marker ${className}`;
  el.textContent = label;
  return { el, offset };
}

/**
 * The rides' lines: along the route shape when `shapes` has one for the ride (same order as
 * paths.rides), else straight from stop to stop.
 */
function rideLines(rides: MapPaths['rides'], shapes: readonly (RideShape | null)[] | undefined) {
  return rides.map((straight, i) => {
    const s = shapes?.[i];
    if (!s || s.line.length < 4) return straight;
    const line: LatLon[] = [];
    for (let k = 0; k + 1 < s.line.length; k += 2)
      line.push([s.line[k] ?? NaN, s.line[k + 1] ?? NaN]);
    return line;
  });
}

/** "shaped:N partly:N straight:N" over the rides (a data attribute, for checks). */
function rideCounts(n: number, shapes: readonly (RideShape | null)[] | undefined): string {
  let shaped = 0;
  let partly = 0;
  for (let i = 0; i < n; i++) {
    const s = shapes?.[i];
    if (s && s.shaped > 0 && s.straight === 0) shaped++;
    else if (s && s.shaped > 0) partly++;
  }
  return `shaped:${String(shaped)} partly:${String(partly)} straight:${String(n - shaped - partly)}`;
}

export type MapViewProps = {
  hit: SearchHit;
  geometry: SectionGeometry;
  origin: LatLon;
  /** The rides along their route shapes (DataClient.rideShapes), once they have arrived. */
  rideShapes?: readonly (RideShape | null)[] | undefined;
};

export default function MapView({ hit, geometry, origin, rideShapes }: MapViewProps) {
  const box = useRef<HTMLDivElement>(null);
  const [failed, setFailed] = useState(false);
  // The map and its paths, for swapping the ride lines in when the shapes arrive.
  const live = useRef<{ map: maplibregl.Map; paths: MapPaths; loaded: boolean } | null>(null);
  const shapesNow = useRef(rideShapes);
  shapesNow.current = rideShapes;

  useEffect(() => {
    const container = box.current;
    if (!container) return;
    const line: LatLon[] = [];
    for (let i = 0; i < geometry.line.length; i += 2)
      line.push([geometry.line[i] ?? NaN, geometry.line[i + 1] ?? NaN]);
    const first = line[0];
    const last = line[line.length - 1];
    if (!first || !last) return;
    const stops = new Map<number, LatLon>(geometry.stops.map((s) => [s.stop, [s.lat, s.lon]]));
    const paths = mapPaths(hit, origin, stops, first, last);
    const { line: colour, outline } = trailColours(hit.colour);

    // The map fits the hike: the line, its two walks and their stops (not the whole journey).
    const bounds = new maplibregl.LngLatBounds();
    for (const c of [...line, ...paths.walkIn, ...paths.walkOut]) bounds.extend(lonLat(c));

    let map: maplibregl.Map;
    try {
      map = new maplibregl.Map({
        container,
        style: STYLE,
        bounds,
        fitBoundsOptions: { padding: 36, maxZoom: 16, animate: false },
        maxZoom: 17,
        attributionControl: { compact: false },
        cooperativeGestures: true,
        dragRotate: false,
        pitchWithRotate: false,
      });
    } catch {
      setFailed(true);
      return;
    }
    map.touchZoomRotate.disableRotation();
    if (import.meta.env.DEV) Object.assign(window, { __trailTransitMap: map });
    const state = { map, paths, loaded: false };
    live.current = state;

    const markers: maplibregl.Marker[] = [];
    map.on('load', () => {
      state.loaded = true;
      map.addSource('transit', {
        type: 'geojson',
        data: collection(rideLines(paths.rides, shapesNow.current).map((l) => feature(l))),
      });
      // Walks stay straight: from home, transfers, and between the stops and the trail.
      map.addSource('walks', {
        type: 'geojson',
        data: collection([...paths.walks, paths.walkIn, paths.walkOut].map((l) => feature(l))),
      });
      map.addSource('section', { type: 'geojson', data: collection([feature(line)]) });
      map.addSource('stops', {
        type: 'geojson',
        data: {
          type: 'FeatureCollection',
          features: [...stops.values()].map((c) => ({
            type: 'Feature',
            properties: {},
            geometry: { type: 'Point', coordinates: lonLat(c) },
          })),
        },
      });
      const round = { 'line-cap': 'round', 'line-join': 'round' } as const;
      map.addLayer({
        id: 'transit',
        type: 'line',
        source: 'transit',
        layout: round,
        paint: { 'line-color': '#455a64', 'line-width': 3, 'line-opacity': 0.75 },
      });
      map.addLayer({
        id: 'walks',
        type: 'line',
        source: 'walks',
        paint: { 'line-color': '#111111', 'line-width': 3, 'line-dasharray': [1.5, 1.5] },
      });
      // The hike: a thin dark edge, a light casing (dark for a white or yellow blaze), the colour.
      map.addLayer({
        id: 'section-edge',
        type: 'line',
        source: 'section',
        layout: round,
        paint: { 'line-color': '#111827', 'line-width': 12, 'line-opacity': 0.55 },
      });
      map.addLayer({
        id: 'section-outline',
        type: 'line',
        source: 'section',
        layout: round,
        paint: { 'line-color': outline === '#ffffff' ? '#ffffff' : '#374151', 'line-width': 10 },
      });
      map.addLayer({
        id: 'section',
        type: 'line',
        source: 'section',
        layout: round,
        paint: { 'line-color': colour, 'line-width': 5 },
      });
      map.addLayer({
        id: 'stops',
        type: 'circle',
        source: 'stops',
        paint: {
          'circle-radius': 4.5,
          'circle-color': '#ffffff',
          'circle-stroke-color': '#1a237e',
          'circle-stroke-width': 2,
        },
      });
      // Start and end markers on the trail; a loop's two meet, so the end sits beside the start.
      const near = Math.hypot(first[0] - last[0], first[1] - last[1]) < 0.0003;
      for (const [label, cls, c, offset] of [
        ['A', 'start', first, [0, 0]],
        ['B', 'end', last, near ? [20, 0] : [0, 0]],
      ] as const) {
        const m = marker(label, cls, [offset[0], offset[1]]);
        markers.push(
          new maplibregl.Marker({ element: m.el, offset: m.offset })
            .setLngLat(lonLat(c))
            .addTo(map),
        );
      }
    });
    return () => {
      live.current = null;
      for (const m of markers) m.remove();
      map.remove();
    };
  }, [hit, geometry, origin]);

  // The shapes usually arrive after the map: swap the straight ride lines for them.
  useEffect(() => {
    const state = live.current;
    if (!state?.loaded) return;
    const source = state.map.getSource<GeoJSONSource>('transit');
    void source?.setData(
      collection(rideLines(state.paths.rides, rideShapes).map((l) => feature(l))),
    );
  }, [rideShapes]);

  if (failed) return <p className="hint">{t('map.unsupported')}</p>;
  return (
    <>
      <div
        ref={box}
        className="map"
        role="img"
        aria-label={t('map.label')}
        data-testid="map"
        data-shapes={rideShapes ? 'ready' : 'pending'}
        data-rides={rideCounts(mapRides(hit).length, rideShapes)}
      />
      <ul className="map-legend" aria-hidden="true">
        <li>
          <span className="map-marker start">A</span> {t('map.start')}
        </li>
        <li>
          <span className="map-marker end">B</span> {t('map.end')}
        </li>
        <li>
          <span className="swatch stop" /> {t('map.stop')}
        </li>
        <li>
          <span className="swatch walk" /> {t('map.walk')}
        </li>
        <li>
          <span className="swatch transit" /> {t('map.transit')}
        </li>
      </ul>
    </>
  );
}
