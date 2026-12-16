// `trails.bin.gz`: trail pieces, access points and sections (DESIGN §5.2, step 3).
//
// ## Model
//
// - A *piece* is one continuous line built from one OSM `route=hiking` relation, sampled every
//   ~50 m. Each sample point has its distance along the piece and the cumulative climb in both
//   directions, so the length and climb between any two points is a subtraction:
//     forward  (i < j): length = distM[j] - distM[i], climb = climbFwdM[j] - climbFwdM[i]
//     backward (i > j): length = distM[i] - distM[j], climb = climbBwdM[j] - climbBwdM[i]
//   climbFwdM starts at 0 and never decreases; climbBwdM ends at 0 and never increases
//   (climbBwdM[i] = climb walking from the last point back to point i).
// - An *access point* is a point on a piece with the stops within walking reach of it
//   (DESIGN: 2 km walk = straight line × 1.3), nearest first. stops[0] is the stop a section's
//   walk figures refer to; the others are alternatives near the same point.
// - A *section* is a directed hike along one piece from one access point to another (both on the
//   same piece). Both directions are stored as separate sections because the climb differs.
//   Direction is implied: forward along the piece when from.point < to.point.
//   `minutes` = naismithMinutes(trailM + walkFromM + walkToM, climbM), rounded; walks to and
//   from the stops count as hiking (Q11). The search (DESIGN §6.1) uses
//   earliest[access[from].stops[0].stop] and latest[access[to].stops[0].stop].
//
// Stop numbers are the shared numbering (DESIGN §4); `stopCount` records its size so a
// mismatched trails file can be detected (must equal meta.stops.length).
//
// ## Binary layout (before gzip)
//
//   4 bytes   "TTRL"
//   then a stream of varints (bytes.ts: uint = LEB128, int = zigzag LEB128, string = UTF-8):
//   uint version (TRAILS_VERSION), uint flags (bit 0: sections carry natureShare),
//   uint stopCount
//   uint pieceCount, then per piece:
//     uint relationId, string name, string nameEn ("" = none), uint nameGenerated (0/1),
//     string colour, string network, uint pointCount,
//     then five columns of pointCount ints each, every one delta-coded from the previous value
//     (starting from 0): round(lat × 1e5), round(lon × 1e5), round(distM), round(climbFwdM),
//     round(climbBwdM)
//   uint accessPointCount, then per access point:
//     uint piece, uint point, uint stopCount, then per stop: uint stop, uint round(walkM)
//   uint sectionCount, then per section:
//     uint from, uint to, uint round(trailM), uint round(climbM), uint round(walkFromM),
//     uint round(walkToM), uint round(minutes), [uint round(natureShare × 100) if flag bit 0]
//
// Precision after a round trip: coordinates 1e-5° (about 1 m), meters and minutes whole.

import { ByteReader, ByteWriter } from './bytes.ts';

export const TRAILS_VERSION = 1;
const MAGIC = [0x54, 0x54, 0x52, 0x4c]; // "TTRL"
const FLAG_NATURE = 1;
const COORD_SCALE = 1e5;

// Build parameters from DESIGN §5.2, exported so the build and the app agree.
/** Spacing of the sampled points along a piece, meters. */
export const TRAIL_SAMPLE_STEP_M = 50;
/** Farthest walk between a stop and its access point, meters (walking distance, i.e. ×1.3). */
export const MAX_ACCESS_WALK_M = 2000;
/** Section trail length range, meters. */
export const MIN_SECTION_M = 3000;
export const MAX_SECTION_M = 25000;

/** Naismith's rule (DESIGN §6.5): 15 min per km (4 km/h) plus 1 min per 10 m of climb. */
export function naismithMinutes(distanceM: number, climbM: number): number {
  return (distanceM / 1000) * 15 + climbM / 10;
}

