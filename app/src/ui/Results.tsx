import type { KeyboardEvent } from 'react';
import { weekdayOf } from '@trail-transit/shared';
import { arrow, num, t, tp } from '../i18n.ts';
import type { Relaxation, SearchHit, SearchLeg, SearchResult } from '../protocol.ts';
import { clock, duration, km } from './format.ts';
import { lineLabel } from './legs.ts';
import { Warnings } from './Warnings.tsx';
import { StarButton } from './Favourites.tsx';
import { isFavourite, type Favourite } from './personal.ts';
import { TrailName } from './TrailName.tsx';

/** Line labels in travel order: "405", or "Train" for rail (their names are long Hebrew). */
function lines(legs: SearchLeg[]): string {
  const names = legs.flatMap((l) =>
    l.kind !== 'ride' ? [] : [l.routeType === 2 ? lineLabel(l) : l.line],
  );
  return names.length > 0 ? names.join(` ${arrow()} `) : t('results.walkOnly');
}

/** Below this the margin reads as "to spare"; above it, as time "until the last ride". */
const SPARE_SHOWN_MINUTES = 180;

function Hit({
  hit: h,
  rank,
  result,
  favourites,
  onOpen,
  onToggleFavourite,
}: {
  hit: SearchHit;
  rank: number;
  result: SearchResult;
  favourites: readonly Favourite[];
  onOpen: (section: number) => void;
  onToggleFavourite: (hit: SearchHit) => void;
}) {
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
          {km(h.trailM)} · {t('results.climb', { m: num(Math.round(h.climbM)) })} ·{' '}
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
        <Warnings hit={h} date={result.date} />
        <div className="hit-more" aria-hidden="true">
          {t('results.openDetails')} <span className="flip">›</span>
        </div>
      </div>
      <StarButton
        starred={isFavourite(favourites, h)}
        onToggle={() => {
          onToggleFavourite(h);
        }}
      />
      {h.otherOptions.length > 0 && (
        <div className="hit-others">{tp('results.moreOptions', h.otherOptions.length)}</div>
      )}
    </li>
  );
}

function relaxationText(r: Relaxation): string {
  const n = r.trails;
  switch (r.kind) {
    case 'transport':
      return tp('results.relaxTransport', n, { d: duration(r.maxTransportMinutes) });
    case 'hikeRange':
      return tp('results.relaxHikeRange', n, {
        min: duration(r.hikeMinutes.min),
        max: duration(r.hikeMinutes.max),
      });
    case 'homeBy':
      return tp('results.relaxHomeBy', n, {
        time: r.homeBy === 24 * 60 ? t('form.midnight').toLowerCase() : clock(r.homeBy),
      });
    case 'departure':
      return tp('results.relaxDeparture', n, { time: clock(r.earliestDeparture) });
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
  favourites,
  onOpen,
  onToggleFavourite,
}: {
  result: SearchResult;
  favourites: readonly Favourite[];
  onOpen: (section: number) => void;
  onToggleFavourite: (hit: SearchHit) => void;
}) {
  if (result.originStops === 0)
    return (
      <p className="box" role="status">
        {t('results.noStops')}
      </p>
    );
  return (
    <section className="box results" aria-live="polite">
      <h2>{tp('results.title', result.hits.length)}</h2>
      <p className="hint" hidden={result.hits.length === 0}>
        {t('results.meta', {
          ms: num(Math.round(result.elapsedMs)),
          trails: num(result.feasibleTrails),
        })}
      </p>
      {result.hits.length === 0 ? (
        <Empty result={result} />
      ) : (
        <ol className="hits">
          {result.hits.map((h, i) => (
            <Hit
              key={h.section}
              hit={h}
              rank={i + 1}
              result={result}
              favourites={favourites}
              onOpen={onOpen}
              onToggleFavourite={onToggleFavourite}
            />
          ))}
        </ol>
      )}
    </section>
  );
}
