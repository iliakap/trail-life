// Boardable departures per stop: a measure of how well a stop is served, used to choose which
// stops an access point keeps when more than MAX_STOPS_PER_ACCESS are in reach (access.ts).
import { NO_PICKUP, type Timetable } from '@trail-transit/shared';

/**
 * Add one day's boardable departures to `into` (indexed by stop number): for every pattern,
 * every trip counts once at each of its stops except the last, unless boarding is not allowed
 * there (NO_PICKUP). Call it for every day of a build run to get the sum over the run.
 */
export function addBoardableDepartures(
  tt: Pick<
    Timetable,
    'patternStopStart' | 'patternStops' | 'patternStopFlags' | 'patternTripStart'
  >,
  into: Float64Array | Uint32Array,
): void {
  for (let p = 0; p + 1 < tt.patternStopStart.length; p++) {
    const a = tt.patternStopStart[p] ?? 0;
    const b = tt.patternStopStart[p + 1] ?? 0;
    const trips = (tt.patternTripStart[p + 1] ?? 0) - (tt.patternTripStart[p] ?? 0);
    for (let i = a; i < b - 1; i++) {
      if (((tt.patternStopFlags[i] ?? 0) & NO_PICKUP) !== 0) continue;
      const stop = tt.patternStops[i] ?? 0;
      into[stop] = (into[stop] ?? 0) + trips;
    }
  }
}
