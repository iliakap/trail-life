// `trails.bin.gz`: trail pieces, access points and sections (TECH_DESIGN §5.2, step 3).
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
// - *Names*: `name` is the OSM `name` tag (local language, usually Hebrew); `nameEn` is English
//   (OSM `name:en`), optional, and the UI falls back to `name` without it. Each has its own
//   flag, `nameGenerated` / `nameEnGenerated`, set when that name was made up by the build
//   (TECH_DESIGN §6.3) rather than taken from OSM; the UI must mark generated names. An unnamed
//   relation's pieces are named from the features along them (build/src/trails/names.ts):
//   "שביל אדום · נחל כזיב" / "Red trail · Nahal Kziv" (a stream or valley it runs along, else a
//   peak or viewpoint within 1 km), "שביל כחול ליד צור הדסה" / "Blue trail near Tzur Hadassah"
//   (the nearest settlement), else fallbackTrailName(): "שביל אדום #12" / "Red trail #12". Both
//   languages are made and both flagged as generated; every generated name starts with
//   fallbackTrailName(colour, "").
// - *natureShare* (optional, on every section or on none; the build sets it): the share of the
//   section's trail outside built-up land in OSM (TECH_DESIGN §6.4), in steps of 0.01. Measured on
//   the 50 m points, each standing for the stretch after it. The search leaves out sections
//   under 0.5 (search.ts MIN_NATURE_SHARE); files without it get a stop-density proxy there.
// - A closed *loop* (e.g. the Haifa Wadis Trail) is stored as a line that goes round once and
//   then repeats its start (up to MAX_SECTION_M, distances and climbs continuing), so that
//   sections can cross the point where the line happens to start. The *lap* ends at the first
//   point after point 0 with exactly point 0's coordinates (pieceLapPoint()); the loop's length
//   is distM[lap], not distM.at(-1) (pieceLengthM()). An access point on the repeated stretch
//   is a *twin* of the one a lap earlier: the same place on the ground, with the same stops.
// - An *access point* is a point on a piece with stops within walking reach of it
//   (MAX_ACCESS_WALK_M = 2 km walk = straight line × 1.3), at most MAX_STOPS_PER_ACCESS of them.
//   When more are in reach, the build keeps the nearest MAX_STOPS_PER_ACCESS / 2 (5) plus the
//   5 best served of the rest (most departures over the build's days), so a busy road or
//   station a little further away isn't crowded out by quiet stops next to the trail. The kept
//   stops are stored nearest first. Any of them can be used to start or end a hike there.
// - A *section* is a directed hike along one piece from one access point to another (both on the
//   same piece). Both directions are stored as separate sections because the climb differs.
//   Direction is implied: forward along the piece when from.point < to.point. A section stores
//   only the trail figures; the walks depend on which stop is used and are chosen at search
//   time by sectionTiming(), which also computes the hiking time (walks count as hiking, Q11).
//
// Stop numbers are the shared numbering (numbering.ts). `numbering` and `stopCount` must equal
// meta.numbering and meta.stops.length; the trail build takes both, and the stop coordinates,
// from the meta.json.gz of the same build run.
//
// ## Binary layout (before gzip)
//
//   4 bytes   "TTRL"
//   then a stream of varints (bytes.ts: uint = LEB128, int = zigzag LEB128, string = UTF-8):
//   uint version (TRAILS_VERSION), uint flags (bit 0: sections carry natureShare),
//   string numbering, uint stopCount
//   uint pieceCount, then per piece:
//     uint relationId, string name, string nameEn ("" = none),
//     uint nameFlags (bit 0 nameGenerated, bit 1 nameEnGenerated),
//     string colour, string network, uint pointCount,
//     then five columns of pointCount ints each, every one delta-coded from the previous value
//     (starting from 0): round(lat × 1e5), round(lon × 1e5), round(distM), round(climbFwdM),
//     round(climbBwdM)
//   uint accessPointCount, then per access point:
//     uint piece, uint point, uint stopCount, then per stop: uint stop, uint round(walkM)
//   uint sectionCount, then per section:
//     uint from, uint to, uint round(trailM), uint round(climbM),
//     [uint round(natureShare × 100) if flag bit 0]
//
// Precision after a round trip: coordinates 1e-5° (about 1 m), meters whole.

import { ByteReader, ByteWriter } from './bytes.ts';
import { NUMBERING_ID_PATTERN } from './numbering.ts';
import { UNREACHED_BACKWARD, UNREACHED_FORWARD } from './raptor.ts';

export const TRAILS_VERSION = 1;
const MAGIC = [0x54, 0x54, 0x52, 0x4c]; // "TTRL"
const FLAG_NATURE = 1;
const COORD_SCALE = 1e5;

// Build parameters from TECH_DESIGN §5.2, exported so the build and the app agree.
/** Spacing of the sampled points along a piece, meters. */
export const TRAIL_SAMPLE_STEP_M = 50;
/** Farthest walk between a stop and its access point, meters (walking distance, i.e. ×1.3). */
export const MAX_ACCESS_WALK_M = 2000;
/** Most stops kept per access point (the nearest half plus the best served; see Model above). */
export const MAX_STOPS_PER_ACCESS = 10;
/** Section trail length range, meters. */
export const MIN_SECTION_M = 3000;
export const MAX_SECTION_M = 25000;

