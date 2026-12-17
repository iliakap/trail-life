import {
  buildIndex,
  describeFile,
  encodeManifest,
  encodeShapes,
  gzip,
  quantize,
  SHAPES_FILE_NAME,
  prepareTrails,
  searchHikes,
  type Manifest,
  type SearchResult,
} from '@trail-transit/shared';
import { sampleDataset } from '@trail-transit/shared/testing';
import { describe, expect, it } from 'vitest';
import type { LoadProgress } from '../protocol.ts';
import { DataEngine, fetchManifest, LoadError } from './engine.ts';

const BASE = 'http://test.local/data/';
const MANIFEST_URL = `${BASE}manifest.json`;

/** A fetch that serves `files` (keyed by path relative to BASE) and records requested paths. */
function fakeFetch(files: Map<string, Uint8Array>) {
  const requested: string[] = [];
  const fn = ((input: string | URL | Request) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const path = url.slice(BASE.length).split('?')[0] ?? '';
    requested.push(path);
    const bytes = files.get(path);
    return Promise.resolve(
      bytes ? new Response(bytes as BodyInit) : new Response('nope', { status: 404 }),
    );
  }) as typeof fetch;
  return { fn, requested };
}

async function setup(edit?: (m: Manifest, files: Map<string, Uint8Array>) => Manifest) {
  const sample = await sampleDataset();
  const files = new Map(sample.files);
  const manifest = edit?.(structuredClone(sample.manifest), files) ?? sample.manifest;
  const net = fakeFetch(files);
  const engine = new DataEngine({
    manifestUrl: MANIFEST_URL,
    manifest,
    verifyHashes: true,
    fetch: net.fn,
  });
  return { sample, manifest, files, net, engine };
}

const noProgress = () => undefined;

describe('DataEngine.load', () => {
  it('fetches, checks, decodes and indexes the sample day', async () => {
    const { sample, engine } = await setup();
    const stages: string[] = [];
    const summary = await engine.load('2026-12-15', (p: LoadProgress) => {
      if (p.done) stages.push(p.stage);
    });
    expect(stages).toEqual(['meta', 'trails', 'day', 'check', 'index']);
    const day = sample.days[0];
    expect(summary).toMatchObject({
      date: '2026-12-15',
      stopCount: sample.meta.stops.length,
      routeCount: sample.meta.routes.length,
      pieceCount: sample.trails.pieces.length,
      sectionCount: sample.trails.sections.length,
      hasTrails: true,
      reusedStatic: false,
    });
    expect(summary.tripCount).toBe(day?.tripTimeStart.length);
    expect(summary.patternCount).toBeGreaterThan(0);
    expect(summary.downloadedBytes).toBeGreaterThan(0);
    expect(engine.state.index.tt.date).toBe(20261215);
  });

  it('reports download progress that ends at the file size', async () => {
    const { manifest, engine } = await setup();
    const last = new Map<string, LoadProgress>();
    await engine.load('2026-12-15', (p) => last.set(p.stage, p));
    expect(last.get('meta')).toMatchObject({ done: true, loaded: manifest.meta.bytes });
  });

  it('switching dates fetches only the day file', async () => {
    const { manifest, net, engine } = await setup();
    await engine.load('2026-12-15', noProgress);
    net.requested.length = 0;
    const summary = await engine.load('2026-12-18', noProgress);
    expect(net.requested).toEqual([manifest.days[1]?.file.path]);
    expect(summary.reusedStatic).toBe(true);
    expect(engine.state.index.tt.date).toBe(20261218);
  });

  it('loading the day already loaded fetches nothing', async () => {
    const { net, engine } = await setup();
    await engine.load('2026-12-15', noProgress);
    net.requested.length = 0;
    const summary = await engine.load('2026-12-15', noProgress);
    expect(net.requested).toEqual([]);
    expect(summary).toMatchObject({ date: '2026-12-15', downloadedBytes: 0, reusedStatic: true });
  });

  it('rejects a date outside the manifest', async () => {
    const { engine } = await setup();
    await expect(engine.load('2026-12-16', noProgress)).rejects.toMatchObject({ kind: 'unknown' });
  });

  it('searches the loaded day exactly like the pure search in Node', async () => {
    const { sample, engine } = await setup();
    await engine.load('2026-12-15', noProgress);
    const params = {
      date: '2026-12-15',
      origin: { lat: 32.0745, lon: 34.7918 },
      earliestDeparture: 480,
      maxTransportMinutes: 180,
      hikeMinutes: { min: 30, max: 600 },
    };
    const viaEngine = engine.search(params);
    const day = sample.days[0];
    if (!day) throw new Error('no day');
    const pure = searchHikes(
      {
        meta: sample.meta,
        trails: prepareTrails(sample.trails, sample.meta.stops),
        index: buildIndex(day),
      },
      params,
    );
    expect(viaEngine.hits.length).toBeGreaterThan(0);
    expect(withoutTimings(viaEngine)).toEqual(withoutTimings(pure));
    // What the worker posts survives structured cloning unchanged.
    expect(structuredClone(viaEngine)).toEqual(viaEngine);
    expect(() => engine.search({ ...params, date: '2026-12-18' })).toThrow(LoadError);
  });
});

