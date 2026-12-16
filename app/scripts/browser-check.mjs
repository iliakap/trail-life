/* global window, document, console, process, fetch, URL, Event, performance, requestAnimationFrame, setTimeout, HTMLInputElement */
// Dev: check the app in headless Chrome against the dev server, and save search results to
// compare with Node (browser-compare.ts). Not part of `pnpm check`: it needs Chrome and
// puppeteer-core, which are deliberately not repo dependencies. Install it in a scratch folder:
//
//   npm install --prefix /tmp/pptr puppeteer-core
//   pnpm --filter @trail-transit/app exec vite --host 127.0.0.1 --port 5199 --strictPort &
//   PUPPETEER_PREFIX=/tmp/pptr CHROME=/usr/bin/google-chrome-stable \
//     node app/scripts/browser-check.mjs [http://127.0.0.1:5199/] [out dir]
//   node app/scripts/browser-compare.ts <out dir>/browser-<date>.json   # for each saved file
//
// Checks, logged as it goes (read the log; it fails only on errors):
// - geolocation refused: the city list is offered and focused; granted: "Using your location";
// - the date list is the manifest's; a forged date is ignored; rapid date switches download
//   only the running and the last day;
// - a search started and then overtaken by a date switch never shows its results;
// - today with a departure already past: the "searching from now" note;
// - search time in the worker, click to list, and the longest main-thread frame gap;
// - searchHikes on a page's main thread at CPU x1 and x4 (CDP throttling doesn't reach workers);
// - Friday (Shabbat warning), 360 px layout (no horizontal scroll), screenshots;
// - the dev data middleware answers a malformed escape with 400.
import { mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const prefix = process.env.PUPPETEER_PREFIX;
if (!prefix) throw new Error('set PUPPETEER_PREFIX to a folder with puppeteer-core installed');
const pptrPath = createRequire(join(prefix, 'package.json')).resolve('puppeteer-core');
const pptr = await import(pathToFileURL(pptrPath).href);
const puppeteer = pptr.default ?? pptr;

const BASE = process.argv[2] ?? 'http://127.0.0.1:5199/';
const OUT = process.argv[3] ?? join(tmpdir(), 'trail-transit-browser');
mkdirSync(OUT, { recursive: true });
const ORIGIN = new URL(BASE).origin;
const SHARED = '/@fs' + fileURLToPath(new URL('../../shared/src/index.ts', import.meta.url));
const log = (...a) => {
  console.log(...a);
};

const browser = await puppeteer.launch({
  executablePath: process.env.CHROME ?? '/usr/bin/google-chrome-stable',
  headless: true,
  args: ['--no-sandbox'],
});
const cdpBrowser = await browser.target().createCDPSession();

async function newPage(geo) {
  const page = await browser.newPage();
  await page.setViewport({ width: 360, height: 740, deviceScaleFactor: 2, isMobile: true });
  page.on('console', (m) => {
    if (m.type() === 'error') log('  [console.error]', m.text());
  });
  page.on('pageerror', (e) => {
    log('  [pageerror]', e.message);
  });
  await cdpBrowser.send('Browser.setPermission', {
    permission: { name: 'geolocation' },
    setting: geo,
    origin: ORIGIN,
  });
  return page;
}

const waitLoaded = (page, date) =>
  page.waitForFunction(
    (d) => document.querySelector('.status')?.textContent?.includes(`Data loaded for ${d}`),
    { timeout: 60000 },
    date,
  );
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 1. Geolocation refused -> city list; granted -> the device's location.
{
  const page = await newPage('denied');
  await page.goto(BASE);
  await page.waitForSelector('button[name=locate]');
  await page.click('button[name=locate]');
  await page.waitForSelector('[data-testid=geo-fallback]', { timeout: 10000 });
  const msg = await page.$eval('[data-testid=geo-fallback]', (e) => e.textContent);
  const focused = await page.evaluate(() => document.activeElement?.getAttribute('name'));
  const cities = await page.$$eval('select[name=city] option', (o) => o.length - 1);
  log(`[geo refused] message: "${msg}"; focused control: ${focused}; ${cities} cities`);
  await page.screenshot({ path: `${OUT}/geo-refused-360.png`, fullPage: true });
  await page.close();
}
{
  const page = await newPage('granted');
  await page.setGeolocation({ latitude: 32.0745, longitude: 34.792, accuracy: 30 });
  await page.goto(BASE);
  await page.waitForSelector('button[name=locate]');
  await page.click('button[name=locate]');
  await page.waitForFunction(() => document.body.textContent.includes('Using your location'));
  log('[geo granted] "Using your location" shown');
  await page.close();
}

// 2. Dates and loads.
const page = await newPage('denied');
const ttRequests = [];
page.on('request', (r) => {
  const m = /tt-(\d+)\.bin\.gz/.exec(r.url());
  if (m) ttRequests.push(m[1]);
});
await page.goto(BASE);
await page.waitForSelector('select[name=date]');
const days = await page.$$eval('select[name=date] option', (o) => o.map((x) => x.value));
const manifest = await (await fetch(new URL('data/manifest.json', BASE))).json();
log(
  `[dates] options ${JSON.stringify(days)}; manifest ${JSON.stringify(manifest.days.map((d) => d.date))}`,
);
const first = await page.$eval('select[name=date]', (s) => s.value);
await waitLoaded(page, first);
await page.evaluate(() => {
  const s = document.querySelector('select[name=date]');
  const o = document.createElement('option');
  o.value = '2027-01-01';
  s.appendChild(o);
  s.value = '2027-01-01';
  s.dispatchEvent(new Event('change', { bubbles: true }));
});
await sleep(500);
log(
  `[dates] after forcing 2027-01-01 the status says: "${await page.$eval('.status', (e) => e.textContent)}"`,
);
ttRequests.length = 0;
const [d0, d1 = d0, d2 = d1] = days;
for (const d of [d1, d2, d0, d1]) await page.select('select[name=date]', d);
await waitLoaded(page, d1);
log(
  `[superseded loads] switched ${d1}, ${d2}, ${d0}, ${d1}; day files fetched: ${JSON.stringify(ttRequests)}`,
);

// 3. A search overtaken by a date switch never shows.
await page.select('select[name=city]', 'tel-aviv');
await page.evaluate(() => {
  window.__trailTransitSearch = undefined;
});
await page.click('button[name=search]');
await page.select('select[name=date]', d2);
await waitLoaded(page, d2);
await sleep(1500);
const stale = await page.evaluate(() => ({
  results: document.querySelector('.results') !== null,
  resultDate: window.__trailTransitSearch?.result.date,
}));
log(
  `[stale search] searched ${d1}, switched to ${d2}: results shown ${String(stale.results)} (worker answered for ${String(stale.resultDate)})`,
);

// 4. Today with a departure already past.
const now = new Date();
const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
if (days.includes(today)) {
  await page.select('select[name=date]', today);
  await waitLoaded(page, today);
  await page.$eval('input[name=departure]', (el) => {
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    set.call(el, '00:05');
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await sleep(200);
  const note = await page
    .$eval('[data-testid=departure-past]', (e) => e.textContent)
    .catch(() => null);
  await page.click('button[name=search]');
  await page.waitForFunction(() => window.__trailTransitSearch?.params.earliestDeparture > 5, {
    timeout: 30000,
  });
  const dep = await page.evaluate(() => window.__trailTransitSearch.params.earliestDeparture);
  log(
    `[past departure] today ${today}, 00:05: note "${String(note)}"; searched from minute ${dep}`,
  );
  await page.$eval('input[name=departure]', (el) => {
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    set.call(el, '08:00');
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
} else log(`[past departure] today (${today}) is not in the manifest: skipped`);

// 5. Search speed, freezes and the result to compare with Node.
async function runSearch(label, n = 3) {
  for (let i = 0; i < n; i++) {
    await page.evaluate(() => {
      window.__frames = [];
      window.__frameRun = true;
      let last = performance.now();
      const tick = (t) => {
        window.__frames.push(t - last);
        last = t;
        if (window.__frameRun) requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
      window.__trailTransitSearch = undefined;
    });
    const t0 = Date.now();
    await page.click('button[name=search]');
    await page.waitForFunction(() => window.__trailTransitSearch !== undefined, { timeout: 30000 });
    await page.waitForSelector('.results');
    const wall = Date.now() - t0;
    const r = await page.evaluate(() => {
      window.__frameRun = false;
      const s = window.__trailTransitSearch;
      return {
        elapsed: s.result.elapsedMs,
        timings: s.result.timings,
        hits: s.result.hits.length,
        maxFrameGap: Math.max(...window.__frames),
      };
    });
    log(
      `[${label}] click→list ${wall} ms; worker search ${r.elapsed.toFixed(0)} ms (raptor ${r.timings.raptor.toFixed(0)}, choose ${r.timings.choose.toFixed(0)}); ${r.hits} hits; longest frame gap ${r.maxFrameGap.toFixed(0)} ms`,
    );
  }
  const saved = await page.evaluate(() => window.__trailTransitSearch);
  writeFileSync(`${OUT}/browser-${saved.params.date}.json`, JSON.stringify(saved));
}

await page.select('select[name=date]', d1);
await waitLoaded(page, d1);
await runSearch(`Tel Aviv, ${d1}`);
log(
  `[layout] page scrollWidth at 360 px: ${await page.evaluate(() => document.documentElement.scrollWidth)}`,
);
const card = await page.$eval('.hit', (e) => e.innerText);
log(`[card] first result:\n${card}`);
await page.evaluate(() => document.querySelector('.results')?.scrollIntoView());
await page.screenshot({ path: `${OUT}/results-list-360.png` });

const fridayDate = days.find((d) => new Date(`${d}T00:00:00Z`).getUTCDay() === 5);
if (fridayDate) {
  await page.select('select[name=date]', fridayDate);
  await waitLoaded(page, fridayDate);
  await runSearch(`Tel Aviv, Friday ${fridayDate}`, 2);
  await page.evaluate(() => document.querySelector('.hit-warn')?.scrollIntoView());
  await page.screenshot({ path: `${OUT}/friday-360.png` });
}

const saturdayDate = days.find((d) => new Date(`${d}T00:00:00Z`).getUTCDay() === 6);
if (saturdayDate) {
  await page.select('select[name=date]', saturdayDate);
  await waitLoaded(page, saturdayDate);
  await runSearch(`Tel Aviv, Saturday ${saturdayDate}`, 2);
  const caution = await page.$$eval('.hit-warn', (es) => es.map((e) => e.innerText));
  log(`[saturday] cautions: ${JSON.stringify(caution)}`);
  await page.evaluate(() => {
    const w = [...document.querySelectorAll('.hit-warn')].find((e) =>
      /Check this runs/.test(e.textContent ?? ''),
    );
    w?.scrollIntoView({ block: 'center' });
  });
  await page.screenshot({ path: `${OUT}/saturday-360.png` });
}

// 6. searchHikes on the page's main thread, CPU x1 and x4 (a mid-range phone, roughly).
{
  const p2 = await browser.newPage();
  await p2.goto(BASE);
  const cdp = await p2.createCDPSession();
  const setup = await p2.evaluate(
    async (shared, date) => {
      const s = await import(shared);
      const base = new URL('data/', document.baseURI);
      const get = async (p) =>
        s.gunzip(new Uint8Array(await (await fetch(new URL(p, base))).arrayBuffer()));
      const m = await (await fetch(new URL('manifest.json', base))).json();
      const day = m.days.find((d) => d.date === date);
      const meta = s.decodeMeta(await get(m.meta.path));
      const trails = s.prepareTrails(s.decodeTrails(await get(m.trails.path)), meta.stops);
      const index = s.buildIndex(s.decodeTimetable(await get(day.file.path)));
      window.__ctx = { meta, trails, index };
      window.__s = s;
      return date;
    },
    SHARED,
    d1,
  );
  for (const rate of [1, 4]) {
    await cdp.send('Emulation.setCPUThrottlingRate', { rate });
    const r = await p2.evaluate((date) => {
      const params = {
        date,
        origin: { lat: 32.0745, lon: 34.792 },
        earliestDeparture: 480,
        maxTransportMinutes: 120,
        hikeMinutes: { min: 180, max: 360 },
        homeBy: 23 * 60, // the form's default
      };
      const runs = [];
      for (let i = 0; i < 4; i++) {
        const t = performance.now();
        window.__s.searchHikes(window.__ctx, params);
        runs.push(performance.now() - t);
      }
      return runs;
    }, setup);
    log(
      `[main thread, CPU x${rate}] searchHikes ${r.map((x) => x.toFixed(0)).join(', ')} ms (first is cold)`,
    );
  }
  await p2.close();
}

// 7. Dev middleware: a malformed escape is a 400.
const bad = await fetch(new URL('data/%E0%A4%A', BASE));
log(`[middleware] GET /data/%E0%A4%A -> ${bad.status}`);
log(`[out] ${OUT}`);
await browser.close();