export type TrailPoints = {
  /** WGS84 degrees. */
  lat: Float64Array;
  lon: Float64Array;
  /** Distance along the piece from its first point, meters. Non-decreasing, starts at 0. */
  distM: Float64Array;
  /** Cumulative climb walking forward from the first point, meters. */
  climbFwdM: Float64Array;
  /** Cumulative climb walking backward from the last point to this one, meters. */
  climbBwdM: Float64Array;
};

export type TrailPiece = {
  /** OSM relation id. Several pieces can share one if the relation doesn't join up. */
  relationId: number;
  /** Display name: OSM `name` (usually Hebrew), or a generated one. Never empty. */
  name: string;
  /** English name (OSM `name:en`, or generated). */
  nameEn?: string;
  /** True when the name was generated (DESIGN §6.3); the UI must mark it as such. */
  nameGenerated: boolean;
  /** Trail-marking colour from `osmc:symbol` (e.g. "red"), "" if unknown. */
  colour: string;
  /** OSM `network` tag (e.g. "lwn", "rwn", "nwn"), "" if none. */
  network: string;
  points: TrailPoints;
};

export type AccessStop = {
  /** Stop number (shared numbering). */
  stop: number;
  /** Walking distance between the stop and the access point, meters (straight line × 1.3). */
  walkM: number;
};

export type AccessPoint = {
  /** Index into Trails.pieces. */
  piece: number;
  /** Index into that piece's points. */
  point: number;
  /** Non-empty, sorted by walkM ascending. */
  stops: AccessStop[];
};

export type Section = {
  /** Index into Trails.accessPoints: where the hike starts. */
  from: number;
  /** Index into Trails.accessPoints: where the hike ends. Same piece as `from`. */
  to: number;
  /** Trail length between the access points, meters. */
  trailM: number;
  /** Climb along the trail in this direction, meters. */
  climbM: number;
  /** Walk from accessPoints[from].stops[0] to the trail, meters. */
  walkFromM: number;
  /** Walk from the trail to accessPoints[to].stops[0], meters. */
  walkToM: number;
  /** naismithMinutes(trailM + walkFromM + walkToM, climbM), rounded. */
  minutes: number;
  /** Share of trail length outside built-up land, 0..1 (DESIGN §6.4). Not built in the MVP. */
  natureShare?: number;
};

export type Trails = {
  /** Size of the shared stop numbering this file was built against. */
  stopCount: number;
  pieces: TrailPiece[];
  accessPoints: AccessPoint[];
  sections: Section[];
};

/**
 * Serialize trails (not gzipped). Values are rounded as described above; whether a file has
 * natureShare is decided by the first section (all sections must then have it).
 */
export function encodeTrails(trails: Trails): Uint8Array {
  const w = new ByteWriter();
  w.bytes(Uint8Array.from(MAGIC));
  w.uint(TRAILS_VERSION);
  const withNature = trails.sections[0]?.natureShare !== undefined;
  w.uint(withNature ? FLAG_NATURE : 0);
  w.uint(trails.stopCount);

  w.uint(trails.pieces.length);
  for (const piece of trails.pieces) {
    w.uint(piece.relationId);
    w.string(piece.name);
    w.string(piece.nameEn ?? '');
    w.uint(piece.nameGenerated ? 1 : 0);
    w.string(piece.colour);
    w.string(piece.network);
    const { lat, lon, distM, climbFwdM, climbBwdM } = piece.points;
    const n = lat.length;
    if (lon.length !== n || distM.length !== n || climbFwdM.length !== n || climbBwdM.length !== n)
      throw new Error(
        `trails: piece ${String(piece.relationId)} has point arrays of different lengths`,
      );
    w.uint(n);
    for (const [col, scale] of [
      [lat, COORD_SCALE],
      [lon, COORD_SCALE],
      [distM, 1],
      [climbFwdM, 1],
      [climbBwdM, 1],
    ] as const) {
      let prev = 0;
      for (const v of col) {
        const q = Math.round(v * scale);
        w.int(q - prev);
        prev = q;
      }
    }
  }

  w.uint(trails.accessPoints.length);
  for (const a of trails.accessPoints) {
    w.uint(a.piece);
    w.uint(a.point);
    w.uint(a.stops.length);
    for (const s of a.stops) {
      w.uint(s.stop);
      w.uint(Math.round(s.walkM));
    }
  }

  w.uint(trails.sections.length);
  for (const s of trails.sections) {
    w.uint(s.from);
    w.uint(s.to);
    w.uint(Math.round(s.trailM));
    w.uint(Math.round(s.climbM));
    w.uint(Math.round(s.walkFromM));
    w.uint(Math.round(s.walkToM));
    w.uint(Math.round(s.minutes));
    if (withNature) {
      if (s.natureShare === undefined)
        throw new Error('trails: natureShare missing on some sections');
      w.uint(Math.round(s.natureShare * 100));
    }
  }
  return w.finish();
}

