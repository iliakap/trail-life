// Write the shared sample dataset for development.
// usage: pnpm --filter @trail-transit/app sample-data [dir]   (default: app/.cache/sample-data)
// then:  TRAIL_DATA_DIR=<dir> pnpm dev
import { resolve } from 'node:path';
import { writeSampleDataset } from '../../shared/src/scripts/write-sample-data.ts';

const dir = process.argv[2]
  ? resolve(process.argv[2])
  : resolve(import.meta.dirname, '../.cache/sample-data');
for (const f of await writeSampleDataset(dir)) console.log(f);
console.log(`\nServe it with: TRAIL_DATA_DIR=${dir} pnpm dev`);
