// Read-only geometry for the detail view's map (runs in the worker; kept apart from the search).
import { type Meta, type Trails } from '@trail-transit/shared';
import type { SectionGeometry } from '../protocol.ts';

/**
 * The polyline of a section, from its first access point to its last, in walking direction
 * (reversed when the section runs backward along the piece), and the coordinates of `stops`.
 * A loop's seam section needs no special case: the piece's extended points already run on
 * across the point where the line starts, so the slice from `from.point` to `to.point` is the
 * whole stretch.
 */
export function sectionGeometry(
  trails: Trails,
  meta: Meta,
  sectionIndex: number,
  stops: readonly number[],
): SectionGeometry {
  const section = trails.sections[sectionIndex];
  if (!section) throw new Error(`no section ${String(sectionIndex)}`);
  const from = trails.accessPoints[section.from];
  const to = trails.accessPoints[section.to];
  const piece = from ? trails.pieces[from.piece] : undefined;
  if (!from || !to || !piece) throw new Error(`section ${String(sectionIndex)} is broken`);
  const { lat, lon, distM, climbFwdM, climbBwdM } = piece.points;
  const a = from.point;
  const b = to.point;
  const step = a <= b ? 1 : -1;
  const n = Math.abs(b - a) + 1;
  const line = new Float64Array(n * 2);
  const dist = new Float64Array(n);
  const elev = new Float64Array(n);
  // Height between two points of a piece, either way: e(j) − e(i) = climb(i→j) − climb(j→i),
  // and climb(i→j) = climbFwdM[j] − climbFwdM[i] (i < j), climb(j→i) = climbBwdM[i] − climbBwdM[j].
  // So climbFwdM + climbBwdM is the height up to a constant, whichever way the section runs.
  const height = (i: number) => (climbFwdM[i] ?? 0) + (climbBwdM[i] ?? 0);
  const d0 = distM[a] ?? 0;
  const h0 = height(a);
  for (let k = 0, i = a; k < n; k++, i += step) {
    line[2 * k] = lat[i] ?? NaN;
    line[2 * k + 1] = lon[i] ?? NaN;
    dist[k] = Math.abs((distM[i] ?? 0) - d0);
    elev[k] = height(i) - h0;
  }
  const out: SectionGeometry['stops'] = [];
  for (const stop of new Set(stops)) {
    const s = meta.stops[stop];
    if (s) out.push({ stop, lat: s.lat, lon: s.lon });
  }
  return { section: sectionIndex, line, distM: dist, elevM: elev, stops: out };
}
