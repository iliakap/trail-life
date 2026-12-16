// Dev: compare a search saved from the browser's worker (browser-check.mjs) with the same
// search run by Node on the same data: every field but the timings must be equal.
// usage: node app/scripts/browser-compare.ts <browser-YYYY-MM-DD.json>...
//   Data: TRAIL_DATA_DIR or dist/data (as the dev server serves it). Exits 1 on a difference.
import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { searchHikes, type SearchParams, type SearchResult } from '@trail-transit/shared';
import { dataDir, loadSearchContext, readManifest } from './node-data.ts';

const dir = dataDir();
const manifest = readManifest(dir);
if (!manifest) throw new Error(`no data in ${dir}`);
const withoutTimings = (r: SearchResult) => ({ ...r, elapsedMs: 0, timings: 0 });

let failed = false;
for (const file of process.argv.slice(2)) {
  const saved = JSON.parse(readFileSync(file, 'utf8')) as {
    params: SearchParams;
    result: SearchResult;
  };
  const node = searchHikes(loadSearchContext(dir, manifest, saved.params.date), saved.params);
  const a = withoutTimings(saved.result);
  const b = JSON.parse(JSON.stringify(withoutTimings(node))) as unknown;
  const diffs: string[] = [];
  const walk = (x: unknown, y: unknown, path: string) => {
    if (diffs.length > 10) return;
    if (typeof x === 'object' && x !== null && typeof y === 'object' && y !== null) {
      const keys = new Set([...Object.keys(x), ...Object.keys(y)]);
      for (const k of keys)
        walk((x as Record<string, unknown>)[k], (y as Record<string, unknown>)[k], `${path}.${k}`);
    } else if (x !== y)
      diffs.push(`${path}: browser ${JSON.stringify(x)}, Node ${JSON.stringify(y)}`);
  };
  walk(a, b, '');
  const same = isDeepStrictEqual(a, b);
  if (!same) failed = true;
  console.log(
    `${file}: ${String(saved.result.hits.length)} hits in the browser, ${String(node.hits.length)} in Node; ` +
      `identical: ${String(same)}${diffs.length > 0 ? `\n  ${diffs.join('\n  ')}` : ''}`,
  );
}
if (failed) process.exit(1);