/** A search result without its run times, which differ from run to run. */
function withoutTimings(r: SearchResult): SearchResult {
  const timings = { reused: false, raptor: 0, choose: 0, sections: 0, results: 0, total: 0 };
  return { ...r, elapsedMs: 0, timings };
}

describe('DataEngine errors', () => {
  it('network: a file the manifest lists is missing', async () => {
    const { engine } = await setup((m, files) => {
      files.delete('trails.bin.gz');
      return m;
    });
    const err = await engine.load('2026-12-15', noProgress).catch((e: unknown) => e);
    expect(err).toMatchObject({ kind: 'network' });
    expect((err as Error).message).toContain('trails.bin.gz');
    expect((err as Error).message).toContain('404');
  });

  it('hash: a file differs from the manifest', async () => {
    const { engine } = await setup((m, files) => {
      const bytes = new Uint8Array(files.get(m.meta.path) ?? []);
      bytes[bytes.length - 9] = (bytes[bytes.length - 9] ?? 0) ^ 0xff;
      files.set(m.meta.path, bytes);
      return m;
    });
    await expect(engine.load('2026-12-15', noProgress)).rejects.toMatchObject({ kind: 'hash' });
  });

  it('format: not gzip, with the hash in the manifest matching', async () => {
    const { engine } = await setup();
    // Without verification a damaged file is caught by gunzip.
    const sample = await sampleDataset();
    const files = new Map(sample.files);
    files.set(sample.manifest.meta.path, new TextEncoder().encode('not gzip at all'));
    const e2 = new DataEngine({
      manifestUrl: MANIFEST_URL,
      manifest: sample.manifest,
      verifyHashes: false,
      fetch: fakeFetch(files).fn,
    });
    await expect(e2.load('2026-12-15', noProgress)).rejects.toMatchObject({ kind: 'format' });
    await expect(engine.load('2026-12-15', noProgress)).resolves.toBeDefined();
  });

  it('consistency: manifest numbering differs from the files', async () => {
    const { engine } = await setup((m) => ({ ...m, numbering: '0123456789abcdef' }));
    const err = await engine.load('2026-12-15', noProgress).catch((e: unknown) => e);
    expect(err).toMatchObject({ kind: 'consistency' });
    expect((err as Error).message).toContain('stop numbering');
  });

  it('consistency: a day file from another build', async () => {
    const { sample, engine } = await setup((m) => ({ ...m, stopCount: m.stopCount + 1 }));
    expect(sample.manifest.stopCount).toBeGreaterThan(0);
    await expect(engine.load('2026-12-15', noProgress)).rejects.toMatchObject({
      kind: 'consistency',
    });
  });

  it('does not keep meta/trails after a failed check', async () => {
    const { engine } = await setup((m) => ({ ...m, numbering: '0123456789abcdef' }));
    await engine.load('2026-12-15', noProgress).catch(() => undefined);
    expect(() => engine.state).toThrow();
  });
});

