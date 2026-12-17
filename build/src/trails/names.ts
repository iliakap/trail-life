// Piece names and colours (TECH_DESIGN §6.3).
//
// - name: OSM `name`, else `name:he`, else `name:en` (all real names, not generated).
// - nameEn: OSM `name:en` when present; otherwise left out and the UI falls back to `name`.
// - With none of them the name is generated, in Hebrew and English, both flagged as generated
//   (generatedNames(), from the piece's geometry and the named features near it, osm.ts
//   readTrailFeatures). The recipe, in order:
//     1. "<Colour> trail · <stream or valley>": the named stream or valley within STREAM_NEAR_M
//        of the most of the piece's points, if that's at least STREAM_MIN_SHARE of them;
//     2. "<Colour> trail · <peak or viewpoint>": the nearest named one within PEAK_NEAR_M;
//     3. "<Colour> trail near <settlement>": the nearest settlement within SETTLEMENT_NEAR_M;
//     4. "<Colour> trail #<ref>" (fallbackTrailName), also when no features are given.
//   The Hebrew name uses the feature's `name:he`, falling back to `name`. The English name runs
//   the recipe again over only the features with a Latin-script `name:en` (no transliteration),
//   ending at "<Colour> trail #<ref>" or "<Colour> trail", so it may name a different feature
//   than the Hebrew one. Every generated name starts with fallbackTrailName(colour, "").
import { fallbackTrailName, type TrailPiece } from '@trail-transit/shared';
import type { FeatureNames, NamedLine, NamedPoint } from '../osm.ts';

type Tags = Readonly<Record<string, string | undefined>>;

/** Recipe step 1: a stream or valley this close to a point runs along it there, meters. */
export const STREAM_NEAR_M = 300;
/** Recipe step 1: the share of the piece's points it must run along. */
export const STREAM_MIN_SHARE = 0.3;
/** Recipe step 2: the farthest peak or viewpoint, meters from the piece. */
export const PEAK_NEAR_M = 1000;
/**
 * Recipe step 3: the farthest settlement, meters from the piece. Beyond it (open desert) the
 * name falls back to the ref: "near" a place 20 km away would mislead.
 */
export const SETTLEMENT_NEAR_M = 10_000;

/**
 * The trail-marking colour: the waycolor (first field) of `osmc:symbol`, else the `colour`
 * tag, lower-cased; "" when neither is set.
 */
export function trailColour(tags: Tags): string {
  const fromSymbol = (tags['osmc:symbol'] ?? '').split(':')[0]?.trim().toLowerCase() ?? '';
  if (fromSymbol !== '') return fromSymbol;
  return (tags.colour ?? '').trim().toLowerCase();
}

const tag = (tags: Tags, key: string): string | undefined => {
  const v = tags[key]?.trim();
  return v === undefined || v === '' ? undefined : v;
};

export type PieceNames = Pick<TrailPiece, 'name' | 'nameGenerated' | 'nameEnGenerated'> & {
  nameEn?: string;
};

/** Which recipe step made a name ('osm': not generated). */
export type NameLevel = 'osm' | 'stream' | 'peak' | 'settlement' | 'ref';

/** Is `name` exactly the plain fallback form for this colour (any ref)? */
function isFallbackForm(name: string, base: string): boolean {
  return name === base || name.startsWith(`${base} #`);
}

/**
 * Check every piece's names: non-empty; a generated name and its English one start with the
 * colour's "<Colour> trail" and come together; an OSM name isn't in the fallback form.
 * Returns a list of problems, empty when fine.
 */
