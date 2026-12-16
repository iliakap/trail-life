// Display formats for times, durations and distances (the wording and numbers follow i18n.ts).
import { formatTime } from '@trail-transit/shared';
import { num, t } from '../i18n.ts';

/** A time of the service day: "08:05", or "00:40 (next day)" past midnight. */
export function clock(minutes: number): string {
  const m = Math.round(minutes);
  return m >= 1440 ? t('time.nextDay', { time: formatTime(m - 1440) }) : formatTime(m);
}

/** "45 min", "3 h", "5 h 10 min". */
export function duration(minutes: number): string {
  const m = Math.max(0, Math.round(minutes));
  const h = Math.floor(m / 60);
  const r = m % 60;
  if (h === 0) return t('duration.min', { m: r });
  if (r === 0) return t('duration.h', { h });
  return t('duration.hMin', { h, m: r });
}

/** "12.3 km" / "12.3 ק״מ" */
export function km(meters: number): string {
  return t('distance.km', { km: num(meters / 1000, 1, true) });
}

/** "HH:MM" from an <input type="time"> to minutes, or undefined. */
export function parseClock(value: string): number | undefined {
  const m = /^(\d{2}):(\d{2})$/.exec(value);
  if (!m) return undefined;
  return Number(m[1]) * 60 + Number(m[2]);
}
