// The Ministry of Transport GTFS feed: download (cached), unzip with checks, and CSV streaming.
//
// Cache: `<cache>/mot/israel-public-transportation.zip` (+ `.json` sidecar with fetch info) and the
// unzipped files in `<cache>/mot/gtfs/`. A cached zip younger than MAX_AGE_MS is reused unless
// `refresh` is set. The unzipped files are reused while they belong to the same zip (sidecar sha).
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync } from 'node:fs';
import { mkdir, open, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { crc32, createInflateRaw } from 'node:zlib';
import { cacheDir, log } from './cache.ts';
import { fetchStreaming } from './http.ts';

export const GTFS_URL = 'https://gtfs.mot.gov.il/gtfsfiles/israel-public-transportation.zip';
export const MAX_AGE_MS = 20 * 3600 * 1000;
/** Files we read from the feed. */
export const GTFS_FILES = [
  'agency.txt',
  'calendar.txt',
  'routes.txt',
  'stops.txt',
  'trips.txt',
  'stop_times.txt',
  'translations.txt',
  'shapes.txt',
] as const;

export type GtfsSource = {
  /** Directory with the unzipped GTFS_FILES. */
  dir: string;
  url: string;
  /** HTTP Last-Modified, ISO 8601, if the server sent one. */
  updatedAt?: string;
  fetchedAt: string;
  sha256: string;
};

type Sidecar = { url: string; fetchedAt: string; updatedAt?: string; sha256: string };

async function sha256File(path: string): Promise<string> {
  const h = createHash('sha256');
  await pipeline(createReadStream(path), h);
  return h.digest('hex');
}

async function download(url: string, dest: string, attempts = 4): Promise<string | undefined> {
  for (let i = 1; ; i++) {
    try {
      log(`downloading ${url}`);
      // Deadlines on the headers and on every chunk (http.ts); any error retries the whole download.
      const { res, body } = await fetchStreaming(url);
      const expected = Number(res.headers.get('content-length') ?? NaN);
      const part = `${dest}.part`;
      await pipeline(Readable.from(body), createWriteStream(part));
      const size = (await stat(part)).size;
      if (Number.isFinite(expected) && size !== expected)
        throw new Error(`got ${String(size)} bytes, expected ${String(expected)}`);
      await rename(part, dest);
      log(`downloaded ${(size / 1e6).toFixed(1)} MB`);
      const lm = res.headers.get('last-modified');
      return lm && !Number.isNaN(Date.parse(lm)) ? new Date(lm).toISOString() : undefined;
    } catch (e) {
      if (i >= attempts) throw new Error(`download failed: ${String(e)}`);
      const wait = 2000 * i;
      log(`download attempt ${String(i)} failed (${String(e)}); retrying in ${String(wait)} ms`);
      await new Promise((r) => setTimeout(r, wait));
    }
  }
}

type ZipEntry = {
  name: string;
  method: number;
  crc: number;
  compressed: number;
  size: number;
  offset: number;
};

/** Read the central directory of a zip (zip64 entry sizes supported, zip64 end record not). Throws if the file is not a complete zip. */
export async function readZipDirectory(path: string): Promise<ZipEntry[]> {
  const fh = await open(path, 'r');
  try {
    const { size } = await fh.stat();
    const tailLen = Math.min(size, 66_000);
    const tail = Buffer.alloc(tailLen);
    await fh.read(tail, 0, tailLen, size - tailLen);
    const eocd = tail.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
    if (eocd < 0) throw new Error('not a zip file (no end-of-central-directory record)');
    const count = tail.readUInt16LE(eocd + 10);
    const cdSize = tail.readUInt32LE(eocd + 12);
    const cdOffset = tail.readUInt32LE(eocd + 16);
    if (cdOffset === 0xffffffff || count === 0xffff) throw new Error('zip64 is not supported');
    if (cdOffset + cdSize > size) throw new Error('zip is truncated');
    const cd = Buffer.alloc(cdSize);
    await fh.read(cd, 0, cdSize, cdOffset);
    const entries: ZipEntry[] = [];
    let e = 0;
    for (let i = 0; i < count; i++) {
      if (cd.readUInt32LE(e) !== 0x02014b50) throw new Error('bad central directory');
      const nameLen = cd.readUInt16LE(e + 28);
      const extraLen = cd.readUInt16LE(e + 30);
      const entry: ZipEntry = {
        method: cd.readUInt16LE(e + 10),
        crc: cd.readUInt32LE(e + 16),
        compressed: cd.readUInt32LE(e + 20),
        size: cd.readUInt32LE(e + 24),
        offset: cd.readUInt32LE(e + 42),
        name: cd.toString('utf8', e + 46, e + 46 + nameLen),
      };
      // Zip64 extra field (id 1): the 64-bit values of the fields that read 0xffffffff, in order.
      let x = e + 46 + nameLen;
      const xEnd = x + extraLen;
      while (x + 4 <= xEnd) {
        const id = cd.readUInt16LE(x);
        const len = cd.readUInt16LE(x + 2);
        if (id === 1) {
          let p = x + 4;
          const next = () => {
            const v = Number(cd.readBigUInt64LE(p));
            p += 8;
            return v;
          };
          if (entry.size === 0xffffffff) entry.size = next();
          if (entry.compressed === 0xffffffff) entry.compressed = next();
          if (entry.offset === 0xffffffff) entry.offset = next();
        }
        x += 4 + len;
      }
      entries.push(entry);
      e += 46 + nameLen + extraLen + cd.readUInt16LE(e + 32);
    }
    return entries;
  } finally {
    await fh.close();
  }
}

/** Extract one entry to `dest`, checking its size and CRC-32. */
async function extractEntry(zip: string, entry: ZipEntry, dest: string): Promise<void> {
  const fh = await open(zip, 'r');
  const local = Buffer.alloc(30);
  try {
    await fh.read(local, 0, 30, entry.offset);
  } finally {
    await fh.close();
  }
  if (local.readUInt32LE(0) !== 0x04034b50) throw new Error(`${entry.name}: bad local header`);
  const start = entry.offset + 30 + local.readUInt16LE(26) + local.readUInt16LE(28);
  let crc = 0;
  let size = 0;
  const check = async function* (src: AsyncIterable<Buffer>) {
    for await (const chunk of src) {
      crc = crc32(chunk, crc);
      size += chunk.length;
      yield chunk;
    }
  };
  const raw = createReadStream(zip, { start, end: start + entry.compressed - 1 });
  const part = `${dest}.part`;
  const out = createWriteStream(part);
  try {
    if (entry.method === 8) await pipeline(raw, createInflateRaw(), check, out);
    else if (entry.method === 0) await pipeline(raw, check, out);
    else throw new Error(`${entry.name}: unsupported compression method ${String(entry.method)}`);
  } catch (e) {
    raw.destroy();
    out.destroy();
    await rm(part, { force: true });
    throw e;
  }
  if (size !== entry.size || crc !== entry.crc) throw new Error(`${entry.name}: CRC/size mismatch`);
  await rename(part, dest);
}

async function readSidecar(path: string): Promise<Sidecar | undefined> {
  try {
    return JSON.parse(await readFile(path, 'utf8')) as Sidecar;
  } catch {
    return undefined;
  }
}

/** Make sure the feed is downloaded and unzipped; returns where. */
export async function ensureGtfs(options: { refresh?: boolean } = {}): Promise<GtfsSource> {
  const root = join(cacheDir(), 'mot');
  const zip = join(root, 'israel-public-transportation.zip');
  const sidecarPath = `${zip}.json`;
  const dir = join(root, 'gtfs');
  await mkdir(root, { recursive: true });

  let sidecar = await readSidecar(sidecarPath);
  let usable = false;
  if (sidecar && existsSync(zip) && !options.refresh) {
    const age = Date.now() - Date.parse(sidecar.fetchedAt);
    if (age < MAX_AGE_MS) {
      try {
        await readZipDirectory(zip);
        // The sidecar must describe this very zip (a crash could leave a new zip next to an old sidecar).
        if ((await sha256File(zip)) !== sidecar.sha256)
          throw new Error('does not match its sidecar');
        usable = true;
        log(`using cached GTFS zip fetched ${(age / 3600e3).toFixed(1)} h ago`);
      } catch (e) {
        log(`cached zip is bad (${String(e)}); downloading again`);
      }
    } else log(`cached GTFS zip is ${(age / 3600e3).toFixed(1)} h old; downloading again`);
  }
  if (!usable) {
    // Download next to the final name and validate there, so a bad download never replaces a good zip.
    const fresh = `${zip}.new-${String(process.pid)}`;
    try {
      const updatedAt = await download(GTFS_URL, fresh);
      const entries = await readZipDirectory(fresh); // is it a complete zip?
      for (const f of GTFS_FILES)
        if (!entries.some((e) => e.name === f)) throw new Error(`GTFS zip lacks ${f}`);
      sidecar = {
        url: GTFS_URL,
        fetchedAt: new Date().toISOString(),
        sha256: await sha256File(fresh),
        ...(updatedAt ? { updatedAt } : {}),
      };
    } catch (e) {
      await rm(fresh, { force: true });
      throw e;
    }
    // Sidecar first, then the zip: the sha check above catches a crash between the two.
    await writeFile(sidecarPath, JSON.stringify(sidecar, null, 2));
    await rename(fresh, zip);
  }
  if (!sidecar) throw new Error('no sidecar');

  const stamp = join(dir, '.sha256');
  const have = existsSync(stamp) ? (await readFile(stamp, 'utf8')).trim() : '';
  const stale = have !== sidecar.sha256;
  if (stale || GTFS_FILES.some((f) => !existsSync(join(dir, f)))) {
    log('unzipping GTFS (checking CRC-32)');
    const entries = await readZipDirectory(zip);
    // Same zip, some file missing: add just those files (others may be reading the rest).
    // New zip: extract into a sibling dir and swap it in, so readers of the old files never see a
    // half-empty dir.
    const target = stale ? `${dir}.new-${String(process.pid)}` : dir;
    if (stale) await rm(target, { recursive: true, force: true });
    await mkdir(target, { recursive: true });
    try {
      for (const f of GTFS_FILES) {
        if (!stale && existsSync(join(dir, f))) continue;
        const entry = entries.find((e) => e.name === f);
        if (!entry) throw new Error(`GTFS zip lacks ${f}`);
        await extractEntry(zip, entry, join(target, f));
      }
      await writeFile(join(target, '.sha256'), sidecar.sha256);
    } catch (e) {
      if (stale) await rm(target, { recursive: true, force: true });
      throw e;
    }
    if (stale) {
      const old = `${dir}.old-${String(process.pid)}`;
      if (existsSync(dir)) await rename(dir, old);
      await rename(target, dir);
      await rm(old, { recursive: true, force: true });
    }
  }
  return {
    dir,
    url: sidecar.url,
    fetchedAt: sidecar.fetchedAt,
    sha256: sidecar.sha256,
    ...(sidecar.updatedAt ? { updatedAt: sidecar.updatedAt } : {}),
  };
}

// ---- CSV ----

/** Split one CSV line; handles "quoted, fields" and "" escapes. */
export function splitCsvLine(line: string): string[] {
  if (!line.includes('"')) return line.split(',');
  const out: string[] = [];
  let cur = '';
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quoted) {
      if (c === '"') {
        if (line[i + 1] === '"') {
          cur += '"';
          i++;
        } else quoted = false;
      } else cur += c ?? '';
    } else if (c === '"') quoted = true;
    else if (c === ',') {
      out.push(cur);
      cur = '';
    } else cur += c ?? '';
  }
  out.push(cur);
  return out;
}

