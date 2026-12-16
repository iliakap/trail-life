// A rough Shabbat window for the MVP's "check this runs" cautions. The Ministry feed lists some
// buses (e.g. Egged 825/845) on Saturday afternoons, which is probably wrong, and Friday
// service runs past candle-lighting in places. All times are approximate (Tel Aviv, by month,
// biased to warn too often rather than too rarely); replace with a real calculation later.

/**
 * Per month (index 0 = January), in Israel STANDARD time (UTC+2), minutes after midnight:
 * sunset + 50 min for the end of Shabbat, and sunset - 25 min for candle-lighting (the
 * custom is 18 min). Add an hour while daylight saving time is in force (see isIsraelDst).
 */
const hm = (h: number, m: number) => h * 60 + m;
const ENDS_STD: readonly number[] = [
  hm(17, 40), // Jan
  hm(18, 10), // Feb
  hm(18, 35), // Mar
  hm(19, 0), // Apr
  hm(19, 25), // May
  hm(19, 40), // Jun
  hm(19, 40), // Jul
  hm(19, 20), // Aug
  hm(18, 50), // Sep
  hm(18, 15), // Oct
  hm(17, 45), // Nov
  hm(17, 30), // Dec
];
const CANDLES_STD: readonly number[] = [
  hm(16, 30), // Jan
  hm(16, 55), // Feb
  hm(17, 20), // Mar
  hm(17, 45), // Apr
  hm(18, 10), // May
  hm(18, 25), // Jun
  hm(18, 25), // Jul
  hm(18, 5), // Aug
  hm(17, 35), // Sep
  hm(17, 0), // Oct
  hm(16, 30), // Nov
  hm(16, 15), // Dec
];

const DAY_MS = 86_400_000;

function utcDay(isoDate: string): number {
  const [y = 0, m = 1, d = 1] = isoDate.split('-').map(Number);
  return Date.UTC(y, m - 1, d);
}

/** The last Sunday of `month` (1-12) as a UTC day number in ms. */
function lastSunday(year: number, month: number): number {
  const last = new Date(Date.UTC(year, month, 0));
  return last.getTime() - last.getUTCDay() * DAY_MS;
}

/**
 * Whether Israel's daylight saving time is in force on `isoDate`: from the Friday before the
 * last Sunday of March until the last Sunday of October (when it ends at 02:00).
 */
export function isIsraelDst(isoDate: string): boolean {
  const day = utcDay(isoDate);
  const year = new Date(day).getUTCFullYear();
  return day >= lastSunday(year, 3) - 2 * DAY_MS && day < lastSunday(year, 10);
}

function approx(table: readonly number[], isoDate: string): number {
  const month = Number(isoDate.split('-')[1] ?? 1) - 1;
  return (table[month] ?? hm(17, 30)) + (isIsraelDst(isoDate) ? 60 : 0);
}

/** The approximate end of Shabbat on the Saturday `isoDate`, minutes after midnight. */
export function shabbatEndsApprox(isoDate: string): number {
  return approx(ENDS_STD, isoDate);
}

/** The approximate start of Shabbat (candle-lighting) on the Friday `isoDate`. */
export function shabbatStartsApprox(isoDate: string): number {
  return approx(CANDLES_STD, isoDate);
}

export type ShabbatCaution = { kind: 'ends' | 'starts'; time: number };

/**
 * The "check this runs" caution for a trip, or undefined.
 * - Saturday: the first ride of the way out (`outDepartures[0]`) leaves before Shabbat ends.
 * - Friday: any ride, out or back, leaves after candle-lighting. Departures are minutes of the
 *   service day, so Friday-service trips past 24:00 count too (they are after candle-lighting).
 * A trip without rides needs no check.
 */
export function shabbatCheck(
  isoDate: string,
  weekday: number,
  outDepartures: readonly number[],
  backDepartures: readonly number[] = [],
): ShabbatCaution | undefined {
  if (weekday === 6) {
    const first = outDepartures[0];
    const ends = shabbatEndsApprox(isoDate);
    return first !== undefined && first < ends ? { kind: 'ends', time: ends } : undefined;
  }
  if (weekday === 5) {
    const starts = shabbatStartsApprox(isoDate);
    return [...outDepartures, ...backDepartures].some((d) => d >= starts)
      ? { kind: 'starts', time: starts }
      : undefined;
  }
  return undefined;
}
