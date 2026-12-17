// The trail build's core, without I/O: relations + stops + elevation -> Trails (TECH_DESIGN §5.2).
//
// Per relation: join its ways into lines (join.ts), leaving out side trails (SIDE_ROLES); every
// line ≥ 1 km becomes a piece, sampled every 50 m with elevation and climb (profile.ts); access
// points are found along it (access.ts) and sections cut between them (sections.ts). With land
// use given, each section gets its natureShare (landuse.ts); with named features, an unnamed
// relation's shipped pieces get names made from them (names.ts). Values are rounded the way the
// encoder stores them (coordinates 1e-5°, meters whole) before anything is derived from them,
// so the Trails returned here equal decodeTrails(encodeTrails(...)) and checkTrails() holds.
//
// Closed loops are stored with their start repeated after the end, so sections can cross the
// seam (loop.ts).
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
import { findAccessPoints, stopLocations, type FoundAccessPoint } from './access.ts';
import { joinWays, lineLength, type Line } from './join.ts';
import { closeLoop, isClosedLoop, loopRepeatCount, repeatLoopStart } from './loop.ts';
import { builtUpPrefix, natureShare } from './landuse.ts';
import {
  generatedNames,
  pieceNames,
  trailColour,
  type NameFeatureIndex,
  type NameLevel,
} from './names.ts';
import { climbProfile, fillGaps, resample } from './profile.ts';
import { cutSections } from './sections.ts';

/**
 * Member roles of side trails that aren't part of the route itself (OSM route relations: an
 * excursion to a sight and back, an alternative, an approach or connection to the route).
 * Joining them into the main line made it longer than the route (the Jerusalem Trail came out
 * 43.7 km instead of about 40), so they're left out.
 */
export const SIDE_ROLES: ReadonlySet<string> = new Set([
  'alternative',
  'excursion',
  'approach',
  'connection',
]);

/** Pieces shorter than this are dropped (TECH_DESIGN §7: "pieces ≥ 1 km"). */
export const MIN_PIECE_M = 1000;

