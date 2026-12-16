// RAPTOR (Delling, Pajor, Werneck 2012) over the one-day timetable.
// forward():  earliest arrival at every stop, leaving the given access stops at given times.
// backward(): latest departure from every stop that still reaches the egress stops in time.
import { NO_DROPOFF, NO_PICKUP, type Timetable } from "./format.ts";

export const UNREACHED_FWD = 0x7fffffff;
export const UNREACHED_BWD = -0x7fffffff;
const TRANSFER_SLACK = 2; // minutes needed to change vehicles
const FOOTPATH_RADIUS_M = 500;
const WALK_M_PER_MIN = 75; // ~4.5 km/h straight-line, detour applied below
const DETOUR = 1.3;

export function metres(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const kx = 111320 * Math.cos(((lat1 + lat2) / 2) * (Math.PI / 180));
  const dx = (lon2 - lon1) * kx, dy = (lat2 - lat1) * 110540;
  return Math.sqrt(dx * dx + dy * dy);
}
export const walkMinutes = (m: number) => Math.ceil((m * DETOUR) / WALK_M_PER_MIN);

export type Index = {
  tt: Timetable;
  // stop s is served by (pattern, position) pairs at stopPat[stopPatStart[s] .. stopPatStart[s+1]]
  stopPatStart: Uint32Array;
  stopPatPattern: Uint32Array;
  stopPatPos: Uint32Array;
  // walking transfers between nearby stops
  footStart: Uint32Array;
  footTo: Uint32Array;
  footMin: Uint16Array;
  grid: Map<number, number[]>;
};

const CELL = 0.005; // ~500 m
const cellKey = (lat: number, lon: number) => Math.floor(lat / CELL) * 100000 + Math.floor(lon / CELL);

export function buildIndex(tt: Timetable): Index {
  const S = tt.stopCount, P = tt.patternStopStart.length - 1;
  const count = new Uint32Array(S + 1);
  for (let i = 0; i < tt.patternStops.length; i++) count[tt.patternStops[i] + 1]++;
  for (let s = 0; s < S; s++) count[s + 1] += count[s];
  const stopPatStart = count.slice();
  const fill = count.slice(0, S);
  const stopPatPattern = new Uint32Array(tt.patternStops.length);
  const stopPatPos = new Uint32Array(tt.patternStops.length);
  for (let p = 0; p < P; p++) {
    for (let i = tt.patternStopStart[p], pos = 0; i < tt.patternStopStart[p + 1]; i++, pos++) {
      const k = fill[tt.patternStops[i]]++;
      stopPatPattern[k] = p;
      stopPatPos[k] = pos;
    }
  }

  const grid = new Map<number, number[]>();
  for (let s = 0; s < S; s++) {
    const k = cellKey(tt.stopLat[s], tt.stopLon[s]);
    (grid.get(k) ?? grid.set(k, []).get(k)!).push(s);
  }
  const footStart = new Uint32Array(S + 1);
  const to: number[] = [], mins: number[] = [];
  for (let s = 0; s < S; s++) {
    footStart[s] = to.length;
    for (const q of nearby(grid, tt, tt.stopLat[s], tt.stopLon[s], FOOTPATH_RADIUS_M)) {
      if (q.stop !== s) {
        to.push(q.stop);
        mins.push(walkMinutes(q.metres));
      }
    }
  }
  footStart[S] = to.length;
  return { tt, stopPatStart, stopPatPattern, stopPatPos, footStart, footTo: Uint32Array.from(to), footMin: Uint16Array.from(mins), grid };
}

function nearby(grid: Map<number, number[]>, tt: Timetable, lat: number, lon: number, radius: number) {
  const out: { stop: number; metres: number }[] = [];
  const r = Math.ceil(radius / 500);
  const cy = Math.floor(lat / CELL), cx = Math.floor(lon / CELL);
  for (let dy = -r; dy <= r; dy++)
    for (let dx = -r; dx <= r; dx++)
      for (const s of grid.get((cy + dy) * 100000 + cx + dx) ?? []) {
        const m = metres(lat, lon, tt.stopLat[s], tt.stopLon[s]);
        if (m <= radius) out.push({ stop: s, metres: m });
      }
  return out;
}

export function stopsNear(ix: Index, lat: number, lon: number, radius: number) {
  return nearby(ix.grid, ix.tt, lat, lon, radius).map((n) => ({ stop: n.stop, minutes: walkMinutes(n.metres) }));
}

// How a stop got its label in a round, for rebuilding the journey.
export type Leg =
  | { kind: "ride"; pattern: number; trip: number; fromPos: number; toPos: number }
  | { kind: "walk"; from: number; minutes: number }
  | { kind: "access"; minutes: number };

