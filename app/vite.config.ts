import { createReadStream, statSync } from 'node:fs';
import { join, normalize, resolve, sep } from 'node:path';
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
        const rel = decodeURIComponent((req.url ?? '/').split('?')[0] ?? '/');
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
  plugins: [react(), serveData(dataDir)],
  worker: { format: 'es' },
  build: { outDir: resolve(import.meta.dirname, '../dist/app'), emptyOutDir: true },
  test: { environment: 'node' },
});
