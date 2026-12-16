// Downloads with deadlines, so a stalled server fails the attempt (and the caller retries)
// instead of hanging the build.
//
// - fetchStreaming(): for the big files (GTFS ~145 MB, OSM ~120 MB). The response headers must
//   arrive within `headersMs`, then every body chunk within `idleMs` of the previous one. There
//   is no limit on the whole download, which depends on the connection.
// - Small files (Geofabrik's .md5, SRTM tiles) use plain fetch with AbortSignal.timeout(),
//   which covers the headers and the body together.

/** Deadline for a server's response headers. */
export const HEADERS_TIMEOUT_MS = 60_000;
/** Longest pause between two body chunks of a download. */
export const IDLE_TIMEOUT_MS = 60_000;

export type StreamingResponse = {
  res: Response;
  /** The body, chunk by chunk; throws if a chunk takes longer than `idleMs`. */
  body: AsyncIterable<Uint8Array>;
};

/** GET `url`; throws on a non-2xx status or when the headers take longer than `headersMs`. */
export async function fetchStreaming(
  url: string,
  options: { headersMs?: number; idleMs?: number } = {},
): Promise<StreamingResponse> {
  const headersMs = options.headersMs ?? HEADERS_TIMEOUT_MS;
  const idleMs = options.idleMs ?? IDLE_TIMEOUT_MS;
  const ac = new AbortController();
  const abortAfter = (ms: number, what: string) =>
    setTimeout(() => {
      ac.abort(new Error(`${url}: ${what} within ${String(ms / 1000)} s`));
    }, ms);
  const headersTimer = abortAfter(headersMs, 'no response');
  let res: Response;
  try {
    res = await fetch(url, { signal: ac.signal });
  } finally {
    clearTimeout(headersTimer);
  }
  if (!res.ok || !res.body) {
    ac.abort();
    throw new Error(`${url}: HTTP ${String(res.status)} ${res.statusText}`);
  }
  const stream = res.body;
  async function* body(): AsyncGenerator<Uint8Array> {
    const reader = stream.getReader();
    let done = false;
    try {
      for (;;) {
        const timer = abortAfter(idleMs, 'no data');
        let chunk: Awaited<ReturnType<typeof reader.read>>;
        try {
          chunk = await reader.read();
        } finally {
          clearTimeout(timer);
        }
        if (chunk.done) {
          done = true;
          return;
        }
        yield chunk.value;
      }
    } finally {
      if (!done) await reader.cancel().catch(() => undefined);
    }
  }
  return { res, body: body() };
}