export type Result = {
  best: Int32Array; // earliest arrival (forward) / latest departure (backward), per stop
  rounds: Int32Array[]; // label per round
  // per round, per stop: parent encoding [kind, a, b, c] (kind 0 none, 1 ride, 2 walk, 3 access)
  parents: Int32Array[];
};

const tripTime = (tt: Timetable, trip: number, pos: number) => tt.times[tt.tripTimeStart[trip] + pos];

export function forward(ix: Index, access: { stop: number; time: number }[], maxRides = 4): Result {
  const { tt } = ix;
  const S = tt.stopCount, P = tt.patternStopStart.length - 1;
  const best = new Int32Array(S).fill(UNREACHED_FWD);
  const rounds: Int32Array[] = [];
  const parents: Int32Array[] = [];
  let label = new Int32Array(S).fill(UNREACHED_FWD);
  let parent = new Int32Array(S * 4);
  let marked: number[] = [];
  const isMarked = new Uint8Array(S);
  for (const a of access) {
    if (a.time < label[a.stop]) {
      label[a.stop] = best[a.stop] = a.time;
      parent.set([3, a.time, 0, 0], a.stop * 4);
      if (!isMarked[a.stop]) marked.push(a.stop), (isMarked[a.stop] = 1);
    }
  }
  rounds.push(label);
  parents.push(parent);
  const queuePos = new Int32Array(P).fill(-1);

  for (let k = 1; k <= maxRides && marked.length > 0; k++) {
    const prev = label;
    label = prev.slice();
    parent = new Int32Array(S * 4);
    const queue: number[] = [];
    for (const s of marked) {
      isMarked[s] = 0;
      for (let i = ix.stopPatStart[s]; i < ix.stopPatStart[s + 1]; i++) {
        const p = ix.stopPatPattern[i], pos = ix.stopPatPos[i];
        if (queuePos[p] === -1) queue.push(p), (queuePos[p] = pos);
        else if (pos < queuePos[p]) queuePos[p] = pos;
      }
    }
    const newly: number[] = [];
    const slack = k === 1 ? 0 : TRANSFER_SLACK;
    for (const p of queue) {
      const base = tt.patternStopStart[p], n = tt.patternStopStart[p + 1] - base;
      const t0 = tt.patternTripStart[p], t1 = tt.patternTripStart[p + 1];
      let trip = -1, boardPos = -1;
      for (let pos = queuePos[p]; pos < n; pos++) {
        const s = tt.patternStops[base + pos], flags = tt.patternStopFlags[base + pos];
        if (trip >= 0 && !(flags & NO_DROPOFF)) {
          const t = tripTime(tt, trip, pos);
          if (t < best[s]) {
            label[s] = best[s] = t;
            parent.set([1, p, trip, boardPos * 65536 + pos], s * 4);
            if (!isMarked[s]) newly.push(s), (isMarked[s] = 1);
          }
        }
        if (prev[s] !== UNREACHED_FWD && !(flags & NO_PICKUP)) {
          const need = prev[s] + slack;
          if (trip === -1 || need <= tripTime(tt, trip, pos)) {
            // earliest trip departing at or after `need` (trips are FIFO, so binary search)
            let lo = t0, hi = trip === -1 ? t1 : trip;
            while (lo < hi) {
              const mid = (lo + hi) >> 1;
              if (tripTime(tt, mid, pos) >= need) hi = mid;
              else lo = mid + 1;
            }
            if (lo < (trip === -1 ? t1 : trip)) (trip = lo), (boardPos = pos);
          }
        }
      }
      queuePos[p] = -1;
    }
    // one walking transfer after riding
    const afterWalk: number[] = [];
    for (const s of newly) {
      for (let i = ix.footStart[s]; i < ix.footStart[s + 1]; i++) {
        const q = ix.footTo[i], t = label[s] + ix.footMin[i];
        if (t < best[q]) {
          label[q] = best[q] = t;
          parent.set([2, s, ix.footMin[i], 0], q * 4);
          if (!isMarked[q]) afterWalk.push(q), (isMarked[q] = 1);
        }
      }
    }
    marked = newly.concat(afterWalk);
    rounds.push(label);
    parents.push(parent);
  }
  for (const s of marked) isMarked[s] = 0;
  return { best, rounds, parents };
}

