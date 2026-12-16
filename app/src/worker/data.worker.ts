// The data worker: owns the DataEngine (and so the TimetableIndex) and answers WorkerRequests.
/// <reference lib="webworker" />
import { DataEngine, toErrorInfo } from '../loader/engine.ts';
import type { WorkerRequest, WorkerResponse } from '../protocol.ts';

let engine: DataEngine | undefined;
// Requests run one at a time, in order, so a date switch never races a running load.
let queue: Promise<void> = Promise.resolve();

const post = (r: WorkerResponse) => {
  self.postMessage(r);
};

async function handle(req: WorkerRequest): Promise<void> {
  if (req.type === 'init') {
    engine = new DataEngine({
      manifestUrl: req.manifestUrl,
      manifest: req.manifest,
      verifyHashes: req.verifyHashes,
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
  queue = queue.then(() => handle(ev.data));
};
