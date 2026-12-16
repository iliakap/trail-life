// The data worker: owns the DataEngine (and so the TimetableIndex) and answers WorkerRequests.
/// <reference lib="webworker" />
import { DataEngine, toErrorInfo } from '../loader/engine.ts';
import type { WorkerRequest, WorkerResponse } from '../protocol.ts';

let engine: DataEngine | undefined;
// Requests run one at a time, in order, so a date switch never races a running load.
let queue: Promise<void> = Promise.resolve();
// The newest load and search received. A queued request older than these is skipped (answered
// 'cancelled'), so a superseded date switch isn't downloaded and stale searches aren't run.
let newestLoad = 0;
let newestSearch = 0;

const post = (r: WorkerResponse) => {
  self.postMessage(r);
};

function superseded(req: WorkerRequest): boolean {
  if (req.type === 'load') return req.id < newestLoad;
  if (req.type === 'search') return req.id < newestSearch;
  return false;
}

async function handle(req: WorkerRequest): Promise<void> {
  if (req.type === 'init') {
    engine = new DataEngine({
      manifestUrl: req.manifestUrl,
      manifest: req.manifest,
      verifyHashes: req.verifyHashes,
    });
    return;
  }
  // Let messages that arrived while the previous request kept the worker busy be received
  // first (the queue runs on microtasks, which come before them), so `newest*` is current.
  await new Promise((resolve) => setTimeout(resolve, 0));
  if (superseded(req)) {
    post({
      type: 'error',
      id: req.id,
      error: { kind: 'cancelled', message: `${req.type} ${String(req.id)} superseded` },
    });
    return;
  }
  try {
    if (!engine) throw new Error('worker not initialised');
    if (req.type === 'load') {
      const summary = await engine.load(req.date, (progress) => {
        post({ type: 'progress', id: req.id, progress });
      });
      post({ type: 'loaded', id: req.id, summary });
    } else {
      post({ type: 'searchResult', id: req.id, result: engine.search(req.params) });
    }
  } catch (e) {
    post({ type: 'error', id: req.id, error: toErrorInfo(e) });
  }
}

self.onmessage = (ev: MessageEvent<WorkerRequest>) => {
  const req = ev.data;
  if (req.type === 'load') newestLoad = Math.max(newestLoad, req.id);
  if (req.type === 'search') newestSearch = Math.max(newestSearch, req.id);
  queue = queue.then(() => handle(req));
};
