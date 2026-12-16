// Checks on a real trails.bin.gz, when one has been built: env TRAILS_BIN, else
// <repo root>/dist/data/trails.bin.gz. Skipped otherwise, so a fresh clone's `pnpm check` passes.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { checkTrails, decodeTrails, TRAILS_FILE_NAME } from '@trail-transit/shared';
import { namingProblems } from './names.ts';
import { REPO_ROOT } from './paths.ts';

const path = process.env.TRAILS_BIN ?? join(REPO_ROOT, 'dist', 'data', TRAILS_FILE_NAME);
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
});
