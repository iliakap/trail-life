// Dev-only: write a shared-format meta.json.gz made from the spike's 2026-12-15 data, so the
// trail build can run before lane A's real meta exists.
// usage: node build/src/trails/dev/spike-meta.ts <spike out dir> <meta.json.gz to write>
import { writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { encodeMeta } from '@trail-transit/shared';
import { readSpikeData } from './spike-data.ts';

const [dir, out] = process.argv.slice(2);
if (dir === undefined || out === undefined) {
  console.error('usage: spike-meta.ts <spike out dir> <meta.json.gz>');
  process.exit(2);
}
const { meta } = readSpikeData(dir);
writeFileSync(out, gzipSync(encodeMeta(meta), { level: 9 }));
console.log(`${out}: ${String(meta.stops.length)} stops, ${String(meta.routes.length)} routes`);
