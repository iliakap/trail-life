import { useState, type KeyboardEvent } from 'react';
import { weekdayOf } from '@trail-transit/shared';
import { t, type MessageKey } from '../i18n.ts';
import type { Relaxation, SearchHit, SearchLeg, SearchResult } from '../protocol.ts';
import { clock, duration, km } from './format.ts';
import { shabbatCheck } from './shabbat.ts';
import { hikeLine, legLines, lineLabel, sameWayHome, stopLabel } from './legs.ts';

/** The English name to show and whether it was generated (must be marked, DESIGN §6.3). */
function displayName(h: SearchHit): { name: string; generated: boolean } {
  return h.nameEn !== undefined
    ? { name: h.nameEn, generated: h.nameEnGenerated }
    : { name: h.name, generated: h.nameGenerated };
}

/** Line labels in travel order: "405", or "Train" for rail (their names are long Hebrew). */
function lines(legs: SearchLeg[]): string {
  const names = legs.flatMap((l) =>
    l.kind !== 'ride' ? [] : [l.routeType === 2 ? lineLabel(l) : l.line],
  );
  return names.length > 0 ? names.join(' → ') : t('results.walkOnly');
}

/** Below this the margin reads as "to spare"; above it, as time "until the last ride". */
const SPARE_SHOWN_MINUTES = 180;

function TrailName({ hit }: { hit: SearchHit }) {
  const { name, generated } = displayName(hit);
  return (
    <>
      <span className={generated ? 'generated' : undefined}>{name}</span>
      {generated && <small className="tag">{t('results.generated')}</small>}
      {hit.isLoop && <small className="tag">{t('results.loop')}</small>}
    </>
  );
}

function Legs({ hit: h }: { hit: SearchHit }) {
  const same = sameWayHome(h);
  return (
    <div className="legs" data-testid="legs">
      <h3>{t('legs.out')}</h3>
      <ol>
        {legLines(h.legsOut).map((s, i) => (
          <li key={i}>{s}</li>
        ))}
        <li>{hikeLine(h)}</li>
        <li>{legLines(h.legsBack.slice(0, 1))[0]}</li>
      </ol>
      {!same && (
        <>
          <h3>{t('legs.afterHike')}</h3>
          <ol>
            {legLines(h.legsAfterHike.slice(1)).map((s, i) => (
              <li key={i}>{s}</li>
            ))}
          </ol>
        </>
      )}
      <h3>{t(same ? 'legs.wayHome' : 'legs.lastRide')}</h3>
      <ol>
        {legLines(h.legsBack.slice(1)).map((s, i) => (
          <li key={i}>{s}</li>
        ))}
      </ol>
    </div>
  );
}

function Options({ hit }: { hit: SearchHit }) {
  const n = hit.otherOptions.length;
  if (n === 0) return null;
  return (
    <details className="options">
      <summary>{n === 1 ? t('results.moreOption') : t('results.moreOptions', { n })}</summary>
      <ul>
        {hit.otherOptions.map((o) => (
          <li key={o.section}>
            {t('results.option', {
              km: km(o.trailM),
              m: Math.round(o.climbM),
              d: duration(o.hikeMinutes),
              from: stopLabel(o.startStop),
              to: stopLabel(o.endStop),
              leave: clock(o.leaveHome),
              last: clock(o.lastRideHome),
            })}
          </li>
        ))}
      </ul>
    </details>
  );
}

function Hit({ hit: h, rank, result }: { hit: SearchHit; rank: number; result: SearchResult }) {
  const departures = (legs: SearchLeg[]) =>
    legs.flatMap((l) => (l.kind === 'ride' ? [l.departure] : []));
  const caution = shabbatCheck(
    result.date,
    weekdayOf(result.date),
    departures(h.legsOut),
    departures(h.legsBack),
  );
  const [open, setOpen] = useState(false);
  const toggle = () => {
    setOpen((o) => !o);
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      toggle();
    }
  };
  return (
    <li className={open ? 'hit open' : 'hit'}>
      <div
        className="hit-card"
        role="button"
        tabIndex={0}
        aria-expanded={open}
        aria-label={open ? t('results.hideLegs') : t('results.showLegs')}
        onClick={toggle}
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
          {open ? '▴' : '▾'} {open ? t('results.hideLegs') : t('results.showLegs')}
        </div>
      </div>
      {open && <Legs hit={h} />}
      <Options hit={h} />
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

export function Results({ result }: { result: SearchResult }) {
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
            <Hit key={h.section} hit={h} rank={i + 1} result={result} />
          ))}
        </ol>
      )}
    </section>
  );
}
