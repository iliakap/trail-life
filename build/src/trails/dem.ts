// SRTM 1 arc-second elevation (DESIGN §3 "Elevation"): 3601 × 3601 big-endian int16 tiles,
// `<cacheDir>/dem/N{lat}E{lon}.hgt`, uncompressed. Missing tiles are downloaded (gzipped) from
// the AWS terrain tiles bucket. Israel needs N29–N33 × E034–E035.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';

const SIZE = 3601;
const VOID = -32768;
const SKADI_URL = 'https://s3.amazonaws.com/elevation-tiles-prod/skadi';

/** The tiles covering Israel, Gaza, the West Bank and the Golan Heights. */
export const ISRAEL_TILES: readonly string[] = [29, 30, 31, 32, 33].flatMap((lat) =>
  [34, 35].map((lon) => tileName(lat, lon)),
);

export function tileName(lat: number, lon: number): string {
  const ns = lat >= 0 ? 'N' : 'S';
  const ew = lon >= 0 ? 'E' : 'W';
  return `${ns}${String(Math.abs(lat)).padStart(2, '0')}${ew}${String(Math.abs(lon)).padStart(3, '0')}`;
}

/** Download any of `tiles` missing from `demDir`. */
export async function ensureDemTiles(
  demDir: string,
  tiles: readonly string[] = ISRAEL_TILES,
  log: (msg: string) => void = () => undefined,
): Promise<void> {
  mkdirSync(demDir, { recursive: true });
  for (const t of tiles) {
    const path = join(demDir, `${t}.hgt`);
    if (existsSync(path)) continue;
    const url = `${SKADI_URL}/${t.slice(0, 3)}/${t}.hgt.gz`;
    log(`DEM: downloading ${url}`);
    let bytes: Uint8Array | undefined;
    for (let attempt = 1; !bytes; attempt++) {
      try {
        const res = await fetch(url);
        if (!res.ok) throw new Error(`HTTP ${String(res.status)}`);
        bytes = gunzipSync(new Uint8Array(await res.arrayBuffer()));
      } catch (e) {
        if (attempt >= 4) throw new Error(`DEM: ${url}: ${String(e)}`);
        await new Promise((r) => setTimeout(r, 5000 * attempt));
      }
    }
    if (bytes.length !== SIZE * SIZE * 2)
      throw new Error(`DEM: ${t} has ${String(bytes.length)} bytes, expected 1 arc-second`);
    writeFileSync(`${path}.part`, bytes);
    renameSync(`${path}.part`, path);
  }
}

/** Elevation lookup over cached SRTM tiles, loaded on first use. */
export class Dem {
  private readonly tiles = new Map<string, Buffer | null>();
  private readonly demDir: string;
  constructor(demDir: string) {
    this.demDir = demDir;
  }

  private tile(lat: number, lon: number): Buffer | null {
    const name = tileName(lat, lon);
    let t = this.tiles.get(name);
    if (t === undefined) {
      const path = join(this.demDir, `${name}.hgt`);
      t = existsSync(path) ? readFileSync(path) : null;
      if (t && t.length !== SIZE * SIZE * 2) throw new Error(`DEM: ${path} isn't 1 arc-second`);
      this.tiles.set(name, t);
    }
    return t;
  }

  get tilesLoaded(): number {
    return [...this.tiles.values()].filter((t) => t !== null).length;
  }

  /** Bilinear elevation in meters, or NaN outside the tiles or on voids. */
  elevation(lat: number, lon: number): number {
    const la = Math.floor(lat);
    const lo = Math.floor(lon);
    const t = this.tile(la, lo);
    if (!t) return NaN;
    const y = (la + 1 - lat) * (SIZE - 1);
    const x = (lon - lo) * (SIZE - 1);
    const y0 = Math.min(SIZE - 2, Math.floor(y));
    const x0 = Math.min(SIZE - 2, Math.floor(x));
    const fy = y - y0;
    const fx = x - x0;
    const v = (r: number, c: number) => t.readInt16BE((r * SIZE + c) * 2);
    const a = v(y0, x0);
    const b = v(y0, x0 + 1);
    const c = v(y0 + 1, x0);
    const d = v(y0 + 1, x0 + 1);
    if (a === VOID || b === VOID || c === VOID || d === VOID) return NaN;
    return (a * (1 - fx) + b * fx) * (1 - fy) + (c * (1 - fx) + d * fx) * fy;
  }
}
