// The leg list of a result as plain text lines (used by the detail view):
// walk → ride(s) → walk to the trail → hike → walk to the stop → ride(s) → walk home.
import { getLang, num, t } from '../i18n.ts';
import type { SearchHit, SearchLeg, SearchRideLeg, SearchStop } from '../protocol.ts';
import { clock, duration, km } from './format.ts';

/**
 * Bidi-isolate a name (U+2068 FIRST STRONG ISOLATE … U+2069 POP DIRECTIONAL ISOLATE), so a
 * Hebrew stop, line or operator name inside an English sentence keeps its own order and
 * doesn't reorder the words around it.
 */
export function isolate(text: string): string {
  return `\u2068${text}\u2069`;
}

/** A name in the current language: Hebrew, or English when known (else Hebrew). */
export function localName(he: string, en: string | undefined): string {
  return getLang() === 'he' ? he : (en ?? he);
}

/** "Stop name [12345]" (no brackets without a code). */
export function stopLabel(s: SearchStop): string {
  const name = isolate(localName(s.name, s.nameEn));
  return s.code === '' ? name : t('legs.stopCode', { name, code: s.code });
}

/** "Line 405", or "Train" (train lines are long Hebrew names). */
export function lineLabel(l: SearchRideLeg): string {
  return l.routeType === 2 ? t('results.train') : t('legs.line', { line: isolate(l.line) });
}

/** A ride without its line (shown beside it as a pill): "Egged · from A to B, arriving 09:10". */
export function rideBody(l: SearchRideLeg): string {
  const agency = getLang() === 'he' ? l.agencyHe : l.agency;
  return t(agency === '' ? 'legs.rideBodyNoAgency' : 'legs.rideBody', {
    agency: isolate(agency),
    from: stopLabel(l.from),
    to: stopLabel(l.to),
    arr: clock(l.arrival),
  });
}

export function legText(l: SearchLeg): string {
  if (l.kind === 'ride')
    return t(l.agency === '' && l.agencyHe === '' ? 'legs.rideNoAgency' : 'legs.ride', {
      line: lineLabel(l),
      agency: isolate(getLang() === 'he' ? l.agencyHe : l.agency),
      from: stopLabel(l.from),
      dep: clock(l.departure),
      to: stopLabel(l.to),
      arr: clock(l.arrival),
    });
  const d = duration(l.minutes);
  if (l.to.kind === 'origin')
    return Math.round(l.minutes) === 0
      ? t('legs.home', { time: clock(l.arrival) })
      : t('legs.walkHome', { d, time: clock(l.arrival) });
  if (l.to.kind === 'trail') return t('legs.walkToTrail', { d, km: km(l.meters) });
  if (l.from.kind === 'trail')
    return t('legs.walkFromTrail', { d, km: km(l.meters), stop: stopLabel(l.to) });
  // Home → first stop, or a change between stops.
  return t('legs.walkToStop', { d, stop: stopLabel(l.to) });
}

/** One line per leg. */
export function legLines(legs: readonly SearchLeg[]): string[] {
  return legs.map(legText);
}

/** The hike itself: "Hike 12.3 km, +450 m, est. 4 h 10 min (≈ 09:30 – 13:40)". */
export function hikeLine(h: SearchHit): string {
  return t('legs.hike', {
    km: km(h.trailM),
    m: num(Math.round(h.climbM)),
    d: duration(h.trailMinutes),
    from: clock(h.trailStart),
    to: clock(h.trailStart + h.trailMinutes),
  });
}

/** True when the earliest way home is the same journey as the last ride home. */
export function sameWayHome(h: SearchHit): boolean {
  const key = (legs: readonly SearchLeg[]) =>
    legs.map((l) => `${String(Math.round(l.departure))}-${String(Math.round(l.arrival))}`).join();
  return key(h.legsAfterHike.slice(1)) === key(h.legsBack.slice(1));
}
