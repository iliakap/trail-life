const EARTH_RADIUS_M = 6_371_008.8;

/** Great-circle distance in meters between two WGS84 points (degrees). */
export function haversineMeters(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const rad = Math.PI / 180;
  const dLat = (lat2 - lat1) * rad;
  const dLon = (lon2 - lon1) * rad;
  const a =
    Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS_M * Math.asin(Math.sqrt(a));
}

/** Meters per degree of latitude (and of longitude at the equator) used by {@link fastMeters}. */
export const METERS_PER_DEG_LAT = 110_540;
export const METERS_PER_DEG_LON_EQUATOR = 111_320;

/**
 * Equirectangular approximation of the distance in meters between two nearby points
 * (degrees). Within 0.1% of {@link haversineMeters} for the few-kilometre distances used for
 * walking, and several times faster. This is the distance used for walking transfers, stop
 * search and access walks everywhere, so the build and the app agree.
 */
export function fastMeters(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const kx = METERS_PER_DEG_LON_EQUATOR * Math.cos(((lat1 + lat2) / 2) * (Math.PI / 180));
  const dx = (lon2 - lon1) * kx;
  const dy = (lat2 - lat1) * METERS_PER_DEG_LAT;
  return Math.sqrt(dx * dx + dy * dy);
}

/** Straight-line distance × this = walking distance (TECH_DESIGN §5.1, §5.2). */
export const WALK_DETOUR = 1.3;
/** Walking speed on the detoured distance, meters per minute (4.5 km/h). */
export const WALK_METERS_PER_MINUTE = 75;

/** Walking distance in meters for a straight-line distance in meters. */
export function walkMetersFromStraight(straightMeters: number): number {
  return straightMeters * WALK_DETOUR;
}

/** Whole minutes (rounded up) to walk a straight-line distance in meters. */
export function walkMinutesFromStraight(straightMeters: number): number {
  return Math.ceil((straightMeters * WALK_DETOUR) / WALK_METERS_PER_MINUTE);
}
