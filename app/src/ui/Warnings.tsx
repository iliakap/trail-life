import { weekdayOf } from '@trail-transit/shared';
import { t } from '../i18n.ts';
import type { SearchHit, SearchLeg } from '../protocol.ts';
import { clock } from './format.ts';
import { Icon } from './icons.tsx';
import { shabbatCheck } from './shabbat.ts';

const departures = (legs: SearchLeg[]) =>
  legs.flatMap((l) => (l.kind === 'ride' ? [l.departure] : []));

/** The last-bus warning and the Shabbat "check this runs" caution of a hit (card and detail). */
export function Warnings({
  hit: h,
  date,
  compact = false,
}: {
  hit: SearchHit;
  date: string;
  /** A result card: short pills (the card's times already show the last ride and margin). */
  compact?: boolean;
}) {
  const caution = shabbatCheck(
    date,
    weekdayOf(date),
    departures(h.legsOut),
    departures(h.legsBack),
  );
  return (
    <>
      {h.lastBusWarning && (
        <div className={compact ? 'hit-warn pill-warn' : 'hit-warn'}>
          <Icon name="warning" />
          {compact
            ? t(h.isFriday ? 'results.lastBusShabbatShort' : 'results.lastBusShort')
            : t(h.isFriday ? 'results.lastBusShabbat' : 'results.lastBus', {
                time: clock(h.lastRideHome),
              })}
        </div>
      )}
      {caution !== undefined && (
        <div className={compact ? 'hit-warn pill-warn' : 'hit-warn'}>
          <Icon name="clock" />
          {t(caution.kind === 'ends' ? 'results.checkRuns' : 'results.checkRunsStarts', {
            time: clock(caution.time),
          })}
        </div>
      )}
    </>
  );
}