/** Stream a GTFS CSV file: calls `row(fields, idx)` where idx[i] is the field index of columns[i]. */
export async function streamCsv(
  path: string,
  columns: readonly string[],
  row: (fields: string[], idx: readonly number[]) => void,
): Promise<number> {
  const rl = createInterface({ input: createReadStream(path, { encoding: 'utf8' }) });
  let idx: number[] | undefined;
  let n = 0;
  for await (const line of rl) {
    if (!idx) {
      const header = splitCsvLine(line.charCodeAt(0) === 0xfeff ? line.slice(1) : line).map((h) =>
        h.trim(),
      );
      idx = columns.map((c) => {
        const i = header.indexOf(c);
        if (i < 0) throw new Error(`${path}: no column ${c}`);
        return i;
      });
      continue;
    }
    if (line === '') continue;
    row(splitCsvLine(line), idx);
    n++;
  }
  return n;
}

/** stops.txt writes a quote in a name as two apostrophes; translations.txt uses a real quote. */
export function translationKey(hebrew: string): string {
  return hebrew.replaceAll("''", '"');
}

/**
 * English names from translations.txt, keyed by the Hebrew text. The MOT feed uses the old
 * three-column form `trans_id,lang,translation` (trans_id is the Hebrew name itself; lang HE,
 * EN or AR), not the standard table_name/field_name/record_id one.
 */
export async function loadTranslations(path: string): Promise<Map<string, string>> {
  // Not splitCsvLine: the file has bare quotes inside unquoted fields (`בי"ס בר לב,EN,Bar Lev School`).
  // The language code is the last `,HE|EN|AR,` on the line.
  const en = new Map<string, string>();
  const unquote = (v: string) =>
    v.length >= 2 && v.startsWith('"') && v.endsWith('"')
      ? v.slice(1, -1).replaceAll('""', '"')
      : v;
  const rl = createInterface({ input: createReadStream(path, { encoding: 'utf8' }) });
  let header = true;
  for await (const raw of rl) {
    const line = raw.replace(/^\uFEFF/, '').trimEnd();
    if (header) {
      header = false;
      if (line !== 'trans_id,lang,translation')
        throw new Error(`${path}: expected the header trans_id,lang,translation, got "${line}"`);
      continue;
    }
    const m = /^(.*),(HE|EN|AR),(.*)$/.exec(line);
    if (m?.[2] !== 'EN') continue;
    const key = translationKey(unquote(m[1] ?? '').trim());
    const text = unquote(m[3] ?? '').trim();
    if (key !== '' && text !== '' && !en.has(key)) en.set(key, text);
  }
  return en;
}
