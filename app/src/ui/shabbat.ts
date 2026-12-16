// A rough end of Shabbat for the MVP's "check this runs" caution on Saturdays. The Ministry
// feed lists some buses (e.g. Egged 825/845) on Saturday afternoons, which is probably wrong.

/**
 * APPROXIMATE end of Shabbat (nightfall) in Tel Aviv by month (index 0 = January), minutes
 * after midnight, local clock (Israel DST included). Good to roughly 10-15 minutes, and
 * deliberately not exact: it varies by city and week. Replace with a real calculation later.
 */
const SHABBAT_ENDS_BY_MONTH: readonly number[] = [
  17 * 60 + 25, // Jan
  17 * 60 + 50, // Feb
  18 * 60 + 10, // Mar
  19 * 60 + 30, // Apr
  19 * 60 + 55, // May
  20 * 60 + 10, // Jun
  20 * 60 + 10, // Jul
  19 * 60 + 50, // Aug
  19 * 60 + 10, // Sep
  18 * 60 + 10, // Oct
  17 * 60 + 10, // Nov
  17 * 60 + 15, // Dec
];

/** The approximate end of Shabbat, in minutes after midnight, on the Saturday `isoDate`. */
export function shabbatEndsApprox(isoDate: string): number {
  const month = Number(isoDate.split('-')[1] ?? 1) - 1;
  return SHABBAT_ENDS_BY_MONTH[month] ?? 17 * 60 + 30;
}

/**
 * On a Saturday (`weekday` 6), the approximate end of Shabbat when the first ride of the trip
 * leaves before it (so the card should say "check this runs"); otherwise undefined. A trip
 * without a ride (`firstRideDeparture` undefined) needs no check.
 */
export function shabbatCheck(
  isoDate: string,
  weekday: number,
  firstRideDeparture: number | undefined,
): number | undefined {
  if (weekday !== 6 || firstRideDeparture === undefined) return undefined;
  const ends = shabbatEndsApprox(isoDate);
  return firstRideDeparture < ends ? ends : undefined;
}