describe('DataEngine.rideShapes', () => {
  /** A shapes file with a bent polyline for every stop pair of the first day's pattern 0. */
  async function withShapes(m: Manifest, files: Map<string, Uint8Array>, numbering?: string) {
    const sample = await sampleDataset();
    const tt = sample.days[0];
    if (!tt) throw new Error('no day');
    const stops = [...tt.patternStops.subarray(tt.patternStopStart[0], tt.patternStopStart[1])];
    const qLat = sample.meta.stops.map((s) => quantize(s.lat));
    const qLon = sample.meta.stops.map((s) => quantize(s.lon));
    const pairs = stops.slice(1).map((b, i) => {
      const a = stops[i] ?? 0;
      const la = qLat[a] ?? 0;
      const lb = qLat[b] ?? 0;
      const oa = qLon[a] ?? 0;
      const ob = qLon[b] ?? 0;
      return {
        a,
        b,
        lat: [la, Math.round((la + lb) / 2) + 100, lb],
        lon: [oa, Math.round((oa + ob) / 2), ob],
      };
    });
    const bytes = await gzip(encodeShapes(numbering ?? m.numbering, qLat, qLon, pairs));
    files.set(SHAPES_FILE_NAME, bytes);
    return { ...m, shapes: await describeFile(SHAPES_FILE_NAME, bytes) };
  }

  it('downloads the shapes on the first call only, never while loading', async () => {
    const { net, engine, sample } = await setup();
    const files = new Map(sample.files);
    const manifest = await withShapes(structuredClone(sample.manifest), files);
    const fetchNet = fakeFetch(files);
    const e = new DataEngine({
      manifestUrl: MANIFEST_URL,
      manifest,
      verifyHashes: true,
      fetch: fetchNet.fn,
    });
    await e.load('2026-12-15', noProgress);
    expect(fetchNet.requested).not.toContain(SHAPES_FILE_NAME);
    const n =
      (sample.days[0]?.patternStopStart[1] ?? 0) - (sample.days[0]?.patternStopStart[0] ?? 0);
    const ride = { pattern: 0, fromPos: 0, toPos: n - 1 };
    const [shape] = await e.rideShapes('2026-12-15', [ride]);
    expect(shape).toMatchObject({ shaped: n - 1, straight: 0 });
    expect(shape?.line.length).toBe(2 * (2 * (n - 1) + 1));
    await e.rideShapes('2026-12-15', [ride, { pattern: 0, fromPos: 1, toPos: n - 1 }]);
    expect(fetchNet.requested.filter((p) => p === SHAPES_FILE_NAME)).toHaveLength(1);
    // Another day's pattern ids mean nothing here; a bad position neither.
    expect(await e.rideShapes('2026-12-16', [ride])).toEqual([null]);
    expect(await e.rideShapes('2026-12-15', [{ pattern: 0, fromPos: 0, toPos: n }])).toEqual([
      null,
    ]);
    // Without shapes in the manifest: straight lines, nothing fetched.
    await engine.load('2026-12-15', noProgress);
    const [straight] = await engine.rideShapes('2026-12-15', [ride]);
    expect(straight).toMatchObject({ shaped: 0, straight: n - 1 });
    expect(net.requested).not.toContain(SHAPES_FILE_NAME);
  });

  it('refuses shapes from another build (numbering)', async () => {
    const sample = await sampleDataset();
    const files = new Map(sample.files);
    const manifest = await withShapes(structuredClone(sample.manifest), files, 'ffffffffffffffff');
    const e = new DataEngine({
      manifestUrl: MANIFEST_URL,
      manifest,
      verifyHashes: true,
      fetch: fakeFetch(files).fn,
    });
    await e.load('2026-12-15', noProgress);
    await expect(e.rideShapes('2026-12-15', [])).rejects.toMatchObject({ kind: 'consistency' });
  });
});

describe('fetchManifest', () => {
  it('fresh: bypasses caches with no-store and a cache-busting query', async () => {
    const sample = await sampleDataset();
    const seen: { url: string; cache: RequestCache | undefined }[] = [];
    const fn = ((input: string, init?: RequestInit) => {
      seen.push({ url: input, cache: init?.cache });
      return Promise.resolve(new Response(encodeManifest(sample.manifest) as BodyInit));
    }) as typeof fetch;
    await fetchManifest(MANIFEST_URL, fn);
    await fetchManifest(MANIFEST_URL, fn, true);
    expect(seen[0]).toEqual({ url: MANIFEST_URL, cache: 'no-cache' });
    expect(seen[1]?.cache).toBe('no-store');
    expect(seen[1]?.url).toMatch(/manifest\.json\?fresh=\d+$/);
  });

  it('parses a manifest', async () => {
    const sample = await sampleDataset();
    const net = fakeFetch(new Map([['manifest.json', encodeManifest(sample.manifest)]]));
    expect(await fetchManifest(MANIFEST_URL, net.fn)).toEqual(sample.manifest);
  });

  it('refuses a manifest with another version', async () => {
    const sample = await sampleDataset();
    const bad = new TextEncoder().encode(JSON.stringify({ ...sample.manifest, version: 99 }));
    const net = fakeFetch(new Map([['manifest.json', bad]]));
    const err = await fetchManifest(MANIFEST_URL, net.fn).catch((e: unknown) => e);
    expect(err).toMatchObject({ kind: 'format' });
    expect((err as Error).message).toContain('version');
  });

  it('reports a missing manifest as a network error', async () => {
    const net = fakeFetch(new Map());
    await expect(fetchManifest(MANIFEST_URL, net.fn)).rejects.toMatchObject({ kind: 'network' });
  });
});
