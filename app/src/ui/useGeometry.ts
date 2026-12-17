// Section geometry for the result thumbnails and the detail view, asked of the worker once per
// section and kept for the client's lifetime (the trails file doesn't change between days).
import { useEffect, useState } from 'react';
import type { SectionGeometry } from '../protocol.ts';
import type { DataClient } from '../worker/client.ts';

const cache = new WeakMap<DataClient, Map<number, Promise<SectionGeometry>>>();

/** The geometry of `section` (stops from `stops`), shared between callers. */
export function geometryOf(
  client: DataClient,
  section: number,
  stops: readonly number[] = [],
): Promise<SectionGeometry> {
  // A request with stops is the detail view's: it needs their coordinates, so it isn't shared.
  if (stops.length > 0) return client.sectionGeometry(section, stops);
  const byClient = cache.get(client) ?? new Map<number, Promise<SectionGeometry>>();
  cache.set(client, byClient);
  let p = byClient.get(section);
  if (!p) {
    p = client.sectionGeometry(section, []);
    // A failure isn't kept: the next card to mount asks again.
    void p.catch(() => {
      byClient.delete(section);
    });
    byClient.set(section, p);
  }
  return p;
}

/** The section's geometry once it has arrived (undefined until then, or when it fails). */
export function useSectionGeometry(
  client: DataClient | undefined,
  section: number,
): SectionGeometry | undefined {
  const [geo, setGeo] = useState<SectionGeometry | undefined>(undefined);
  useEffect(() => {
    if (!client) return;
    let cancelled = false;
    setGeo((g) => (g?.section === section ? g : undefined));
    geometryOf(client, section)
      .then((g) => {
        if (!cancelled) setGeo(g);
      })
      .catch(() => {
        // The thumbnail keeps its plain ground.
      });
    return () => {
      cancelled = true;
    };
  }, [client, section]);
  return geo?.section === section ? geo : undefined;
}
