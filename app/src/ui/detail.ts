// The detail view's model: a SearchHit as the steps shown (walk → ride → … → hike → … → home),
// the lat/lon paths drawn on the map and the "open in Google Maps" links. Pure, so it's tested.
import type { SearchHit, SearchLeg, SearchPlace } from '../protocol.ts';
import { hikeLine, legText, sameWayHome } from './legs.ts';

/** Where a step starts or ends: 'origin', 'stop:<number>' or 'trail'. */
export type PlaceKey = string;

export type Step = {
  kind: 'walk' | 'ride' | 'hike';
  text: string;
  from: PlaceKey;
  to: PlaceKey;
  /** Minutes after midnight (possibly fractional). */
  start: number;
  end: number;
};

export type DetailModel = {
  /** Home → start stop → trail → the hike → the walk to the end stop. */
  out: Step[];
  /** After the hike: the earliest way home (empty when it is the last ride, `sameWay`). */
  afterHike: Step[];
  /** The last ride home, from the end stop. */
  lastRide: Step[];
  sameWay: boolean;
};

function key(p: SearchPlace): PlaceKey {
  return p.kind === 'stop' ? `stop:${String(p.stop)}` : p.kind;
}

function step(l: SearchLeg): Step {
  const from = l.kind === 'ride' ? `stop:${String(l.from.stop)}` : key(l.from);
  const to = l.kind === 'ride' ? `stop:${String(l.to.stop)}` : key(l.to);
  return { kind: l.kind, text: legText(l), from, to, start: l.departure, end: l.arrival };
}

/** The hike as a step: on the trail at trailStart for trailMinutes. */
function hikeStep(h: SearchHit): Step {
  return {
    kind: 'hike',
    text: hikeLine(h),
    from: 'trail',
    to: 'trail',
    start: h.trailStart,
    end: h.trailStart + h.trailMinutes,
  };
}

export function detailModel(h: SearchHit): DetailModel {
  const sameWay = sameWayHome(h);
  const toEndStop = h.legsBack[0];
  return {
    out: [...h.legsOut.map(step), hikeStep(h), ...(toEndStop ? [step(toEndStop)] : [])],
    afterHike: sameWay ? [] : h.legsAfterHike.slice(1).map(step),
    lastRide: h.legsBack.slice(1).map(step),
    sameWay,
  };
}

/**
 * What is wrong with a model: a step that doesn't start where the previous one ended, or time
 * running backwards. Empty when it is sound.
 */
export function modelProblems(m: DetailModel): string[] {
  const problems: string[] = [];
  const chain = (name: string, steps: Step[], from: PlaceKey, after: number) => {
    let at = from;
    let time = after;
    steps.forEach((s, i) => {
      const where = `${name} ${String(i)}`;
      if (s.from !== at)
        problems.push(`${where}: starts at ${s.from}, the previous ended at ${at}`);
      if (s.start < time - 1e-6)
        problems.push(`${where}: starts ${String(s.start)}, before ${String(time)}`);
      if (s.end < s.start - 1e-6) problems.push(`${where}: ends before it starts`);
      at = s.to;
      time = s.end;
    });
    return at;
  };
  const endStop = chain('out', m.out, 'origin', -Infinity);
  if (!endStop.startsWith('stop:')) problems.push(`out ends at ${endStop}, not a stop`);
  // The way home starts at the end stop, after the hike.
  const hikeEnd = m.out.find((s) => s.kind === 'hike')?.end ?? -Infinity;
  const homes = [chain('lastRide', m.lastRide, endStop, hikeEnd)];
  if (m.afterHike.length > 0) homes.push(chain('afterHike', m.afterHike, endStop, hikeEnd));
  for (const h of homes) if (h !== 'origin') problems.push(`the way home ends at ${h}, not home`);
  return problems;
}

export type LatLon = [lat: number, lon: number];

/** The way out and back as straight lines through the legs' stops, and the two walks. */
export type MapPaths = {
  out: LatLon[];
  back: LatLon[];
  /** Start stop → the trail's first point; the trail's last point → end stop. */
  walkIn: LatLon[];
  walkOut: LatLon[];
};

/** Places the map knows: the origin, stops by number, and the hike's first and last points. */
export function mapPaths(
  h: SearchHit,
  origin: LatLon,
  stops: ReadonlyMap<number, LatLon>,
  trailStart: LatLon,
  trailEnd: LatLon,
): MapPaths {
  const at = (p: SearchPlace): LatLon | undefined => {
    if (p.kind === 'origin') return origin;
    return p.kind === 'stop' ? stops.get(p.stop) : undefined;
  };
  const path = (legs: readonly SearchLeg[]): LatLon[] => {
    const pts: LatLon[] = [];
    for (const l of legs) {
      const places: SearchPlace[] =
        l.kind === 'ride'
          ? [
              { kind: 'stop', ...l.from },
              { kind: 'stop', ...l.to },
            ]
          : [l.from, l.to];
      for (const p of places) {
        const c = at(p);
        const prev = pts[pts.length - 1];
        if (c && !(prev && prev[0] === c[0] && prev[1] === c[1])) pts.push(c);
      }
    }
    return pts;
  };
  const startStop = stops.get(h.startStop.stop);
  const endStop = stops.get(h.endStop.stop);
  return {
    out: path(h.legsOut),
    back: path(h.legsBack.slice(1)),
    walkIn: startStop ? [startStop, trailStart] : [],
    walkOut: endStop ? [trailEnd, endStop] : [],
  };
}

const fix = (c: LatLon) => `${c[0].toFixed(5)},${c[1].toFixed(5)}`;

/** Google Maps directions by transit between two points (the link can't carry a time). */
export function googleMapsLink(from: LatLon, to: LatLon): string {
  return `https://www.google.com/maps/dir/?api=1&origin=${fix(from)}&destination=${fix(to)}&travelmode=transit`;
}