/** Parse trails bytes (already gunzipped). Throws on a wrong magic/version or truncation. */
export function decodeTrails(bytes: Uint8Array): Trails {
  for (let i = 0; i < MAGIC.length; i++)
    if (bytes[i] !== MAGIC[i]) throw new Error('trails: not a trails file');
  const r = new ByteReader(bytes.subarray(MAGIC.length));
  const version = r.uint();
  if (version !== TRAILS_VERSION)
    throw new Error(`trails: version ${String(version)}, expected ${String(TRAILS_VERSION)}`);
  const flags = r.uint();
  const stopCount = r.uint();

  const pieces: TrailPiece[] = [];
  for (let i = 0, n = r.uint(); i < n; i++) {
    const relationId = r.uint();
    const name = r.string();
    const nameEn = r.string();
    const nameGenerated = r.uint() === 1;
    const colour = r.string();
    const network = r.string();
    const count = r.uint();
    const column = (scale: number) => {
      const out = new Float64Array(count);
      let q = 0;
      for (let j = 0; j < count; j++) {
        q += r.int();
        out[j] = q / scale;
      }
      return out;
    };
    const points: TrailPoints = {
      lat: column(COORD_SCALE),
      lon: column(COORD_SCALE),
      distM: column(1),
      climbFwdM: column(1),
      climbBwdM: column(1),
    };
    const piece: TrailPiece = { relationId, name, nameGenerated, colour, network, points };
    pieces.push(nameEn === '' ? piece : { ...piece, nameEn });
  }

  const accessPoints: AccessPoint[] = [];
  for (let i = 0, n = r.uint(); i < n; i++) {
    const piece = r.uint();
    const point = r.uint();
    const stops: AccessStop[] = [];
    for (let j = 0, m = r.uint(); j < m; j++) stops.push({ stop: r.uint(), walkM: r.uint() });
    accessPoints.push({ piece, point, stops });
  }

  const sections: Section[] = [];
  for (let i = 0, n = r.uint(); i < n; i++) {
    const s: Section = {
      from: r.uint(),
      to: r.uint(),
      trailM: r.uint(),
      climbM: r.uint(),
      walkFromM: r.uint(),
      walkToM: r.uint(),
      minutes: r.uint(),
    };
    sections.push((flags & FLAG_NATURE) !== 0 ? { ...s, natureShare: r.uint() / 100 } : s);
  }
  if (!r.done) throw new Error('trails: trailing bytes');
  return { stopCount, pieces, accessPoints, sections };
}

/**
 * Check the invariants above. Returns a list of problems (empty when fine). `toleranceM` allows
 * for rounding when comparing stored lengths/climbs with the point arrays.
 */
