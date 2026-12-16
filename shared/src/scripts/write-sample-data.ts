// Write the sample dataset (testing.ts sampleDataset()) to a folder, for app development.
// usage: node shared/src/scripts/write-sample-data.ts <out dir>
//   or:  pnpm --filter @trail-transit/shared sample-data <out dir>
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { sampleDataset } from '../testing.ts';

/** Write every sample file into `dir` (created if needed). Returns the paths written. */
export async function writeSampleDataset(dir: string): Promise<string[]> {
  const { files } = await sampleDataset();
  mkdirSync(dir, { recursive: true });
  const written: string[] = [];
  for (const [path, bytes] of files) {
    const out = join(dir, path);
    writeFileSync(out, bytes);
    written.push(out);
  }
  return written;
}

const [, script, dir] = process.argv;
if (script && import.meta.url === pathToFileURL(resolve(script)).href) {
  if (!dir) {
    console.error('usage: node write-sample-data.ts <out dir>');
    process.exit(1);
  }
  for (const f of await writeSampleDataset(resolve(dir))) console.log(f);
}
