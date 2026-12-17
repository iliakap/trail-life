import { useSyncExternalStore, type KeyboardEvent } from 'react';
import { weekdayOf } from '@trail-transit/shared';
import { num, t, tp } from '../i18n.ts';
import type { Relaxation, SearchHit, SearchResult } from '../protocol.ts';
import type { DataClient } from '../worker/client.ts';
import { clock, duration, km } from './format.ts';
import { Icon } from './icons.tsx';
import { LegRow } from './LegRow.tsx';
import { Swatch, TrailThumb } from './TrailThumb.tsx';
import { useSectionGeometry } from './useGeometry.ts';
import { Warnings } from './Warnings.tsx';
import { StarButton } from './Favourites.tsx';
import { isFavourite, type Favourite } from './personal.ts';
import type { HoverChannel } from './browse.ts';
import { TrailName } from './TrailName.tsx';

/** Below this the margin reads as "to spare"; above it, as time "until the last ride". */
const SPARE_SHOWN_MINUTES = 180;

/** Leave, home and the last ride, side by side (the last ride amber when the margin is short). */
export function Times({ hit: h }: { hit: SearchHit }) {
  return (
    <dl className="times num">
      <div>
        <dt>{t('times.leave')}</dt>
        <dd>
          {clock(h.leaveHome)}
          <span className="spare">{t('results.trailStart', { time: clock(h.trailStart) })}</span>
        </dd>
      </div>
      <div>
        <dt>{t('times.home')}</dt>
        <dd>≈{clock(h.homeIfLeaveAfterHike)}</dd>
      </div>
      <div>
        <dt>{t('times.lastRide')}</dt>
        <dd className={h.lastBusWarning ? 'late' : undefined}>
          {clock(h.lastRideHome)}
          <span className="spare">
            {t(h.margin < SPARE_SHOWN_MINUTES ? 'results.margin' : 'results.untilLastRide', {
              d: duration(h.margin),
            })}
          </span>
        </dd>
      </div>
    </dl>
  );
}