/** Naismith's rule (TECH_DESIGN §6.5): 15 min per km (4 km/h) plus 1 min per 10 m of climb. */
export function naismithMinutes(distanceM: number, climbM: number): number {
  return (distanceM / 1000) * 15 + climbM / 10;
}

const HEBREW_COLOURS: Record<string, string> = {
  red: 'אדום',
  blue: 'כחול',
  green: 'ירוק',
  black: 'שחור',
  orange: 'כתום',
  purple: 'סגול',
  yellow: 'צהוב',
  white: 'לבן',
  brown: 'חום',
  gray: 'אפור',
  grey: 'אפור',
};

/**
 * The MVP name for an unnamed piece, "<Colour> trail #<ref>" in Hebrew and English, e.g.
 * { name: "שביל אדום #12", nameEn: "Red trail #12" }. Without a colour: "שביל #12" / "Trail #12";
 * without a ref the " #<ref>" part is left out. Both names are generated: set nameGenerated and
 * nameEnGenerated.
 */
export function fallbackTrailName(colour: string, ref: string): { name: string; nameEn: string } {
  const c = colour.trim().toLowerCase();
  const suffix = ref.trim() === '' ? '' : ` #${ref.trim()}`;
  const he = c === '' ? 'שביל' : `שביל ${HEBREW_COLOURS[c] ?? c}`;
  const en = c === '' ? 'Trail' : `${c.charAt(0).toUpperCase()}${c.slice(1)} trail`;
  return { name: `${he}${suffix}`, nameEn: `${en}${suffix}` };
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
  /** OSM `name` (local language, usually Hebrew), or a generated one. Never empty. */
  name: string;
  /** True when `name` was generated (TECH_DESIGN §6.3); the UI must mark it as such. */
  nameGenerated: boolean;
  /** English name: OSM `name:en`, or generated. Optional; the UI falls back to `name`. */
  nameEn?: string;
  /** True when `nameEn` was generated. False when there's no nameEn. */
  nameEnGenerated: boolean;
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
  /**
   * Non-empty, sorted by walkM ascending, at most MAX_STOPS_PER_ACCESS (the nearest half plus
   * the best served of the rest; see Model above).
   */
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
  /** Share of trail length outside built-up land, 0..1 in steps of 0.01 (TECH_DESIGN §6.4). */
  natureShare?: number;
};