export function namingProblems(pieces: readonly TrailPiece[]): string[] {
  const problems: string[] = [];
  pieces.forEach((p, i) => {
    const where = `piece ${String(i)} (relation ${String(p.relationId)})`;
    if (p.name.trim() === '') problems.push(`${where}: empty name`);
    const base = fallbackTrailName(p.colour, '');
    if (p.nameGenerated) {
      if (!p.name.startsWith(base.name))
        problems.push(`${where}: generated "${p.name}" doesn't start with "${base.name}"`);
      if (!(p.nameEn !== undefined && p.nameEnGenerated))
        problems.push(`${where}: generated name without a generated English name`);
    } else if (isFallbackForm(p.name, base.name)) {
      problems.push(`${where}: "${p.name}" looks generated but has nameGenerated=false`);
    }
    if (p.nameEn !== undefined) {
      if (p.nameEnGenerated && !p.nameEn.startsWith(base.nameEn))
        problems.push(`${where}: generated "${p.nameEn}" doesn't start with "${base.nameEn}"`);
      if (!p.nameEnGenerated && isFallbackForm(p.nameEn, base.nameEn))
        problems.push(`${where}: "${p.nameEn}" looks generated but has nameEnGenerated=false`);
    }
  });
  return problems;
}

/** The OSM names of a relation, or the plain fallback "<Colour> trail #<ref>" (generated). */
export function pieceNames(tags: Tags): PieceNames {
  const name = tag(tags, 'name') ?? tag(tags, 'name:he') ?? tag(tags, 'name:en');
  const nameEn = tag(tags, 'name:en');
  if (name !== undefined) {
    return nameEn === undefined
      ? { name, nameGenerated: false, nameEnGenerated: false }
      : { name, nameGenerated: false, nameEn, nameEnGenerated: false };
  }
  const fallback = fallbackTrailName(trailColour(tags), tag(tags, 'ref') ?? '');
  return {
    name: fallback.name,
    nameGenerated: true,
    nameEn: fallback.nameEn,
    nameEnGenerated: true,
  };
}

// ---------------------------------------------------------------------------------------------
// Generated names from nearby features

const M_PER_DEG_LAT = 110_540;
const M_PER_DEG_LON_EQ = 111_320;
/** Grid cell for stream segments, degrees (≥ STREAM_NEAR_M in both directions at 29–34° N). */
const LINE_CELL_DEG = 0.005;
const cellKey = (i: number, j: number) => i * 100_000 + j;

/** Distance from point p to segment a–b, meters (flat earth around p). */
function segmentDistanceM(
  pLat: number,
  pLon: number,
  aLat: number,
  aLon: number,
  bLat: number,
  bLon: number,
): number {
  const kx = M_PER_DEG_LON_EQ * Math.cos((pLat * Math.PI) / 180);
  const ax = (aLon - pLon) * kx;
  const ay = (aLat - pLat) * M_PER_DEG_LAT;
  const dx = (bLon - pLon) * kx - ax;
  const dy = (bLat - pLat) * M_PER_DEG_LAT - ay;
  const len2 = dx * dx + dy * dy;
  const t = len2 > 0 ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2)) : 0;
  return Math.hypot(ax + t * dx, ay + t * dy);
}

function pointDistanceM(aLat: number, aLon: number, bLat: number, bLon: number): number {
  const kx = M_PER_DEG_LON_EQ * Math.cos((((aLat + bLat) / 2) * Math.PI) / 180);
  return Math.hypot((aLon - bLon) * kx, (aLat - bLat) * M_PER_DEG_LAT);
}

/** Named streams, valleys, peaks, viewpoints and settlements, indexed for generatedNames(). */
export class NameFeatureIndex {
  /** One entry per distinct stream or valley name (its ways merged). */
  private readonly lineNames: FeatureNames[] = [];
  /** Segments, flat [lat1, lon1, lat2, lon2, …], and the lineNames index of each. */
  private readonly seg: Float64Array;
  private readonly segFeature: Uint32Array;
  private readonly lineGrid = new Map<number, number[]>();
  private readonly peaks: NamedPoint[];
  private readonly settlements: NamedPoint[];