export type RelationInput = {
  id: number;
  tags: Readonly<Record<string, string>>;
  /** Way members in order; `role` is the OSM member role (ways with SIDE_ROLES are left out). */
  ways: readonly (Line & { role?: string })[];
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
  /**
   * Boardable departures per stop number over the build run's days (departures.ts). When
   * given, crowded access points keep the nearest half of their stops and the best-served of
   * the rest (access.ts chooseStops); left out, the nearest.
   */
  stopDepartures?: ArrayLike<number>;
  /**
   * Built-up land (landuse.ts BuiltUpIndex). When given, every section gets natureShare (TECH_DESIGN
   * §6.4); left out, none does.
   */
  builtUp?: { contains(lat: number, lon: number): boolean };
  /** Named features for generated names (names.ts); left out, "<Colour> trail #<ref>". */
  nameFeatures?: NameFeatureIndex;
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
  /** Of piecesMin1km, the closed loops (loop.ts). */
  loops: number;
  /** Sections that cross a loop's seam (included in `sections`). */
  seamSections: number;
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
  /** Shipped pieces by the recipe step that named them ('osm': a real name), TECH_DESIGN §6.3. */
  nameLevels: Record<NameLevel, number>;
  /** The same for the English names (their recipe uses only features with name:en). */
  nameLevelsEn: Record<NameLevel, number>;
  /** Shipped sections by natureShare (all 0 without land use). */
  natureSections: { under50: number; under80: number; atLeast80: number };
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
    loops: 0,
    seamSections: 0,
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
    nameLevels: { osm: 0, stream: 0, peak: 0, settlement: 0, ref: 0 },
    nameLevelsEn: { osm: 0, stream: 0, peak: 0, settlement: 0, ref: 0 },
    natureSections: { under50: 0, under80: 0, atLeast80: 0 },
    shipped: { pieces: 0, accessPoints: 0, sections: 0, points: 0 },
  };
  const pieces: TrailPiece[] = [];
  const accessPoints: AccessPoint[] = [];
  const sections: Section[] = [];
  const droppedStops: AccessStop[][] = [];
  let longestKm = 0;

  const sorted = [...relations].sort((a, b) => a.id - b.id);
  for (const rel of sorted) {
    const lines = joinWays(rel.ways.filter((w) => !SIDE_ROLES.has(w.role ?? '')));
    if (lines.length === 0) continue;
    stats.relationsWithWays++;
    const lengths = lines.map(lineLength);
    stats.relationKm += lengths.reduce((a, b) => a + b, 0) / 1000;
    longestKm += Math.max(...lengths) / 1000;
    if (lines.length === 1) stats.relationsOneLine++;
    stats.breaks += lines.length - 1;
    const relationNames = pieceNames(rel.tags);
    const colour = trailColour(rel.tags);
    const network = (rel.tags.network ?? '').trim();

    lines.forEach((line, li) => {
      if ((lengths[li] ?? 0) < minPieceM) return;
      stats.piecesMin1km++;
      const closed = isClosedLoop(line);
      const s = resample(closed ? closeLoop(line) : line);
      const lap = {
        lat: s.lat.map(round5),
        lon: s.lon.map(round5),
        distM: s.distM.map(Math.round),
        ele: [] as number[],
      };
      lap.ele = lap.lat.map((la, i) => dem.elevation(la, lap.lon[i] ?? 0));
      const n = lap.lat.length;
      const lapM = lap.distM[n - 1] ?? 0;
      stats.points += n;
      stats.pointsWithoutElevation += lap.ele.filter(Number.isNaN).length;
      stats.pieceKm += lapM / 1000;
      if (closed) stats.loops++;
      // A loop gets its first LOOP_REPEAT_M repeated after the end (loop.ts).
      const repeat = closed ? loopRepeatCount(lap.distM) : 0;
      const { lat, lon, distM, ele } = closed ? repeatLoopStart(lap, repeat) : lap;
      const climb = climbProfile(fillGaps(ele));
      const climbFwdM = climb.climbFwdM.map(Math.round);
      const climbBwdM = climb.climbBwdM.map(Math.round);

      // Access points on the line itself (for a loop: once round, without the closing point).
      const m = closed ? n - 1 : n;
      const found: FoundAccessPoint[] = findAccessPoints(
        { lat: lat.slice(0, m), lon: lon.slice(0, m), distM: distM.slice(0, m) },
        stops,
        {
          ...(options.maxStopsPerAccess === undefined
            ? {}
            : { maxStops: options.maxStopsPerAccess }),
          ...(options.stopDepartures === undefined
            ? {}
            : { stopDepartures: options.stopDepartures }),
          ...(closed ? { closedLengthM: lapM } : {}),
        },
      );
      stats.accessPoints += found.length;
      if (found.length >= 2) stats.piecesWith2Access++;
      // On a loop, each access point in the repeated stretch has a twin there.
      const twins = found
        .filter((a) => a.point <= repeat && closed)
        .map((a) => ({ ...a, point: n - 1 + a.point }));
      const all = [...found, ...twins];
      const isTwin = (k: number) => k >= found.length;
      const points = { distM, climbFwdM, climbBwdM };
      // Between two twins duplicates a section between the originals; beyond one lap goes
      // more than once round. Exactly one lap (an access point to its own twin) is kept.
      const local = cutSections(
        points,
        all.map((a) => a.point),
        0,
      ).filter((sec) => !(isTwin(sec.from) && isTwin(sec.to)) && (!closed || sec.trailM <= lapM));
      stats.sections += local.length;
      stats.seamSections += local.filter((sec) => isTwin(sec.from) || isTwin(sec.to)).length;
      for (const sec of local) {
        const walks = (all[sec.from]?.stops[0]?.walkM ?? 0) + (all[sec.to]?.stops[0]?.walkM ?? 0);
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
        (a, b) => (all[a]?.point ?? 0) - (all[b]?.point ?? 0),
      );
      for (const k of usedLocal) {
        const a = all[k];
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
        if (!isTwin(k))
          stats.maxStopsInReach = Math.max(
            stats.maxStopsInReach,
            a.stops.length + a.dropped.length,
          );
      }
      const built = options.builtUp ? builtUpPrefix(options.builtUp, lat, lon) : undefined;
      for (const sec of local) {
        const out: Section = {
          ...sec,
          from: remap.get(sec.from) ?? -1,
          to: remap.get(sec.to) ?? -1,
        };
        if (built) {
          const share = natureShare(built, all[sec.from]?.point ?? 0, all[sec.to]?.point ?? 0);
          out.natureShare = share;
          if (share < 0.5) stats.natureSections.under50++;
          else if (share < 0.8) stats.natureSections.under80++;
          else stats.natureSections.atLeast80++;
        }
        sections.push(out);
      }
      // Generated names from the features along the piece (one lap for a loop).
      const plainLevel = relationNames.nameGenerated ? ('ref' as const) : ('osm' as const);
      const { level, levelEn, ...names } =
        relationNames.nameGenerated && options.nameFeatures
          ? generatedNames(
              colour,
              (rel.tags.ref ?? '').trim(),
              lat.slice(0, m),
              lon.slice(0, m),
              options.nameFeatures,
            )
          : { ...relationNames, level: plainLevel, levelEn: plainLevel };
      stats.nameLevels[level]++;
      stats.nameLevelsEn[levelEn]++;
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