export type Trails = {
  /** Stop numbering id this file was built against (== meta.numbering). */
  numbering: string;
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
  if (!NUMBERING_ID_PATTERN.test(trails.numbering))
    throw new Error(`trails: bad numbering id "${trails.numbering}"`);
  w.string(trails.numbering);
  w.uint(trails.stopCount);

  w.uint(trails.pieces.length);
  for (const piece of trails.pieces) {
    w.uint(piece.relationId);
    w.string(piece.name);
    w.string(piece.nameEn ?? '');
    w.uint(
      (piece.nameGenerated ? 1 : 0) | (piece.nameEn !== undefined && piece.nameEnGenerated ? 2 : 0),
    );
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
  const numbering = r.string();
  const stopCount = r.uint();

  const pieces: TrailPiece[] = [];
  for (let i = 0, n = r.uint(); i < n; i++) {
    const relationId = r.uint();
    const name = r.string();
    const nameEn = r.string();
    const nameFlags = r.uint();
    const nameGenerated = (nameFlags & 1) !== 0;
    const nameEnGenerated = (nameFlags & 2) !== 0;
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
    const piece: TrailPiece = {
      relationId,
      name,
      nameGenerated,
      nameEnGenerated,
      colour,
      network,
      points,
    };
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
    };
    sections.push((flags & FLAG_NATURE) !== 0 ? { ...s, natureShare: r.uint() / 100 } : s);
  }
  if (!r.done) throw new Error('trails: trailing bytes');
  return { numbering, stopCount, pieces, accessPoints, sections };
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
  if (!NUMBERING_ID_PATTERN.test(trails.numbering)) add('bad numbering id');
  trails.pieces.forEach((piece, i) => {
    const { lat, distM, climbFwdM, climbBwdM } = piece.points;
    const n = lat.length;
    if (piece.name.trim() === '') add(`piece ${String(i)}: empty name`);
    if (piece.nameEn?.trim() === '') add(`piece ${String(i)}: empty nameEn (leave it out)`);
    if (piece.nameEnGenerated && piece.nameEn === undefined)
      add(`piece ${String(i)}: nameEnGenerated without nameEn`);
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
    if (a.stops.length > MAX_STOPS_PER_ACCESS)
      add(`access point ${String(i)}: more than ${String(MAX_STOPS_PER_ACCESS)} stops`);
    a.stops.forEach((s, j) => {
      if (s.walkM > MAX_ACCESS_WALK_M + toleranceM)
        add(`access point ${String(i)}: stop ${String(s.stop)} too far`);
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
    if (s.natureShare !== undefined && !(s.natureShare >= 0 && s.natureShare <= 1))
      add(`section ${String(i)}: natureShare out of 0..1`);
  });
  return problems;
}

/**
 * For a closed loop (see Model above): the index of the point where the first lap ends, the
 * first point after point 0 with exactly point 0's coordinates. -1 when the piece isn't a loop.
 */
export function pieceLapPoint(piece: TrailPiece): number {
  const { lat, lon } = piece.points;
  const lat0 = lat[0];
  const lon0 = lon[0];
  for (let i = 1; i < lat.length; i++) if (lat[i] === lat0 && lon[i] === lon0) return i;
  return -1;
}

/** The piece's length on the ground, meters: one lap for a loop, else the whole line. */
export function pieceLengthM(piece: TrailPiece): number {
  const { distM } = piece.points;
  const lap = pieceLapPoint(piece);
  return (lap > 0 ? distM[lap] : distM[distM.length - 1]) ?? 0;
}

export type SectionTiming = {
  /** Stop the hike starts from (one of accessPoints[section.from].stops). */
  fromStop: number;
  /** Walk from fromStop to the trail, meters. */
  walkFromM: number;
  /** Earliest arrival at fromStop: earliest[fromStop]. */
  arriveStop: number;
  /** When the trail itself is reached: arriveStop + the walk at Naismith pace (minutes). */
  trailStart: number;
  /** Stop the hike ends at (one of accessPoints[section.to].stops). */
  toStop: number;
  /** Walk from the trail to toStop, meters. */
  walkToM: number;
  /** Latest departure from toStop: latest[toStop]. */
  leaveStop: number;
  /** When the trail must be left: leaveStop − the walk at Naismith pace (minutes). */
  trailEnd: number;
  /** naismithMinutes(trailM + walkFromM + walkToM, climbM): the hike including both walks. */
  hikeMinutes: number;
  /** leaveStop − arriveStop − hikeMinutes. The hike fits when it's >= 0. */
  margin: number;
};

/**
 * Time a section against forward/backward RAPTOR results (TECH_DESIGN §6.1 step 4).
 *
 * Over the `from` access point's stops it picks the one with the earliest
 *   trailStart = earliest[s] + naismithMinutes(walkM, 0)
 * and over the `to` access point's stops the one with the latest
 *   trailEnd = latest[s] − naismithMinutes(walkM, 0).
 * Walks count as hiking (Q11), so hikeMinutes = naismithMinutes(trailM + walkFromM + walkToM,
 * climbM), and margin = leaveStop − arriveStop − hikeMinutes = trailEnd − trailStart −
 * naismithMinutes(trailM, climbM): choosing the two stops separately maximizes the margin.
 * Ties go to the shorter walk. `fromOk` / `toOk` can exclude stops (e.g. over the transport
 * limit). Unreached stops (UNREACHED_FORWARD / UNREACHED_BACKWARD) are skipped. Returns null
 * when no usable stop is left at either end. Doesn't filter on the margin.
 */
export function sectionTiming(
  trails: Trails,
  section: Section,
  earliest: ArrayLike<number>,
  latest: ArrayLike<number>,
  options: { fromOk?: (stop: number) => boolean; toOk?: (stop: number) => boolean } = {},
): SectionTiming | null {
  const from = trails.accessPoints[section.from];
  const to = trails.accessPoints[section.to];
  if (!from || !to) return null;
  let fromBest: AccessStop | undefined;
  let fromStart = Infinity;
  for (const a of from.stops) {
    const t = earliest[a.stop];
    if (t === undefined || t === UNREACHED_FORWARD) continue;
    if (options.fromOk && !options.fromOk(a.stop)) continue;
    const start = t + naismithMinutes(a.walkM, 0);
    if (start < fromStart || (start === fromStart && fromBest && a.walkM < fromBest.walkM)) {
      fromStart = start;
      fromBest = a;
    }
  }
  let toBest: AccessStop | undefined;
  let toEnd = -Infinity;
  for (const a of to.stops) {
    const t = latest[a.stop];
    if (t === undefined || t === UNREACHED_BACKWARD) continue;
    if (options.toOk && !options.toOk(a.stop)) continue;
    const end = t - naismithMinutes(a.walkM, 0);
    if (end > toEnd || (end === toEnd && toBest && a.walkM < toBest.walkM)) {
      toEnd = end;
      toBest = a;
    }
  }
  if (!fromBest || !toBest) return null;
  const arriveStop = earliest[fromBest.stop] ?? NaN;
  const leaveStop = latest[toBest.stop] ?? NaN;
  const hikeMinutes = naismithMinutes(
    section.trailM + fromBest.walkM + toBest.walkM,
    section.climbM,
  );
  return {
    fromStop: fromBest.stop,
    walkFromM: fromBest.walkM,
    arriveStop,
    trailStart: fromStart,
    toStop: toBest.stop,
    walkToM: toBest.walkM,
    leaveStop,
    trailEnd: toEnd,
    hikeMinutes,
    margin: leaveStop - arriveStop - hikeMinutes,
  };
}
