// The trail build's core, without I/O: relations + stops + elevation -> Trails (DESIGN §5.2).
//
// Per relation: join its ways into lines (join.ts); every line ≥ 1 km becomes a piece, sampled
// every 50 m with elevation and climb (profile.ts); access points are found along it
// (access.ts) and sections cut between them (sections.ts). Values are rounded the way the
// encoder stores them (coordinates 1e-5°, meters whole) before anything is derived from them,
// so the Trails returned here equal decodeTrails(encodeTrails(...)) and checkTrails() holds.
//
// Only pieces with at least one section are shipped, and only the access points that some
// section uses: nothing else is reachable from a search. The stats count everything.
import {
  MIN_SECTION_M,
  naismithMinutes,
  type AccessPoint,
  type AccessStop,
  type Section,
  type TrailPiece,
  type Trails,
} from '@trail-transit/shared';
import { findAccessPoints, stopLocations } from './access.ts';
import { joinWays, lineLength, type Line } from './join.ts';
import { pieceNames, trailColour } from './names.ts';
import { climbProfile, fillGaps, resample } from './profile.ts';
import { cutSections } from './sections.ts';

/** Pieces shorter than this are dropped (DESIGN §7: "pieces ≥ 1 km"). */
export const MIN_PIECE_M = 1000;

export type RelationInput = {
  id: number;
  tags: Readonly<Record<string, string>>;
  ways: readonly Line[];
};

export type StopsInput = {
  numbering: string;
  stops: readonly { lat: number; lon: number }[];
};

export type Elevation = { elevation(lat: number, lon: number): number };

export type AssembleOptions = {
  /** Most stops kept per access point. Default MAX_STOPS_PER_ACCESS; raise only to measure. */
  maxStopsPerAccess?: number;
  minPieceM?: number;
  log?: (msg: string) => void;
};

export type TrailStats = {
  relations: number;
  relationsWithWays: number;
  relationKm: number;
  /** Relations whose ways join into a single line. */
  relationsOneLine: number;
  /** Extra lines beyond one per relation (breaks that couldn't be bridged). */
  breaks: number;
  /** Share of the relations' length that is in each relation's longest line. */
  longestLineShare: number;
  piecesMin1km: number;
  pieceKm: number;
  piecesWith2Access: number;
  accessPoints: number;
  sections: number;
  /** Section counts by hiking time with the nearest stop's walk at both ends. */
  sectionsUnder3h: number;
  sections3to6h: number;
  sectionsOver6h: number;
  /** Sample points without elevation data (gap-filled from their neighbours). */
  pointsWithoutElevation: number;
  points: number;
  /** Access points where MAX_STOPS_PER_ACCESS left stops out, and how many were left out. */
  accessPointsCapped: number;
  stopsDropped: number;
  maxStopsInReach: number;
  generatedNames: number;
  shipped: { pieces: number; accessPoints: number; sections: number; points: number };
};

export type AssembleResult = {
  trails: Trails;
  stats: TrailStats;
  /** Per shipped access point: the stops in reach that the cap left out, nearest first. */
  droppedStops: AccessStop[][];
};

const round5 = (v: number) => Math.round(v * 1e5) / 1e5;