export function backward(ix: Index, egress: { stop: number; time: number }[], maxRides = 4): Result {
  const { tt } = ix;
  const S = tt.stopCount, P = tt.patternStopStart.length - 1;
  const best = new Int32Array(S).fill(UNREACHED_BWD);
  const rounds: Int32Array[] = [];
  const parents: Int32Array[] = [];
  let label = new Int32Array(S).fill(UNREACHED_BWD);
  let parent = new Int32Array(S * 4);
  let marked: number[] = [];
  const isMarked = new Uint8Array(S);
  for (const e of egress) {
    if (e.time > label[e.stop]) {
      label[e.stop] = best[e.stop] = e.time;
      parent.set([3, e.time, 0, 0], e.stop * 4);
      if (!isMarked[e.stop]) marked.push(e.stop), (isMarked[e.stop] = 1);
    }
  }
  rounds.push(label);
  parents.push(parent);
  const queuePos = new Int32Array(P).fill(-1);

  for (let k = 1; k <= maxRides && marked.length > 0; k++) {
    const prev = label;
    label = prev.slice();
    parent = new Int32Array(S * 4);
    const queue: number[] = [];
    for (const s of marked) {
      isMarked[s] = 0;
      for (let i = ix.stopPatStart[s]; i < ix.stopPatStart[s + 1]; i++) {
        const p = ix.stopPatPattern[i], pos = ix.stopPatPos[i];
        if (queuePos[p] === -1) queue.push(p), (queuePos[p] = pos);
        else if (pos > queuePos[p]) queuePos[p] = pos;
      }
    }
    const newly: number[] = [];
    const slack = k === 1 ? 0 : TRANSFER_SLACK;
    for (const p of queue) {
      const base = tt.patternStopStart[p];
      const t0 = tt.patternTripStart[p], t1 = tt.patternTripStart[p + 1];
      let trip = -1, alightPos = -1;
      for (let pos = queuePos[p]; pos >= 0; pos--) {
        const s = tt.patternStops[base + pos], flags = tt.patternStopFlags[base + pos];
        if (trip >= 0 && !(flags & NO_PICKUP)) {
          const t = tripTime(tt, trip, pos);
          if (t > best[s]) {
            label[s] = best[s] = t;
            parent.set([1, p, trip, pos * 65536 + alightPos], s * 4);
            if (!isMarked[s]) newly.push(s), (isMarked[s] = 1);
          }
        }
        if (prev[s] !== UNREACHED_BWD && !(flags & NO_DROPOFF)) {
          const need = prev[s] - slack;
          if (trip === -1 || tripTime(tt, trip, pos) <= need) {
            // latest trip arriving at or before `need`
            let lo = trip === -1 ? t0 : trip + 1, hi = t1;
            while (lo < hi) {
              const mid = (lo + hi) >> 1;
              if (tripTime(tt, mid, pos) <= need) lo = mid + 1;
              else hi = mid;
            }
            const found = lo - 1;
            if (found >= (trip === -1 ? t0 : trip + 1)) (trip = found), (alightPos = pos);
          }
        }
      }
      queuePos[p] = -1;
    }
    const afterWalk: number[] = [];
    for (const s of newly) {
      for (let i = ix.footStart[s]; i < ix.footStart[s + 1]; i++) {
        const q = ix.footTo[i], t = label[s] - ix.footMin[i];
        if (t > best[q]) {
          label[q] = best[q] = t;
          parent.set([2, s, ix.footMin[i], 0], q * 4);
          if (!isMarked[q]) afterWalk.push(q), (isMarked[q] = 1);
        }
      }
    }
    marked = newly.concat(afterWalk);
    rounds.push(label);
    parents.push(parent);
  }
  for (const s of marked) isMarked[s] = 0;
  return { best, rounds, parents };
}

// Rebuild the legs that produced `best[stop]`, in travel order.
// Forward: legs from the access stop to `stop`. Backward: legs from `stop` to the egress stop.
export function journey(tt: Timetable, r: Result, stop: number, dir: "fwd" | "bwd"): Leg[] {
  let k = r.rounds.findIndex((l) => l[stop] === r.best[stop]);
  if (k < 0 || r.best[stop] === UNREACHED_FWD || r.best[stop] === UNREACHED_BWD) return [];
  const legs: Leg[] = [];
  let s = stop;
  while (k >= 0) {
    const p = r.parents[k].subarray(s * 4, s * 4 + 4);
    if (p[0] === 0) { k--; continue; } // label carried over from an earlier round
    if (p[0] === 3) { legs.push({ kind: "access", minutes: 0 }); break; }
    if (p[0] === 2) { legs.push({ kind: "walk", from: p[1], minutes: p[2] }); s = p[1]; continue; }
    const a = Math.floor(p[3] / 65536), b = p[3] % 65536;
    legs.push({ kind: "ride", pattern: p[1], trip: p[2], fromPos: a, toPos: b });
    s = tt.patternStops[tt.patternStopStart[p[1]] + (dir === "fwd" ? a : b)];
    k--;
  }
  return dir === "fwd" ? legs.reverse() : legs;
}