  constructor(features: { lines: readonly NamedLine[]; points: readonly NamedPoint[] }) {
    const byName = new Map<string, number>();
    const seg: number[] = [];
    const segFeature: number[] = [];
    for (const l of features.lines) {
      let f = byName.get(l.names.name);
      if (f === undefined) {
        f = this.lineNames.length;
        byName.set(l.names.name, f);
        this.lineNames.push(l.names);
      }
      for (let i = 0; i + 3 < l.coords.length; i += 2) {
        const s = segFeature.length;
        const c = l.coords;
        const [la1, lo1, la2, lo2] = [c[i] ?? 0, c[i + 1] ?? 0, c[i + 2] ?? 0, c[i + 3] ?? 0];
        seg.push(la1, lo1, la2, lo2);
        segFeature.push(f);
        const i0 = Math.floor(Math.min(la1, la2) / LINE_CELL_DEG);
        const i1 = Math.floor(Math.max(la1, la2) / LINE_CELL_DEG);
        const j0 = Math.floor(Math.min(lo1, lo2) / LINE_CELL_DEG);
        const j1 = Math.floor(Math.max(lo1, lo2) / LINE_CELL_DEG);
        for (let ci = i0; ci <= i1; ci++)
          for (let cj = j0; cj <= j1; cj++) {
            const key = cellKey(ci, cj);
            const list = this.lineGrid.get(key);
            if (list) list.push(s);
            else this.lineGrid.set(key, [s]);
          }
      }
    }
    this.seg = Float64Array.from(seg);
    this.segFeature = Uint32Array.from(segFeature);
    this.peaks = features.points.filter((p) => p.kind === 'peak' || p.kind === 'viewpoint');
    this.settlements = features.points.filter((p) => p.kind === 'settlement');
  }

  /**
   * Recipe step 1: the stream or valley within STREAM_NEAR_M of the most points, if that's at
   * least STREAM_MIN_SHARE of them (ties: the smaller mean distance over those points).
   */
  streamAlong(
    lat: ArrayLike<number>,
    lon: ArrayLike<number>,
    use: (f: FeatureNames) => boolean = () => true,
  ): FeatureNames | undefined {
    const n = lat.length;
    if (n === 0) return undefined;
    const usable = this.lineNames.map(use);
    const count = new Map<number, number>();
    const sum = new Map<number, number>();
    const nearest = new Map<number, number>();
    for (let k = 0; k < n; k++) {
      const pLat = lat[k] ?? 0;
      const pLon = lon[k] ?? 0;
      const ci = Math.floor(pLat / LINE_CELL_DEG);
      const cj = Math.floor(pLon / LINE_CELL_DEG);
      nearest.clear();
      for (let di = -1; di <= 1; di++)
        for (let dj = -1; dj <= 1; dj++) {
          const list = this.lineGrid.get(cellKey(ci + di, cj + dj));
          if (!list) continue;
          for (const s of list) {
            const d = segmentDistanceM(
              pLat,
              pLon,
              this.seg[4 * s] ?? 0,
              this.seg[4 * s + 1] ?? 0,
              this.seg[4 * s + 2] ?? 0,
              this.seg[4 * s + 3] ?? 0,
            );
            if (d > STREAM_NEAR_M) continue;
            const f = this.segFeature[s] ?? 0;
            if (!usable[f]) continue;
            const prev = nearest.get(f);
            if (prev === undefined || d < prev) nearest.set(f, d);
          }
        }
      for (const [f, d] of nearest) {
        count.set(f, (count.get(f) ?? 0) + 1);
        sum.set(f, (sum.get(f) ?? 0) + d);
      }
    }
    let best = -1;
    let bestCount = 0;
    let bestMean = Infinity;
    for (const [f, c] of count) {
      const mean = (sum.get(f) ?? 0) / c;
      if (c > bestCount || (c === bestCount && mean < bestMean)) {
        best = f;
        bestCount = c;
        bestMean = mean;
      }
    }
    return best >= 0 && bestCount >= STREAM_MIN_SHARE * n ? this.lineNames[best] : undefined;
  }

