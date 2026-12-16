import { t } from '../i18n.ts';
import type { SearchHit, SearchLeg, SearchResult } from '../protocol.ts';
import { clock, duration, km } from './format.ts';

/** The English name to show and whether it was generated (must be marked, DESIGN §6.3). */
function displayName(h: SearchHit): { name: string; generated: boolean } {
  return h.nameEn !== undefined
    ? { name: h.nameEn, generated: h.nameEnGenerated }
    : { name: h.name, generated: h.nameGenerated };
}

/** Line labels in travel order: the number, or "Train" for rail (their names are long Hebrew). */
function lines(legs: SearchLeg[]): string {
  const names = legs.flatMap((l) =>
    l.kind !== 'ride' ? [] : [l.routeType === 2 ? t('results.train') : l.line],
  );
  return names.length > 0 ? names.join(' → ') : t('results.walkOnly');
}

/** Below this the margin reads as "to spare"; above it, as time "until the last ride". */
const SPARE_SHOWN_MINUTES = 180;

function Hit({ hit: h, rank }: { hit: SearchHit; rank: number }) {
  const { name, generated } = displayName(h);
  return (
    <li className="hit">
      <div className="hit-name">
        <span className="rank">{rank}.</span>{' '}
        <span className={generated ? 'generated' : undefined}>{name}</span>
        {generated && <small className="tag">{t('results.generated')}</small>}
      </div>
      <div className="hit-facts">
        {km(h.trailM)} · {t('results.climb', { m: Math.round(h.climbM) })} ·{' '}
        {t('results.hike', { d: duration(h.hikeMinutes) })}
      </div>
      <div className="hit-times">
        {t('results.leave', { time: clock(h.leaveHome) })} ·{' '}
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
    </li>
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
      <p className="hint">
        {t('results.meta', {
          ms: Math.round(result.elapsedMs),
          pieces: result.feasiblePieces,
        })}
      </p>
      {result.hits.length === 0 ? (
        <p>{t('results.empty')}</p>
      ) : (
        <ol className="hits">
          {result.hits.map((h, i) => (
            <Hit key={h.section} hit={h} rank={i + 1} />
          ))}
        </ol>
      )}
    </section>
  );
}
