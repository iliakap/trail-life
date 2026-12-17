// Checks on a real trails.bin.gz, when one has been built: <data dir>/trails.bin.gz, where the
// data dir is env TRAIL_DATA_DIR, else <repo root>/dist/data (the same dir data.test.ts reads).
// Skipped otherwise, so a fresh clone's `pnpm check` passes.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { checkTrails, decodeTrails, TRAILS_FILE_NAME } from '@trail-transit/shared';
import { isLatinText, namingProblems } from './names.ts';
import { testDataDir } from '../cache.ts';

const path = join(testDataDir(), TRAILS_FILE_NAME);
const present = existsSync(path);

describe.skipIf(!present)(`real trails file (${path})`, () => {
  const gz = present ? readFileSync(path) : Buffer.alloc(0);
  const trails = present ? decodeTrails(gunzipSync(gz)) : null;

  it('passes checkTrails and is at most 2 MB', () => {
    expect(trails && checkTrails(trails)).toEqual([]);
    expect(gz.length).toBeLessThanOrEqual(2_000_000);
  });

  it('names every piece and flags every generated name', () => {
    expect(trails?.pieces.length).toBeGreaterThan(0);
    expect(namingProblems(trails?.pieces ?? [])).toEqual([]);
  });

  it('writes generated English names in Latin script only', () => {
    const bad = (trails?.pieces ?? [])
      .filter((p) => p.nameEnGenerated && !isLatinText(p.nameEn ?? ''))
      .map((p) => p.nameEn);
    expect(bad).toEqual([]);
  });
});