  /** The point feature nearest to the piece within maxM, if any. */
  private nearestPoint(
    candidates: readonly NamedPoint[],
    lat: ArrayLike<number>,
    lon: ArrayLike<number>,
    maxM: number,
    use: (f: FeatureNames) => boolean,
  ): FeatureNames | undefined {
    let minLat = Infinity;
    let maxLat = -Infinity;
    let minLon = Infinity;
    let maxLon = -Infinity;
    for (let k = 0; k < lat.length; k++) {
      const la = lat[k] ?? 0;
      const lo = lon[k] ?? 0;
      minLat = Math.min(minLat, la);
      maxLat = Math.max(maxLat, la);
      minLon = Math.min(minLon, lo);
      maxLon = Math.max(maxLon, lo);
    }
    const dLat = maxM / M_PER_DEG_LAT;
    const dLon = maxM / (M_PER_DEG_LON_EQ * Math.cos((maxLat * Math.PI) / 180));
    let best: NamedPoint | undefined;
    let bestD = maxM;
    for (const p of candidates) {
      if (p.lat < minLat - dLat || p.lat > maxLat + dLat) continue;
      if (p.lon < minLon - dLon || p.lon > maxLon + dLon) continue;
      if (!use(p.names)) continue;
      for (let k = 0; k < lat.length; k++) {
        const d = pointDistanceM(lat[k] ?? 0, lon[k] ?? 0, p.lat, p.lon);
        if (d <= bestD) {
          bestD = d;
          best = p;
        }
      }
    }
    return best?.names;
  }

  /** Recipe step 2: the nearest named peak or viewpoint within PEAK_NEAR_M. */
  peakNear(
    lat: ArrayLike<number>,
    lon: ArrayLike<number>,
    use: (f: FeatureNames) => boolean = () => true,
  ): FeatureNames | undefined {
    return this.nearestPoint(this.peaks, lat, lon, PEAK_NEAR_M, use);
  }

  /** Recipe step 3: the nearest settlement within SETTLEMENT_NEAR_M. */
  settlementNear(
    lat: ArrayLike<number>,
    lon: ArrayLike<number>,
    use: (f: FeatureNames) => boolean = () => true,
  ): FeatureNames | undefined {
    return this.nearestPoint(this.settlements, lat, lon, SETTLEMENT_NEAR_M, use);
  }
}

/**
 * A generated name for an unnamed piece (the recipe in the header), in Hebrew and English, both
 * flagged as generated. `lat` / `lon`: the piece's points (one lap for a loop).
 */
export function generatedNames(
  colour: string,
  ref: string,
  lat: ArrayLike<number>,
  lon: ArrayLike<number>,
  index: NameFeatureIndex,
): PieceNames & { level: NameLevel; levelEn: NameLevel } {
  const base = fallbackTrailName(colour, '');
  const fallback = fallbackTrailName(colour, ref);
  const he = (f: FeatureNames) => f.he ?? f.name;
  // Hebrew: the recipe over every named feature.
  let level: NameLevel = 'ref';
  let name = fallback.name;
  const stream = index.streamAlong(lat, lon);
  const peak = stream ? undefined : index.peakNear(lat, lon);
  const place = stream || peak ? undefined : index.settlementNear(lat, lon);
  if (stream) [level, name] = ['stream', `${base.name} · ${he(stream)}`];
  else if (peak) [level, name] = ['peak', `${base.name} · ${he(peak)}`];
  else if (place) [level, name] = ['settlement', `${base.name} ליד ${he(place)}`];
  // English: the recipe again over the features with an English name only (no transliteration),
  // so the two names may refer to different features.
  let levelEn: NameLevel = 'ref';
  let nameEn = fallback.nameEn;
  const streamEn = index.streamAlong(lat, lon, hasEnglishName);
  const peakEn = streamEn ? undefined : index.peakNear(lat, lon, hasEnglishName);
  const placeEn = streamEn || peakEn ? undefined : index.settlementNear(lat, lon, hasEnglishName);
  if (streamEn?.en) [levelEn, nameEn] = ['stream', `${base.nameEn} · ${streamEn.en}`];
  else if (peakEn?.en) [levelEn, nameEn] = ['peak', `${base.nameEn} · ${peakEn.en}`];
  else if (placeEn?.en) [levelEn, nameEn] = ['settlement', `${base.nameEn} near ${placeEn.en}`];
  return { name, nameGenerated: true, nameEn, nameEnGenerated: true, level, levelEn };
}

/** Has a `name:en` in Latin script (some `name:en` tags hold Hebrew or Arabic). */
export function hasEnglishName(f: FeatureNames): boolean {
  return f.en !== undefined && isLatinText(f.en);
}

/** No letters outside the Latin script (digits, punctuation and spaces are fine). */
export function isLatinText(s: string): boolean {
  return !/[^\p{Script=Latin}\p{Script=Common}\p{Script=Inherited}]/u.test(s);
}
