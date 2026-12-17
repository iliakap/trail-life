// Main-thread side of the data worker: a promise API over the postMessage protocol.
import type { Manifest } from '@trail-transit/shared';
import type {
  LoadProgress,
  LoadSummary,
  RideRef,
  RideShape,
  SearchParams,
  SearchResult,
  SectionGeometry,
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

/** True for the rejection of a request a newer one replaced; callers just ignore it. */
export function isCancelled(e: unknown): boolean {
  return e instanceof WorkerError && e.info.kind === 'cancelled';
}

export type DataClient = {
  /**
   * Load (or switch to) a day. The first call also loads meta and trails. Rejects with a
   * 'cancelled' WorkerError when a newer load() replaces it before it starts.
   */
  load(date: string, onProgress?: (p: LoadProgress) => void): Promise<LoadSummary>;
  /**
   * Run a search in the worker. Rejects with a 'cancelled' WorkerError when a newer search()
   * replaces it before it starts.
   */
  search(params: SearchParams): Promise<SearchResult>;
  /** The map geometry of a section and the coordinates of some stops (detail view). */
  sectionGeometry(section: number, stops: readonly number[]): Promise<SectionGeometry>;
  /** Which of the OSM relation ids the loaded trails have (needs a loaded day). */
  knownRelations(ids: readonly number[]): Promise<number[]>;
  /**
   * The rides' lines along the route shapes (detail view). The first call downloads the shapes
   * file. Rejects when it can't be had (the caller keeps straight lines).
   */
  rideShapes(date: string, rides: readonly RideRef[]): Promise<(RideShape | null)[]>;
  dispose(): void;
};

type Pending = {
  resolve: (r: WorkerResponse) => void;
  reject: (e: WorkerError) => void;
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
  // Set once the worker has failed: every request, pending or new, rejects with it.
  let broken: WorkerError | undefined;

  const fail = (message: string, kind: WorkerErrorInfo['kind'] = 'unknown') => {
    broken ??= new WorkerError({ kind, message });
    for (const p of pending.values()) p.reject(broken);
    pending.clear();
  };
  worker.onerror = (ev: ErrorEvent) => {
    ev.preventDefault();
    fail(`The data worker failed: ${ev.message || 'unknown error'}`);
  };
  worker.onmessageerror = () => {
    fail('The data worker sent a message that could not be read');
  };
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
    return new Promise((resolve, reject) => {
      if (broken) {
        reject(broken);
        return;
      }
      pending.set(id, { resolve, reject, onProgress });
      send(make(id));
    });
  }

  const unexpected = (r: WorkerResponse) =>
    new WorkerError(r.type === 'error' ? r.error : { kind: 'unknown', message: 'bad reply' });

  return {
    async load(date, onProgress) {
      const r = await request((id) => ({ type: 'load', id, date }), onProgress);
      if (r.type === 'loaded') return r.summary;
      throw unexpected(r);
    },
    async search(params) {
      const r = await request((id) => ({ type: 'search', id, params }));
      if (r.type === 'searchResult') return r.result;
      throw unexpected(r);
    },
    async sectionGeometry(section, stops) {
      const r = await request((id) => ({
        type: 'sectionGeometry',
        id,
        section,
        stops: [...stops],
      }));
      if (r.type === 'sectionGeometry') return r.geometry;
      throw unexpected(r);
    },
    async knownRelations(ids) {
      const r = await request((id) => ({ type: 'knownRelations', id, ids: [...ids] }));
      if (r.type === 'knownRelations') return r.ids;
      throw unexpected(r);
    },
    async rideShapes(date, rides) {
      const r = await request((id) => ({
        type: 'rideShapes',
        id,
        date,
        rides: rides.map(({ pattern, fromPos, toPos }) => ({ pattern, fromPos, toPos })),
      }));
      if (r.type === 'rideShapes') return r.shapes;
      throw unexpected(r);
    },
    dispose() {
      worker.terminate();
      fail('The data worker was stopped', 'cancelled');
    },
  };
}