export function assembleTrails(
  relations: readonly RelationInput[],
  stopsIn: StopsInput,
  dem: Elevation,
  options: AssembleOptions = {},
): AssembleResult {
  const minPieceM = options.minPieceM ?? MIN_PIECE_M;
  const stops = stopLocations(stopsIn.stops);
  const stats: TrailStats = {
    relations: relations.length,
    relationsWithWays: 0,
    relationKm: 0,
    relationsOneLine: 0,
    breaks: 0,
    longestLineShare: 0,
    piecesMin1km: 0,
    pieceKm: 0,
    piecesWith2Access: 0,
    accessPoints: 0,
    sections: 0,
    sectionsUnder3h: 0,
    sections3to6h: 0,
    sectionsOver6h: 0,
    pointsWithoutElevation: 0,
    points: 0,
    accessPointsCapped: 0,
    stopsDropped: 0,
    maxStopsInReach: 0,
    generatedNames: 0,
    shipped: { pieces: 0, accessPoints: 0, sections: 0, points: 0 },
  };
  const pieces: TrailPiece[] = [];
  const accessPoints: AccessPoint[] = [];
  const sections: Section[] = [];
  const droppedStops: AccessStop[][] = [];
  let longestKm = 0;

  const sorted = [...relations].sort((a, b) => a.id - b.id);
  for (const rel of sorted) {
    const lines = joinWays(rel.ways);
    if (lines.length === 0) continue;
    stats.relationsWithWays++;
    const lengths = lines.map(lineLength);
    stats.relationKm += lengths.reduce((a, b) => a + b, 0) / 1000;
    longestKm += Math.max(...lengths) / 1000;
    if (lines.length === 1) stats.relationsOneLine++;
    stats.breaks += lines.length - 1;
    const names = pieceNames(rel.tags);
    const colour = trailColour(rel.tags);
    const network = (rel.tags.network ?? '').trim();

    lines.forEach((line, li) => {
      if ((lengths[li] ?? 0) < minPieceM) return;
      stats.piecesMin1km++;
      const s = resample(line);
      const lat = s.lat.map(round5);
      const lon = s.lon.map(round5);
      const distM = s.distM.map(Math.round);
      const rawEle = lat.map((la, i) => dem.elevation(la, lon[i] ?? 0));
      stats.points += lat.length;
      stats.pointsWithoutElevation += rawEle.filter(Number.isNaN).length;
      const climb = climbProfile(fillGaps(rawEle));
      const climbFwdM = climb.climbFwdM.map(Math.round);
      const climbBwdM = climb.climbBwdM.map(Math.round);
      stats.pieceKm += (distM.at(-1) ?? 0) / 1000;

      const found = findAccessPoints({ lat, lon, distM }, stops, {
        ...(options.maxStopsPerAccess === undefined ? {} : { maxStops: options.maxStopsPerAccess }),
      });
      stats.accessPoints += found.length;
      if (found.length >= 2) stats.piecesWith2Access++;
      const points = { distM, climbFwdM, climbBwdM };
      const local = cutSections(
        points,
        found.map((a) => a.point),
        0,
      );
      stats.sections += local.length;
      for (const sec of local) {
        const walks =
          (found[sec.from]?.stops[0]?.walkM ?? 0) + (found[sec.to]?.stops[0]?.walkM ?? 0);
        const minutes = naismithMinutes(sec.trailM + walks, sec.climbM);
        if (minutes < 180) stats.sectionsUnder3h++;
        else if (minutes <= 360) stats.sections3to6h++;
        else stats.sectionsOver6h++;
      }
      if (local.length === 0) return;

      // Ship the piece with only the access points its sections use.
      const pieceIndex = pieces.length;
      const remap = new Map<number, number>();
      for (const sec of local)
        for (const k of [sec.from, sec.to]) if (!remap.has(k)) remap.set(k, -1);
      const usedLocal = [...remap.keys()].sort(
        (a, b) => (found[a]?.point ?? 0) - (found[b]?.point ?? 0),
      );
      for (const k of usedLocal) {
        const a = found[k];
        if (!a) continue;
        remap.set(k, accessPoints.length);
        accessPoints.push({
          piece: pieceIndex,
          point: a.point,
          stops: a.stops.map((x) => ({ stop: x.stop, walkM: Math.round(x.walkM) })),
        });
        droppedStops.push(a.dropped.map((x) => ({ stop: x.stop, walkM: Math.round(x.walkM) })));
        if (a.dropped.length > 0) {
          stats.accessPointsCapped++;
          stats.stopsDropped += a.dropped.length;
        }
        stats.maxStopsInReach = Math.max(stats.maxStopsInReach, a.stops.length + a.dropped.length);
      }
      for (const sec of local)
        sections.push({ ...sec, from: remap.get(sec.from) ?? -1, to: remap.get(sec.to) ?? -1 });
      if (names.nameGenerated) stats.generatedNames++;
      pieces.push({
        relationId: rel.id,
        ...names,
        colour,
        network,
        points: {
          lat: Float64Array.from(lat),
          lon: Float64Array.from(lon),
          distM: Float64Array.from(distM),
          climbFwdM: Float64Array.from(climbFwdM),
          climbBwdM: Float64Array.from(climbBwdM),
        },
      });
      stats.shipped.points += lat.length;
    });
  }
  stats.longestLineShare = stats.relationKm > 0 ? longestKm / stats.relationKm : 0;
  stats.shipped = {
    ...stats.shipped,
    pieces: pieces.length,
    accessPoints: accessPoints.length,
    sections: sections.length,
  };
  options.log?.(
    `trails: ${String(stats.relations)} relations, ${stats.relationKm.toFixed(0)} km; ` +
      `${String(stats.piecesMin1km)} pieces ≥ 1 km, ${String(stats.piecesWith2Access)} with ≥ 2 access points; ` +
      `${String(stats.sections)} sections (${String(MIN_SECTION_M / 1000)}+ km)`,
  );
  return {
    trails: {
      numbering: stopsIn.numbering,
      stopCount: stopsIn.stops.length,
      pieces,
      accessPoints,
      sections,
    },
    stats,
    droppedStops,
  };
}
