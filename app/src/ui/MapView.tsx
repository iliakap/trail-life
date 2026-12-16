// The detail view's map (MapLibre GL). Loaded lazily (Detail.tsx), so the main bundle doesn't
// carry it. OpenTopoMap raster tiles: terrain and marked trails, no prefetching, normal
// browser caching (tile usage policy: https://operations.osmfoundation.org/policies/tiles/ and
// https://opentopomap.org).
import * as maplibregl from 'maplibre-gl';
import type { StyleSpecification } from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';
import { useEffect, useRef, useState } from 'react';
import { t } from '../i18n.ts';
import type { SearchHit, SectionGeometry } from '../protocol.ts';
import { mapPaths, type LatLon } from './detail.ts';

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
  layers: [{ id: 'topo', type: 'raster', source: 'topo' }],
};

const COLOURS: Record<string, string> = {
  red: '#d32f2f',
  blue: '#1565c0',
  green: '#2e7d32',
  black: '#212121',
  orange: '#ef6c00',
  yellow: '#f9a825',
  white: '#ffffff',
  purple: '#7b1fa2',
  brown: '#6d4c41',
};

/** The line colour for a trail's marking colour, and an outline that stands out against it. */
export function trailColours(colour: string): { line: string; outline: string } {
  const line = COLOURS[colour] ?? '#e65100';
  const light = colour === 'white' || colour === 'yellow';
  return { line, outline: light ? '#333333' : '#ffffff' };
}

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

export type MapViewProps = {
  hit: SearchHit;
  geometry: SectionGeometry;
  origin: LatLon;
};

export default function MapView({ hit, geometry, origin }: MapViewProps) {
  const box = useRef<HTMLDivElement>(null);
  const [failed, setFailed] = useState(false);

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

    const markers: maplibregl.Marker[] = [];
    map.on('load', () => {
      map.addSource('transit', {
        type: 'geojson',
        data: collection([feature(paths.out), feature(paths.back)]),
      });
      map.addSource('walks', {
        type: 'geojson',
        data: collection([feature(paths.walkIn), feature(paths.walkOut)]),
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
        paint: { 'line-color': '#546e7a', 'line-width': 2, 'line-opacity': 0.7 },
      });
      map.addLayer({
        id: 'walks',
        type: 'line',
        source: 'walks',
        paint: { 'line-color': '#111111', 'line-width': 3, 'line-dasharray': [1.5, 1.5] },
      });
      map.addLayer({
        id: 'section-outline',
        type: 'line',
        source: 'section',
        layout: round,
        paint: { 'line-color': outline, 'line-width': 9 },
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
      for (const m of markers) m.remove();
      map.remove();
    };
  }, [hit, geometry, origin]);

  if (failed) return <p className="hint">{t('map.unsupported')}</p>;
  return (
    <>
      <div ref={box} className="map" role="img" aria-label={t('map.label')} data-testid="map" />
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
