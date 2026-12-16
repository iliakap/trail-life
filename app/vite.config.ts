import { createReadStream, statSync } from 'node:fs';
import { join, normalize, resolve, sep } from 'node:path';
import basicSsl from '@vitejs/plugin-basic-ssl';
import react from '@vitejs/plugin-react';
import type { Plugin } from 'vite';
import { defineConfig } from 'vitest/config';

/**
 * Dev only: serve the data folder at /data/ (DESIGN §4). Default `<repo root>/dist/data`,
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
  plugins: [react(), serveData(dataDir), ...(process.env.DEV_HTTPS === '1' ? [basicSsl()] : [])],
  worker: { format: 'es' },
  build: { outDir: resolve(import.meta.dirname, '../dist/app'), emptyOutDir: true },
  test: { environment: 'node' },
});
