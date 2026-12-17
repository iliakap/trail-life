// Determinism check (TECH_DESIGN step 2 DoD): `pnpm --filter @trail-transit/build check:determinism`.
//
// Runs `main.ts --days 2` twice from the same cache into two scratch dirs and compares every
// file byte for byte. Only manifest.json's `builtAt` may differ. Uses a fixed --start so a run
// that crosses midnight cannot differ. Needs the cached sources (it downloads nothing new unless
// the cached GTFS zip is stale).
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { addDays, todayIsrael } from './timetable.ts';

const main = fileURLToPath(new URL('./main.ts', import.meta.url));
const start = addDays(todayIsrael(), 1);
const scratch = mkdtempSync(join(tmpdir(), 'trail-determinism-'));

function build(out: string): void {
  const r = spawnSync(process.execPath, [main, '--days', '2', '--start', start, '--out', out], {
    stdio: ['ignore', 'inherit', 'inherit'],
  });
  if (r.status !== 0) throw new Error(`build into ${out} failed (${String(r.status)})`);
}

function hashes(dir: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const f of readdirSync(dir).sort()) {
    let bytes = readFileSync(join(dir, f));
    if (f === 'manifest.json') {
      const m = JSON.parse(bytes.toString('utf8')) as { builtAt?: string };
      delete m.builtAt;
      bytes = Buffer.from(JSON.stringify(m));
    }
    out.set(f, createHash('sha256').update(bytes).digest('hex'));
  }
  return out;
}

try {
  const a = join(scratch, 'a');
  const b = join(scratch, 'b');
  build(a);
  build(b);
  const ha = hashes(a);
  const hb = hashes(b);
  const names = new Set([...ha.keys(), ...hb.keys()]);
  const bad = [...names].filter((n) => ha.get(n) !== hb.get(n));
  for (const n of [...names].sort()) console.log(`${bad.includes(n) ? 'DIFF' : 'same'}  ${n}`);
  if (bad.length > 0 || !ha.has('manifest.json')) {
    console.error(`not deterministic: ${bad.join(', ')}`);
    process.exitCode = 1;
  } else console.log(`deterministic: ${String(names.size)} files identical (except builtAt)`);
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
