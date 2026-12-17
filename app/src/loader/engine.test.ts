import {
  buildIndex,
  encodeManifest,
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
  const timings = { raptor: 0, choose: 0, sections: 0, results: 0, total: 0 };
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

describe('fetchManifest', () => {
  it('fresh: bypasses caches with no-store and a cache-busting query', async () => {
    const sample = await sampleDataset();
    const seen: { url: string; cache: RequestCache | undefined }[] = [];
    const fn = ((input: string | URL | Request, init?: RequestInit) => {
      seen.push({ url: String(input), cache: init?.cache });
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
