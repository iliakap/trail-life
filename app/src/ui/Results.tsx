import type { KeyboardEvent } from 'react';
import { weekdayOf } from '@trail-transit/shared';
import { t, type MessageKey } from '../i18n.ts';
import type { Relaxation, SearchHit, SearchLeg, SearchResult } from '../protocol.ts';
import { clock, duration, km } from './format.ts';
import { shabbatCheck } from './shabbat.ts';
import { lineLabel } from './legs.ts';
import { TrailName } from './TrailName.tsx';

/** Line labels in travel order: "405", or "Train" for rail (their names are long Hebrew). */
function lines(legs: SearchLeg[]): string {
  const names = legs.flatMap((l) =>
    l.kind !== 'ride' ? [] : [l.routeType === 2 ? lineLabel(l) : l.line],
  );
  return names.length > 0 ? names.join(' → ') : t('results.walkOnly');
}

/** Below this the margin reads as "to spare"; above it, as time "until the last ride". */
const SPARE_SHOWN_MINUTES = 180;

function Hit({
  hit: h,
  rank,
  result,
  onOpen,
}: {
  hit: SearchHit;
  rank: number;
  result: SearchResult;
  onOpen: (section: number) => void;
}) {
  const departures = (legs: SearchLeg[]) =>
    legs.flatMap((l) => (l.kind === 'ride' ? [l.departure] : []));
  const caution = shabbatCheck(
    result.date,
    weekdayOf(result.date),
    departures(h.legsOut),
    departures(h.legsBack),
  );
  const open = () => {
    onOpen(h.section);
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      open();
    }
  };
  return (
    <li className="hit">
      <div
        className="hit-card"
        role="button"
        tabIndex={0}
        aria-label={t('results.openDetails')}
        onClick={open}
        onKeyDown={onKey}
      >
        <div className="hit-name">
          <span className="rank">{rank}.</span> <TrailName hit={h} />
        </div>
        <div className="hit-facts">
          {km(h.trailM)} · {t('results.climb', { m: Math.round(h.climbM) })} ·{' '}
          {t('results.hike', { d: duration(h.hikeMinutes) })}
          {h.isLoop && <> · {t('results.lap', { km: km(h.pieceLengthM) })}</>}
        </div>
        <div className="hit-times">
          {t('results.leave', { time: clock(h.leaveHome) })} ·{' '}
          {t('results.trailStart', { time: clock(h.trailStart) })}
        </div>
        <div className="hit-times">
          {t('results.lastRide', { time: clock(h.lastRideHome) })} ·{' '}
          {t(h.margin < SPARE_SHOWN_MINUTES ? 'results.margin' : 'results.untilLastRide', {
            d: duration(h.margin),
          })}
        </div>
        <div className="hit-times">
          {t('results.homeAfterHike', { time: clock(h.homeIfLeaveAfterHike) })}
        </div>
        <div className="hit-lines">
          <bdi>{t('results.lines', { out: lines(h.legsOut), back: lines(h.legsBack) })}</bdi>
        </div>
        {h.lastBusWarning && (
          <div className="hit-warn">
            {t(h.isFriday ? 'results.lastBusShabbat' : 'results.lastBus', {
              time: clock(h.lastRideHome),
            })}
          </div>
        )}
        {caution !== undefined && (
          <div className="hit-warn">
            {t(caution.kind === 'ends' ? 'results.checkRuns' : 'results.checkRunsStarts', {
              time: clock(caution.time),
            })}
          </div>
        )}
        <div className="hit-more" aria-hidden="true">
          {t('results.openDetails')} ›
        </div>
      </div>
      {h.otherOptions.length > 0 && (
        <div className="hit-others">
          {h.otherOptions.length === 1
            ? t('results.moreOption')
            : t('results.moreOptions', { n: h.otherOptions.length })}
        </div>
      )}
    </li>
  );
}

function relaxationText(r: Relaxation): string {
  const n = r.trails;
  const k = (base: string) => `${base}.${n === 1 ? 'one' : 'other'}` as MessageKey;
  switch (r.kind) {
    case 'transport':
      return t(k('results.relaxTransport'), { n, d: duration(r.maxTransportMinutes) });
    case 'hikeRange':
      return t(k('results.relaxHikeRange'), {
        n,
        min: duration(r.hikeMinutes.min),
        max: duration(r.hikeMinutes.max),
      });
    case 'homeBy':
      return t(k('results.relaxHomeBy'), {
        n,
        time: r.homeBy === 24 * 60 ? t('form.midnight').toLowerCase() : clock(r.homeBy),
      });
    case 'departure':
      return t(k('results.relaxDeparture'), { n, time: clock(r.earliestDeparture) });
  }
}

function Empty({ result }: { result: SearchResult }) {
  const helpful = (result.relaxations ?? []).filter((r) => r.trails > 0);
  return (
    <div className="empty" data-testid="empty">
      <p>{t('results.empty')}</p>
      {weekdayOf(result.date) === 6 && <p className="hint warn">{t('results.saturday')}</p>}
      {helpful.length > 0 ? (
        <ul>
          {helpful.map((r) => (
            <li key={r.kind}>{relaxationText(r)}</li>
          ))}
        </ul>
      ) : (
        <>
          <p>{t('results.emptyTry')}</p>
          {result.relaxations && <p className="hint">{t('results.relaxNone')}</p>}
        </>
      )}
    </div>
  );
}

export function Results({
  result,
  onOpen,
}: {
  result: SearchResult;
  onOpen: (section: number) => void;
}) {
  if (result.originStops === 0)
    return (
      <p className="box" role="status">
        {t('results.noStops')}
      </p>
    );
  return (
    <section className="box results" aria-live="polite">
      <h2>{t('results.title', { n: result.hits.length })}</h2>
      <p className="hint" hidden={result.hits.length === 0}>
        {t('results.meta', {
          ms: Math.round(result.elapsedMs),
          trails: result.feasibleTrails,
        })}
      </p>
      {result.hits.length === 0 ? (
        <Empty result={result} />
      ) : (
        <ol className="hits">
          {result.hits.map((h, i) => (
            <Hit key={h.section} hit={h} rank={i + 1} result={result} onOpen={onOpen} />
          ))}
        </ol>
      )}
    </section>
  );
}
