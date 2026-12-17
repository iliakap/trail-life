import { createReadStream, statSync } from 'node:fs';
import { join, normalize, resolve, sep } from 'node:path';
import basicSsl from '@vitejs/plugin-basic-ssl';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';
import type { Plugin } from 'vite';
import { defineConfig } from 'vitest/config';

/**
 * Dev only: serve the data folder at /data/ (TECH_DESIGN §4). Default `<repo root>/dist/data`,
 * override with TRAIL_DATA_DIR. Files are sent as they are (no Content-Encoding on .gz: the app
 * unpacks them itself).
 */
function serveData(dir: string): Plugin {
  const root = resolve(dir);
  return {
    name: 'trail-transit-data',
    configureServer(server) {
      server.middlewares.use('/data', (req, res, next) => {
        let rel: string;
        try {
          rel = decodeURIComponent((req.url ?? '/').split('?')[0] ?? '/');
        } catch {
          // A malformed escape such as "%E0%A4%A": URIError.
          res.statusCode = 400;
          res.setHeader('Content-Type', 'text/plain');
          res.end('Bad request: malformed URL');
          return;
        }
        const file = normalize(join(root, rel));
        if (!file.startsWith(root + sep)) {
          next();
          return;
        }
        let isFile = false;
        try {
          isFile = statSync(file).isFile();
        } catch {
          // fall through to the 404
        }
        if (!isFile) {
          res.statusCode = 404;
          res.setHeader('Content-Type', 'text/plain');
          res.end(`Not found in ${root}: ${rel}`);
          return;
        }
        res.setHeader(
          'Content-Type',
          file.endsWith('.json') ? 'application/json' : 'application/octet-stream',
        );
        res.setHeader('Cache-Control', 'no-cache');
        createReadStream(file).pipe(res);
      });
    },
  };
}

const dataDir = process.env.TRAIL_DATA_DIR ?? resolve(import.meta.dirname, '../dist/data');

export default defineConfig({
  // Relative base: the build works from any path (GitHub Pages project site, file server).
  base: './',
  // DEV_HTTPS=1 (pnpm dev:https): a self-signed certificate, so a phone on the LAN gets a secure
  // context (navigator.geolocation needs one). Plain `pnpm dev` stays HTTP.
  plugins: [
    react(),
    serveData(dataDir),
    // Installable app + offline (TECH_DESIGN §4, §9 step 4). The worker is src/sw/sw.ts; the plugin
    // builds it and injects the app shell's file list. Registered by src/pwa.ts.
    VitePWA({
      strategies: 'injectManifest',
      srcDir: 'src/sw',
      filename: 'sw.ts',
      injectRegister: false,
      manifestFilename: 'manifest.webmanifest',
      manifest: {
        name: 'Trail Transit',
        short_name: 'TrailTransit',
        description: 'Hikes you can reach by public transport and get home from the same day.',
        id: './',
        start_url: './',
        scope: './',
        display: 'standalone',
        theme_color: '#2f7d4f',
        background_color: '#ffffff',
        icons: [
          { src: 'icons/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
          { src: 'icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
          {
            src: 'icons/icon-maskable-512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'maskable',
          },
        ],
      },
      injectManifest: {
        rollupFormat: 'iife',
        // JS, CSS, HTML, icons, the lazy MapView chunk and the MapLibre worker (.mjs).
        globPatterns: ['**/*.{js,mjs,css,html,png,webmanifest}'],
        maximumFileSizeToCacheInBytes: 6 * 1024 * 1024,
      },
    }),
    ...(process.env.DEV_HTTPS === '1' ? [basicSsl()] : []),
  ],
  worker: { format: 'es' },
  build: { outDir: resolve(import.meta.dirname, '../dist/app'), emptyOutDir: true },
  test: { environment: 'node' },
});
