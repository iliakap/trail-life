/* global process */
// Renders app/icons/*.svg to the PNGs in app/public/icons/ with system Chrome (headless), no
// extra dependencies. The PNGs are committed; run this only after changing an SVG:
//   node app/scripts/make-icons.mjs
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';

const app = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(app, 'public', 'icons');
mkdirSync(out, { recursive: true });
const chrome = process.env.CHROME ?? 'google-chrome-stable';

const jobs = [
  ['icon.svg', 'icon-192.png', 192],
  ['icon.svg', 'icon-512.png', 512],
  ['icon-maskable.svg', 'icon-maskable-512.png', 512],
  ['icon-maskable.svg', 'apple-touch-icon.png', 180],
];

const scratch = mkdtempSync(join(tmpdir(), 'icons-'));
try {
  for (const [svg, png, size] of jobs) {
    const body = readFileSync(join(app, 'icons', svg), 'utf8');
    const page = join(scratch, `${png}.html`);
    writeFileSync(
      page,
      `<!doctype html><style>html,body{margin:0;background:transparent}svg{display:block;width:${String(size)}px;height:${String(size)}px}</style>${body}`,
    );
    const r = spawnSync(
      chrome,
      [
        '--headless=new',
        '--no-sandbox',
        '--disable-gpu',
        '--hide-scrollbars',
        '--default-background-color=00000000',
        `--window-size=${String(size)},${String(size)}`,
        `--screenshot=${join(out, png)}`,
        `file://${page}`,
      ],
      { stdio: 'inherit' },
    );
    if (r.status !== 0) throw new Error(`${chrome} failed for ${png}`);
  }
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
