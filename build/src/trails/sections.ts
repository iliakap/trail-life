// Cutting sections between a piece's access points (TECH_DESIGN §5.2 "Section").
import { MAX_SECTION_M, MIN_SECTION_M, type Section } from '@trail-transit/shared';

/**
 * Every directed section between two of a piece's access points whose trail length is within
 * [minM, maxM], both directions. `accessPoints[k]` is the point index of the piece's k-th access
 * point (any order); `firstIndex` is the global index of accessPoints[0] in Trails.accessPoints.
 * Lengths and climbs come straight from the point columns, as checkTrails() expects.
 */
export function cutSections(
  points: {
    distM: ArrayLike<number>;
    climbFwdM: ArrayLike<number>;
    climbBwdM: ArrayLike<number>;
  },
  accessPoints: readonly number[],
  firstIndex: number,
  minM = MIN_SECTION_M,
  maxM = MAX_SECTION_M,
): Section[] {
  const at = (a: ArrayLike<number>, i: number) => a[i] ?? NaN;
  const order = accessPoints.map((point, k) => ({ point, global: firstIndex + k }));
  order.sort((a, b) => a.point - b.point);
  const out: Section[] = [];
  for (let i = 0; i < order.length; i++) {
    const a = order[i];
    if (!a) continue;
    for (let j = i + 1; j < order.length; j++) {
      const b = order[j];
      if (!b) continue;
      const trailM = at(points.distM, b.point) - at(points.distM, a.point);
      if (trailM < minM) continue;
      if (trailM > maxM) break;
      out.push({
        from: a.global,
        to: b.global,
        trailM,
        climbM: at(points.climbFwdM, b.point) - at(points.climbFwdM, a.point),
      });
      out.push({
        from: b.global,
        to: a.global,
        trailM,
        climbM: at(points.climbBwdM, a.point) - at(points.climbBwdM, b.point),
      });
    }
  }
  return out;
}
