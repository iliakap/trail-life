// The service worker (built by vite-plugin-pwa, injectManifest). What it caches:
//
//  - the app shell (HTML, JS, CSS, icons, the lazy MapView chunk, the MapLibre worker): precached
//    at install by Workbox, named by content hash, replaced when a new build deploys;
//  - data/manifest.json and version.txt: network-first (4 s), the last answer as the fallback.
//    Each fresh manifest also prunes the data cache;
//  - data files (meta, trails, shapes, tt-*.bin.gz): cache-first, keyed by URL. The loader asks for
//    `<file>?v=<sha256>` (loader/urls.ts), so a new build is a new URL and an old entry is never
//    served for it. Only files the app asked for are stored (a day the user opened), and a fresh
//    manifest evicts entries it no longer names (older builds, days that dropped out);
//  - OpenTopoMap tiles (status 200 only): cache-first with a cap of 300 tiles and 7 days. Not precached.
import { clientsClaim, type WorkboxPlugin } from 'workbox-core';
import { CacheableResponsePlugin } from 'workbox-cacheable-response';
import { ExpirationPlugin } from 'workbox-expiration';
import {
  cleanupOutdatedCaches,
  createHandlerBoundToURL,
  precacheAndRoute,
} from 'workbox-precaching';
import { NavigationRoute, registerRoute } from 'workbox-routing';
import { CacheFirst } from 'workbox-strategies';
import { manifestDataUrls, matchesRequestedVersion, staleUrls } from './data-cache.ts';

declare const self: ServiceWorkerGlobalScope & {
  __WB_MANIFEST: { url: string; revision: string | null }[];
};

// Workbox's plugin classes don't satisfy exactOptionalPropertyTypes.
const asPlugin = (p: unknown) => p as WorkboxPlugin;

const DATA_CACHE = 'tt-data-v1';
const LIVE_CACHE = 'tt-live-v1';
const TILE_CACHE = 'tt-tiles-v1';
const NETWORK_TIMEOUT_MS = 4000;

const scope = self.registration.scope;
const dataBase = new URL('data/', scope).href;
const manifestUrl = new URL('data/manifest.json', scope).href;
const versionUrl = new URL('version.txt', scope).href;

void self.skipWaiting();
clientsClaim();
cleanupOutdatedCaches();
precacheAndRoute(self.__WB_MANIFEST);
// Opening the app (or a deep link) in scope always gets the precached shell, offline too.
registerRoute(new NavigationRoute(createHandlerBoundToURL('index.html')));

/** Drop the cached data files the manifest no longer names. */
async function prune(manifestResponse: Response): Promise<void> {
  try {
    const valid = manifestDataUrls(manifestUrl, await manifestResponse.json());
    const cache = await caches.open(DATA_CACHE);
    const keys = await cache.keys();
    for (const url of staleUrls(
      keys.map((k) => k.url),
      valid,
    ))
      await cache.delete(url);
  } catch {
    // Not a manifest (a captive portal's page, say): keep what we have.
  }
}

/** Network first; after `timeoutMs`, or on failure, the last good answer. */
async function networkFirst(
  event: FetchEvent,
  key: string,
  onFresh?: (res: Response) => Promise<void>,
): Promise<Response> {
  const cache = await caches.open(LIVE_CACHE);
  const network = fetch(event.request).then((res) => {
    if (res.ok) {
      const copy = res.clone();
      event.waitUntil(
        (async () => {
          await cache.put(key, copy.clone());
          await onFresh?.(copy);
        })(),
      );
    }
    return res;
  });
  const timeout = new Promise<undefined>((resolve) =>
    setTimeout(() => {
      resolve(undefined);
    }, NETWORK_TIMEOUT_MS),
  );
  try {
    const first = await Promise.race([network, timeout]);
    if (first) return first;
    // Slow: the cached answer if there is one, else keep waiting for the network.
    return (await cache.match(key)) ?? (await network);
  } catch (e) {
    const cached = await cache.match(key);
    if (cached) return cached;
    throw e;
  }
}

registerRoute(
  ({ url }) => url.href.split('?')[0] === manifestUrl || url.href === versionUrl,
  ({ event, url }) =>
    networkFirst(
      event as FetchEvent,
      url.href.split('?')[0] ?? url.href,
      url.href.startsWith(manifestUrl) ? prune : undefined,
    ),
);

// Data files: cache-first by the exact URL (it carries the content hash). A fetched file is
// stored only if its SHA-256 matches that hash, so a stale manifest (naming `?v=old`, answered
// by the host with the new file) can't poison the cache: the mismatching response is passed on,
// and the loader reports a hash error and refetches the manifest.
registerRoute(
  ({ url }) => url.href.startsWith(dataBase) && url.href.split('?')[0] !== manifestUrl,
  async ({ request }) => {
    const cache = await caches.open(DATA_CACHE);
    const hit = await cache.match(request.url);
    if (hit) return hit;
    const res = await fetch(request);
    if (res.status !== 200) return res;
    const bytes = new Uint8Array(await res.clone().arrayBuffer());
    if (await matchesRequestedVersion(request.url, bytes))
      await cache.put(request.url, res.clone());
    return res;
  },
);

registerRoute(
  ({ url }) => /(^|\.)tile\.opentopomap\.org$/.test(url.hostname),
  new CacheFirst({
    cacheName: TILE_CACHE,
    plugins: [
      asPlugin(new CacheableResponsePlugin({ statuses: [200] })),
      asPlugin(
        new ExpirationPlugin({
          maxEntries: 300,
          maxAgeSeconds: 7 * 24 * 60 * 60,
          purgeOnQuotaError: true,
        }),
      ),
    ],
  }),
);
