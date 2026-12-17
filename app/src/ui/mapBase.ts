// What both maps share (the detail view's and the browse map): MapLibre with OpenTopoMap raster
// tiles, a quieter base, the credits, and no rotation. Only the lazily loaded map modules import
// this, so the main bundle doesn't carry MapLibre. OpenTopoMap: terrain and marked trails, no
// prefetching, normal browser caching (tile usage policy:
// https://operations.osmfoundation.org/policies/tiles/ and https://opentopomap.org).
import * as maplibregl from 'maplibre-gl';
import type { MapOptions, StyleSpecification } from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url';

// The library finds its worker next to its own file, which a bundle doesn't keep: name it.
maplibregl.setWorkerUrl(workerUrl);

export { maplibregl };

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

/**
 * A topo map in `options.container` (credits shown in full, rotation off, two fingers or Ctrl to
 * move it unless `cooperativeGestures` is false), or undefined when the browser can't draw it
 * (no WebGL).
 */
export function createTopoMap(
  options: Omit<MapOptions, 'style'> & { container: HTMLElement },
): maplibregl.Map | undefined {
  let map: maplibregl.Map;
  try {
    map = new maplibregl.Map({
      maxZoom: 17,
      attributionControl: { compact: false },
      cooperativeGestures: true,
      dragRotate: false,
      pitchWithRotate: false,
      ...options,
      style: STYLE,
    });
  } catch {
    return undefined;
  }
  map.touchZoomRotate.disableRotation();
  return map;
}