export function checkTrails(trails: Trails, maxProblems = 20, toleranceM = 2): string[] {
  const problems: string[] = [];
  const add = (msg: string) => {
    if (problems.length < maxProblems) problems.push(msg);
  };
  trails.pieces.forEach((piece, i) => {
    const { lat, distM, climbFwdM, climbBwdM } = piece.points;
    const n = lat.length;
    if (piece.name.trim() === '') add(`piece ${String(i)}: empty name`);
    if (n < 2) add(`piece ${String(i)}: fewer than 2 points`);
    if (distM[0] !== 0 || climbFwdM[0] !== 0 || climbBwdM[n - 1] !== 0)
      add(`piece ${String(i)}: distM/climbFwdM must start at 0 and climbBwdM end at 0`);
    for (let j = 1; j < n; j++) {
      if ((distM[j] ?? 0) < (distM[j - 1] ?? 0))
        add(`piece ${String(i)}: distM decreases at ${String(j)}`);
      if ((climbFwdM[j] ?? 0) < (climbFwdM[j - 1] ?? 0))
        add(`piece ${String(i)}: climbFwdM decreases at ${String(j)}`);
      if ((climbBwdM[j] ?? 0) > (climbBwdM[j - 1] ?? 0))
        add(`piece ${String(i)}: climbBwdM increases at ${String(j)}`);
    }
  });
  trails.accessPoints.forEach((a, i) => {
    const piece = trails.pieces[a.piece];
    if (!piece) {
      add(`access point ${String(i)}: no piece ${String(a.piece)}`);
      return;
    }
    if (a.point >= piece.points.lat.length)
      add(`access point ${String(i)}: no point ${String(a.point)}`);
    if (a.stops.length === 0) add(`access point ${String(i)}: no stops`);
    a.stops.forEach((s, j) => {
      if (s.stop >= trails.stopCount)
        add(`access point ${String(i)}: stop ${String(s.stop)} out of range`);
      if (j > 0 && s.walkM < (a.stops[j - 1]?.walkM ?? 0))
        add(`access point ${String(i)}: stops not sorted`);
    });
  });
  trails.sections.forEach((s, i) => {
    const from = trails.accessPoints[s.from];
    const to = trails.accessPoints[s.to];
    if (!from || !to) {
      add(`section ${String(i)}: bad access point`);
      return;
    }
    if (from.piece !== to.piece) {
      add(`section ${String(i)}: access points on different pieces`);
      return;
    }
    if (from.point === to.point) {
      add(`section ${String(i)}: starts where it ends`);
      return;
    }
    const pts = trails.pieces[from.piece]?.points;
    if (!pts) return;
    const at = (a: Float64Array, k: number) => a[k] ?? NaN;
    const fwd = from.point < to.point;
    const trailM = Math.abs(at(pts.distM, to.point) - at(pts.distM, from.point));
    const climbM = fwd
      ? at(pts.climbFwdM, to.point) - at(pts.climbFwdM, from.point)
      : at(pts.climbBwdM, to.point) - at(pts.climbBwdM, from.point);
    if (Math.abs(trailM - s.trailM) > toleranceM)
      add(`section ${String(i)}: trailM disagrees with the points`);
    if (Math.abs(climbM - s.climbM) > toleranceM)
      add(`section ${String(i)}: climbM disagrees with the points`);
    if (Math.abs((from.stops[0]?.walkM ?? NaN) - s.walkFromM) > toleranceM)
      add(`section ${String(i)}: walkFromM != access stop walk`);
    if (Math.abs((to.stops[0]?.walkM ?? NaN) - s.walkToM) > toleranceM)
      add(`section ${String(i)}: walkToM != access stop walk`);
    const minutes = naismithMinutes(s.trailM + s.walkFromM + s.walkToM, s.climbM);
    if (Math.abs(minutes - s.minutes) > 1)
      add(`section ${String(i)}: minutes disagree with Naismith`);
    if (s.natureShare !== undefined && !(s.natureShare >= 0 && s.natureShare <= 1))
      add(`section ${String(i)}: natureShare out of 0..1`);
  });
  return problems;
}
