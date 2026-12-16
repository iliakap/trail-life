// Times and dates as used across the data files.
//
// - A *time* is whole minutes after midnight of the service day. It can exceed 1440 for trips
//   that run past midnight but still belong to the same service day (GTFS "25:10:00").
// - A *date* is the service day. In file names and the timetable header it's the number
//   YYYYMMDD (e.g. 20261215); in manifest.json it's the ISO string "2026-12-15".

/** Parse "HH:MM" or "HH:MM:SS" (hours may exceed 23) into minutes, rounding seconds. */
export function parseTime(text: string): number {
  const m = /^(\d{1,3}):(\d{2})(?::(\d{2}))?$/.exec(text.trim());
  if (!m) throw new Error(`bad time "${text}"`);
  const [, h = '0', mi = '0', s = '0'] = m;
  return Math.round(Number(h) * 60 + Number(mi) + Number(s) / 60);
}

/** Format minutes as "HH:MM". Times past midnight show as 24:10, 25:00, ... */
export function formatTime(minutes: number): string {
  const m = Math.round(minutes);
  const sign = m < 0 ? '-' : '';
  const a = Math.abs(m);
  return `${sign}${String(Math.floor(a / 60)).padStart(2, '0')}:${String(a % 60).padStart(2, '0')}`;
}

/** 20261215 -> "2026-12-15" */
export function dateNumberToIso(date: number): string {
  const s = String(date);
  if (!/^\d{8}$/.test(s)) throw new Error(`bad date number ${String(date)}`);
  return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
}

/** "2026-12-15" -> 20261215 */
export function isoToDateNumber(iso: string): number {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) throw new Error(`bad ISO date "${iso}"`);
  return Number(iso.replaceAll('-', ''));
}

/** Day of the week of an ISO date: 0 = Sunday ... 5 = Friday, 6 = Saturday. */
export function weekdayOf(iso: string): number {
  const [y = 0, m = 1, d = 1] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay();
}