function Hit({
  hit: h,
  selected,
  result,
  client,
  favourites,
  hover,
  pinHover,
  onOpen,
  onToggleFavourite,
}: {
  hit: SearchHit;
  /** Open in the detail pane beside the list (wide screens), or its pin tapped on the map. */
  selected: boolean;
  hover: HoverChannel | undefined;
  pinHover: HoverChannel | undefined;
  result: SearchResult;
  client: DataClient | undefined;
  favourites: readonly Favourite[];
  onOpen: (section: number) => void;
  onToggleFavourite: (hit: SearchHit) => void;
}) {
  const geometry = useSectionGeometry(client, h.section);
  // Only the cards whose answer changes re-render as the pointer moves over the pins.
  const pinHovered = useSyncExternalStore(
    pinHover?.subscribe ?? noSubscribe,
    () => pinHover?.get() === h.section,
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
  const enter = () => {
    hover?.set(h.section);
  };
  const leave = () => {
    if (hover?.get() === h.section) hover.set(undefined);
  };
  return (
    <li
      className={`hit card${selected ? ' selected' : ''}${pinHovered ? ' pin-hovered' : ''}`}
      data-section={h.section}
      onMouseEnter={enter}
      onMouseLeave={leave}
      onFocus={enter}
      onBlur={leave}
    >
      <div
        className="hit-card"
        role="button"
        tabIndex={0}
        aria-label={t('results.openDetails')}
        onClick={open}
        onKeyDown={onKey}
      >
        <div className="hit-top">
          <TrailThumb geometry={geometry} colour={h.colour} />
          <div className="hit-meta">
            <div className="hit-name">
              <Swatch colour={h.colour} />
              <span className="hit-name-text">
                <TrailName hit={h} />
              </span>
            </div>
            <div className="hit-facts num">
              {km(h.trailM)} · {t('results.climb', { m: num(Math.round(h.climbM)) })} ·{' '}
              <span className="nowrap">≈ {duration(h.hikeMinutes)}</span>
              {h.isLoop && <> · {t('results.lap', { km: km(h.pieceLengthM) })}</>}
            </div>
            <div className="hit-sub num">{t('results.hikeNote')}</div>
          </div>
        </div>
        <LegRow hit={h} />
        <Times hit={h} />
        <div className="hit-warns">
          <Warnings hit={h} date={result.date} compact />
        </div>
        {h.otherOptions.length > 0 && (
          <div className="hit-others">
            <span>{tp('results.moreOptions', h.otherOptions.length)}</span>
            <Icon name="chevron" />
          </div>
        )}
      </div>
      <StarButton
        starred={isFavourite(favourites, h)}
        onToggle={() => {
          onToggleFavourite(h);
        }}
      />
    </li>
  );
}

const noSubscribe = () => () => undefined;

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

function Empty({
  result,
  areaTransport,
}: {
  result: SearchResult;
  areaTransport: number | undefined;
}) {
  const helpful = (result.relaxations ?? []).filter((r) => r.trails > 0);
  return (
    <div className="empty card" data-testid="empty">
      <Icon name="hike" className="empty-icon" />
      <p className="empty-title">
        {areaTransport === undefined
          ? t('results.empty')
          : t('results.emptyArea', { d: duration(areaTransport) })}
      </p>
      {weekdayOf(result.date) === 6 && <p className="hint warn">{t('results.saturday')}</p>}
      {helpful.length > 0 ? (
        <ul className="relax">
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

/** Placeholder cards while a search runs. */
export function ResultsLoading() {
  return (
    // "Searching" is announced by the app's search status line (App.tsx).
    <section className="results results-loading" aria-busy="true">
      <div className="results-head" aria-hidden="true">
        <span className="skel skel-title" />
      </div>
      <ul className="hits" aria-hidden="true">
        {[0, 1, 2].map((i) => (
          <li key={i} className="hit card skel-card">
            <div className="hit-top">
              <span className="skel skel-thumb" />
              <div className="hit-meta">
                <span className="skel skel-line wide" />
                <span className="skel skel-line" />
                <span className="skel skel-line short" />
              </div>
            </div>
            <span className="skel skel-line legs" />
            <div className="skel-times">
              <span className="skel skel-block" />
              <span className="skel skel-block" />
              <span className="skel skel-block" />
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function Results({
  result,
  openSection,
  pinned,
  areaTransport,
  stale = false,
  hover,
  pinHover,
  client,
  favourites,
  onOpen,
  onToggleFavourite,
}: {
  result: SearchResult;
  /** The section open in the detail view, if any. */
  openSection: number | undefined;
  /** The section whose pin is tapped on the browse map, if any. */
  pinned?: number | undefined;
  /** With a map area set: the transport limit searched (the empty state names both). */
  areaTransport?: number | undefined;
  /** An older answer, shown while the search for a new map area runs. */
  stale?: boolean;
  /** Tells the browse map which card is under the pointer. */
  hover?: HoverChannel | undefined;
  /** The pin under the pointer on the browse map: its card is marked. */
  pinHover?: HoverChannel | undefined;
  /** For the thumbnails' geometry. */
  client: DataClient | undefined;
  favourites: readonly Favourite[];
  onOpen: (section: number) => void;
  onToggleFavourite: (hit: SearchHit) => void;
}) {
  if (result.originStops === 0)
    return (
      <p className="card notice" role="status">
        <Icon name="location" />
        <span>{t('results.noStops')}</span>
      </p>
    );
  return (
    // Not a live region: the count is announced by the search status line (App.tsx) or the
    // map's area line (Browse.tsx), not the whole list again after every move of the map.
    <section className={stale ? 'results stale' : 'results'} aria-busy={stale}>
      <div className="results-head">
        <h2>{tp('results.title', result.hits.length)}</h2>
        {result.hits.length > 0 && <span className="results-sort">{t('results.sortNote')}</span>}
      </div>
      {result.hits.length === 0 ? (
        <Empty result={result} areaTransport={areaTransport} />
      ) : (
        <>
          <ol className="hits">
            {result.hits.map((h) => (
              <Hit
                key={h.section}
                hit={h}
                selected={
                  openSection !== undefined
                    ? h.section === openSection ||
                      h.otherOptions.some((o) => o.section === openSection)
                    : h.section === pinned
                }
                hover={hover}
                pinHover={pinHover}
                result={result}
                client={client}
                favourites={favourites}
                onOpen={onOpen}
                onToggleFavourite={onToggleFavourite}
              />
            ))}
          </ol>
          <p className="results-meta num">
            {t('results.meta', {
              ms: num(Math.round(result.elapsedMs)),
              trails: num(result.feasibleTrails),
            })}
          </p>
        </>
      )}
    </section>
  );
}
