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
  const { lat, lon } = piece.points;
  const a = from.point;
  const b = to.point;
  const step = a <= b ? 1 : -1;
  const n = Math.abs(b - a) + 1;
  const line = new Float64Array(n * 2);
  for (let k = 0, i = a; k < n; k++, i += step) {
    line[2 * k] = lat[i] ?? NaN;
    line[2 * k + 1] = lon[i] ?? NaN;
  }
  const out: SectionGeometry['stops'] = [];
  for (const stop of new Set(stops)) {
    const s = meta.stops[stop];
    if (s) out.push({ stop, lat: s.lat, lon: s.lon });
  }
  return { section: sectionIndex, line, stops: out };
}
