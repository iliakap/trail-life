// Main-thread side of the data worker: a promise API over the postMessage protocol.
import type { Manifest } from '@trail-transit/shared';
import type {
  LoadProgress,
  LoadSummary,
  SearchParams,
  SearchResult,
  WorkerErrorInfo,
  WorkerRequest,
  WorkerResponse,
} from '../protocol.ts';

/** Rejection value of load() and search(). */
export class WorkerError extends Error {
  readonly info: WorkerErrorInfo;
  constructor(info: WorkerErrorInfo) {
    super(info.message);
    this.name = 'WorkerError';
    this.info = info;
  }
}

export type DataClient = {
  /** Load (or switch to) a day. The first call also loads meta and trails. */
  load(date: string, onProgress?: (p: LoadProgress) => void): Promise<LoadSummary>;
  /** Step 5: run a search in the worker. */
  search(params: SearchParams): Promise<SearchResult>;
  dispose(): void;
};

type Pending = {
  resolve: (r: WorkerResponse) => void;
  onProgress: ((p: LoadProgress) => void) | undefined;
};

/** Start the worker for `manifest`, which was fetched from `manifestUrl`. */
export function createDataClient(
  manifestUrl: string,
  manifest: Manifest,
  verifyHashes = true,
): DataClient {
  const worker = new Worker(new URL('./data.worker.ts', import.meta.url), { type: 'module' });
  const pending = new Map<number, Pending>();
  let nextId = 1;

  worker.onmessage = (ev: MessageEvent<WorkerResponse>) => {
    const msg = ev.data;
    const p = pending.get(msg.id);
    if (!p) return;
    if (msg.type === 'progress') {
      p.onProgress?.(msg.progress);
      return;
    }
    pending.delete(msg.id);
    p.resolve(msg);
  };
  const send = (req: WorkerRequest) => {
    worker.postMessage(req);
  };
  send({ type: 'init', manifestUrl, manifest, verifyHashes });

  function request(
    make: (id: number) => WorkerRequest,
    onProgress?: (p: LoadProgress) => void,
  ): Promise<WorkerResponse> {
    const id = nextId++;
    return new Promise((resolve) => {
      pending.set(id, { resolve, onProgress });
      send(make(id));
    });
  }

  return {
    async load(date, onProgress) {
      const r = await request((id) => ({ type: 'load', id, date }), onProgress);
      if (r.type === 'loaded') return r.summary;
      throw new WorkerError(
        r.type === 'error' ? r.error : { kind: 'unknown', message: 'bad reply' },
      );
    },
    async search(params) {
      const r = await request((id) => ({ type: 'search', id, params }));
      if (r.type === 'searchResult') return r.result;
      throw new WorkerError(
        r.type === 'error' ? r.error : { kind: 'unknown', message: 'bad reply' },
      );
    },
    dispose() {
      worker.terminate();
      pending.clear();
    },
  };
}
