import { describe, expect, it } from 'vitest';
import { dataFileUrl } from '../loader/urls.ts';
import { manifestDataUrls, matchesRequestedVersion, staleUrls } from './data-cache.ts';

const MANIFEST_URL = 'https://x.test/trail-life/data/manifest.json';
const file = (path: string, sha: string) => ({
  path,
  sha256: sha.repeat(64).slice(0, 64),
  bytes: 1,
});

const day1 = { date: '2026-12-15', file: file('tt-20261215.bin.gz', 'c') };
const day2 = { date: '2026-12-16', file: file('tt-20261216.bin.gz', 'd') };
const manifest = {
  meta: file('meta.json.gz', 'a'),
  trails: file('trails.bin.gz', 'b'),
  shapes: file('shapes.bin.gz', 'e'),
  days: [day1, day2],
};

describe('dataFileUrl', () => {
  it('is relative to the manifest and carries the content version', () => {
    expect(dataFileUrl(MANIFEST_URL, manifest.meta)).toBe(
      'https://x.test/trail-life/data/meta.json.gz?v=aaaaaaaaaaaaaaaa',
    );
  });
});

describe('manifestDataUrls', () => {
  it('lists meta, trails, shapes and every day', () => {
    const urls = manifestDataUrls(MANIFEST_URL, manifest);
    expect(urls.size).toBe(5);
    // Shapes are fetched lazily, but once cached they must survive a fresh manifest's prune.
    expect(urls.has(dataFileUrl(MANIFEST_URL, manifest.shapes))).toBe(true);
    expect(urls.has(dataFileUrl(MANIFEST_URL, day2.file))).toBe(true);
  });

  it('works without trails and rejects other JSON', () => {
    const noTrails = { meta: manifest.meta, days: manifest.days };
    expect(manifestDataUrls(MANIFEST_URL, noTrails).size).toBe(3);
    expect(() => manifestDataUrls(MANIFEST_URL, { hello: 1 })).toThrow();
    expect(() => manifestDataUrls(MANIFEST_URL, null)).toThrow();
  });
});

describe('staleUrls', () => {
  it('drops a day that left the manifest and a file whose content changed', () => {
    const valid = manifestDataUrls(MANIFEST_URL, manifest);
    const oldDay = 'https://x.test/trail-life/data/tt-20261214.bin.gz?v=1111111111111111';
    const oldMeta = 'https://x.test/trail-life/data/meta.json.gz?v=2222222222222222';
    const kept = dataFileUrl(MANIFEST_URL, day1.file);
    expect(staleUrls([oldDay, oldMeta, kept], valid)).toEqual([oldDay, oldMeta]);
  });
});

describe('matchesRequestedVersion', () => {
  const bytes = new TextEncoder().encode('hello');
  // sha256("hello") = 2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824
  it('accepts the bytes the ?v= names', async () => {
    const url = 'https://x.test/data/a.bin.gz?v=2cf24dba5fb0a30e';
    expect(await matchesRequestedVersion(url, bytes)).toBe(true);
  });

  it('rejects other bytes under that URL (a stale manifest, new file) and URLs without ?v=', async () => {
    const url = 'https://x.test/data/a.bin.gz?v=2cf24dba5fb0a30e';
    expect(await matchesRequestedVersion(url, new TextEncoder().encode('newer'))).toBe(false);
    expect(await matchesRequestedVersion('https://x.test/data/a.bin.gz', bytes)).toBe(false);
  });
});
