// Joining one relation's ways into continuous lines (TECH_DESIGN §5.2 "Piece").
//
// OSM doesn't guarantee that a relation's ways are ordered or oriented, or that they touch.
// joinWays() grows a line from the first unused way, attaching at either end any unused way
// whose start or end lies within `maxGapM` of that end (reversing it when needed). Gaps under
// maxGapM are bridged with a straight segment; larger gaps start a new line. When several ways
// could be attached, the one with the smallest gap wins (touching ways, gap < 1 m, all count
// as equal), then the one closest in member order to the way last attached at that end, since
// relation members are usually listed along the route. That keeps the main line going at a
// junction where a side branch starts at the same node.
//
// Each way is used once. The OSM reader drops a way listed twice in one relation (an
// out-and-back spur), so the spur ends up as a branch, i.e. its own line, instead of being
// walked twice.
import { fastMeters } from '@trail-transit/shared';

export type Line = { lat: number[]; lon: number[] };

/** Largest gap between two ways' ends that is bridged, meters (TECH_DESIGN §5.2). */
export const JOIN_GAP_M = 30;
/** Gaps under this count as touching. */
const TOUCH_M = 1;

export function lineLength(line: Line): number {
  let d = 0;
  for (let i = 1; i < line.lat.length; i++)
    d += fastMeters(line.lat[i - 1] ?? 0, line.lon[i - 1] ?? 0, line.lat[i] ?? 0, line.lon[i] ?? 0);
  return d;
}

type End = { lat: number; lon: number };
type Candidate = { way: number; reverse: boolean; gap: number };

export function joinWays(ways: readonly Line[], maxGapM = JOIN_GAP_M): Line[] {
  const usable = ways.filter((w) => w.lat.length >= 2);
  const used = new Uint8Array(usable.length);
  const startOf = (w: Line): End => ({ lat: w.lat[0] ?? 0, lon: w.lon[0] ?? 0 });
  const endOf = (w: Line): End => ({ lat: w.lat.at(-1) ?? 0, lon: w.lon.at(-1) ?? 0 });
  const dist = (p: End, q: End) => fastMeters(p.lat, p.lon, q.lat, q.lon);

  /** Best unused way to attach at point `p`; `reverse` means its end touches p. */
  const best = (p: End, near: number): Candidate | null => {
    let found: Candidate | null = null;
    let foundRank = Infinity;
    for (let j = 0; j < usable.length; j++) {
      if (used[j]) continue;
      const w = usable[j];
      if (!w) continue;
      const ds = dist(p, startOf(w));
      const de = dist(p, endOf(w));
      const reverse = de < ds;
      const gap = Math.min(ds, de);
      if (gap >= maxGapM) continue;
      // Rank: touching ways first by member order, then bridged ways by gap.
      const rank = gap < TOUCH_M ? Math.abs(j - near) / 1e6 : 1 + gap;
      if (rank < foundRank) {
        foundRank = rank;
        found = { way: j, reverse, gap };
      }
    }
    return found;
  };

  const lines: Line[] = [];
  for (let i = 0; i < usable.length; i++) {
    const first = usable[i];
    if (used[i] || !first) continue;
    used[i] = 1;
    // Build the head side reversed so both ends grow by appending.
    const tail: Line = { lat: [...first.lat], lon: [...first.lon] };
    const head: Line = { lat: [], lon: [] }; // points before `tail`, stored in reverse order
    let nearTail = i;
    let nearHead = i;
    for (;;) {
      const tailEnd: End = { lat: tail.lat.at(-1) ?? 0, lon: tail.lon.at(-1) ?? 0 };
      const c = best(tailEnd, nearTail);
      if (!c) break;
      used[c.way] = 1;
      nearTail = c.way;
      appendWay(tail, usable[c.way] as Line, c.reverse, c.gap < TOUCH_M);
    }
    for (;;) {
      const headEnd: End =
        head.lat.length > 0
          ? { lat: head.lat.at(-1) ?? 0, lon: head.lon.at(-1) ?? 0 }
          : { lat: tail.lat[0] ?? 0, lon: tail.lon[0] ?? 0 };
      const c = best(headEnd, nearHead);
      if (!c) break;
      used[c.way] = 1;
      nearHead = c.way;
      // Walking away from the head: a way whose end touches goes in reversed order.
      appendWay(head, usable[c.way] as Line, c.reverse, c.gap < TOUCH_M);
    }
    head.lat.reverse();
    head.lon.reverse();
    lines.push({ lat: [...head.lat, ...tail.lat], lon: [...head.lon, ...tail.lon] });
  }
  return lines;
}

/** Append way `w` (reversed if asked) to `line`, dropping its first point when it touches. */
function appendWay(line: Line, w: Line, reverse: boolean, touching: boolean): void {
  const n = w.lat.length;
  for (let k = touching ? 1 : 0; k < n; k++) {
    const idx = reverse ? n - 1 - k : k;
    line.lat.push(w.lat[idx] ?? 0);
    line.lon.push(w.lon[idx] ?? 0);
  }
}
