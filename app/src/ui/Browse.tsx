// The results screen's browse map with its region chips, the "N trails in this area" line and a
// tapped pin's preview card. The map itself (MapLibre) loads lazily, like the detail map.
import { lazy, Suspense, useEffect, useRef, type KeyboardEvent } from 'react';
import { t, tp } from '../i18n.ts';
import type { SearchHit } from '../protocol.ts';
import type { Bounds, HoverChannel, MapView, RegionId } from './browse.ts';
import { REGIONS } from './browse.ts';
import type { BrowseMapHandle, MapCommand } from './BrowseMap.tsx';
import { duration, km } from './format.ts';
import { Icon } from './icons.tsx';
import { Swatch } from './TrailThumb.tsx';
import { displayName, TrailName } from './TrailName.tsx';

const BrowseMap = lazy(() => import('./BrowseMap.tsx'));

/** Bring a result's card into view and put the focus on it. */
function showInList(section: number) {
  const card = document.querySelector<HTMLElement>(`.hit[data-section="${String(section)}"]`);
  if (!card) return;
  const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  card.scrollIntoView({ block: 'center', behavior: reduce ? 'auto' : 'smooth' });
  card.querySelector<HTMLElement>('.hit-card')?.focus({ preventScroll: true });
}

/**
 * A tapped pin's card over the map. It takes the focus (its Open button) when it opens, and
 * gives it back (to what had it, else the map) when it closes with the focus inside.
 */
function Preview({
  hit: h,
  wide,
  onOpen,
  onClose,
}: {
  hit: SearchHit;
  wide: boolean;
  onOpen: (section: number) => void;
  onClose: () => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  const open = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const before = document.activeElement;
    const stage = root.current?.parentElement;
    open.current?.focus({ preventScroll: true });
    return () => {
      // Closed with the focus inside (now gone with it): back where it was, else the map.
      const lost =
        document.activeElement === null ||
        document.activeElement === document.body ||
        root.current?.contains(document.activeElement) === true;
      if (!lost) return;
      const back =
        before instanceof HTMLElement && before !== document.body && before.isConnected
          ? before
          : stage?.querySelector<HTMLElement>('.maplibregl-canvas');
      back?.focus({ preventScroll: true });
    };
  }, []);
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.stopPropagation();
      onClose();
    }
  };
  return (
    <div
      ref={root}
      className="browse-preview card"
      role="dialog"
      aria-label={displayName(h).name}
      data-testid="pin-preview"
      onKeyDown={onKey}
    >
      <div className="browse-preview-head">
        <Swatch colour={h.colour} />
        <span className="browse-preview-name">
          <TrailName hit={h} />
        </span>
        <button
          type="button"
          className="icon-button"
          aria-label={t('browse.close')}
          onClick={onClose}
        >
          <Icon name="close" />
        </button>
      </div>
      <p className="browse-preview-facts num">
        {km(h.trailM)} · <span className="nowrap">≈ {duration(h.hikeMinutes)}</span>
      </p>
      <p className="browse-preview-travel num">
        <Icon name="bus" />
        <span>
          {t('browse.travel', {
            out: duration(h.travelOutMinutes),
            back: duration(h.travelBackMinutes),
          })}
        </span>
      </p>
      <div className="browse-preview-actions">
        <button
          ref={open}
          type="button"
          className="button primary small"
          onClick={() => {
            onOpen(h.section);
          }}
        >
          {t('browse.open')}
        </button>
        {/* Stacked, a tap doesn't scroll the page away from the map: this does, on request. */}
        {!wide && (
          <button
            type="button"
            className="button secondary small"
            onClick={() => {
              showInList(h.section);
            }}
          >
            {t('browse.showInList')}
          </button>
        )}
      </div>
    </div>
  );
}

export type BrowseProps = {
  /** Side by side with the list (wide screens): no collapsing, the map fills the pane. */
  wide: boolean;
  hidden: boolean;
  collapsed: boolean;
  onCollapse: (collapsed: boolean) => void;
  hits: readonly SearchHit[];
  /** Trails that fit in the area (when one is set); undefined while a search runs. */
  count: number | undefined;
  area: Bounds | undefined;
  region: RegionId | undefined;
  onRegion: (region: RegionId | undefined) => void;
  origin: [number, number] | undefined;
  pinned: number | undefined;
  onPin: (section: number | undefined) => void;
  onOpen: (section: number) => void;
  hover: HoverChannel;
  pinHover: HoverChannel;
  initialView: MapView | undefined;
  initialBox: Bounds | undefined;
  command: MapCommand | undefined;
  onView: (view: MapView) => void;
  onArea: (visible: Bounds, byRegion: boolean) => void;
  onReady: (handle: BrowseMapHandle | undefined) => void;
};

export function Browse(p: BrowseProps) {
  const pinnedHit = p.hits.find((h) => h.section === p.pinned);
  const showMap = p.wide || !p.collapsed;
  return (
    <section
      className={p.wide ? 'browse wide' : 'browse'}
      hidden={p.hidden}
      aria-label={t('browse.title')}
      data-testid="browse"
    >
      <div className="browse-bar">
        {showMap && (
          <div className="region-chips" role="group" aria-label={t('browse.regions')}>
            <button
              type="button"
              className="region-chip"
              aria-pressed={p.area === undefined}
              onClick={() => {
                p.onRegion(undefined);
              }}
            >
              {t('region.all')}
            </button>
            {REGIONS.map((r) => (
              <button
                key={r.id}
                type="button"
                className="region-chip"
                aria-pressed={p.area !== undefined && p.region === r.id}
                onClick={() => {
                  p.onRegion(r.id);
                }}
              >
                {t(r.label)}
              </button>
            ))}
          </div>
        )}
        {!p.wide && (
          <button
            type="button"
            className="text-button browse-toggle"
            aria-expanded={!p.collapsed}
            onClick={() => {
              p.onCollapse(!p.collapsed);
            }}
          >
            <Icon name="map" />
            <span>{t(p.collapsed ? 'browse.showMap' : 'browse.hideMap')}</span>
          </button>
        )}
      </div>
      {p.area !== undefined && (
        <p className="browse-status" role="status" data-testid="area-status">
          <span className="num">
            {p.count === undefined ? t('form.searching') : tp('browse.inArea', p.count)}
          </span>
          <span aria-hidden="true">·</span>
          <button
            type="button"
            className="link"
            onClick={() => {
              p.onRegion(undefined);
            }}
          >
            {t('browse.showAll')}
          </button>
        </p>
      )}
      {showMap && (
        <div className="browse-stage">
          <Suspense fallback={<div className="map browse-map map-wait">{t('map.loading')}</div>}>
            <BrowseMap
              // Gestures differ side by side and stacked: a new map when the layout switches.
              key={p.wide ? 'wide' : 'narrow'}
              hits={p.hits}
              origin={p.origin}
              pinned={p.pinned}
              hover={p.hover}
              pinHover={p.pinHover}
              initialView={p.initialView}
              initialBox={p.initialBox}
              command={p.command}
              cooperative={!p.wide}
              onView={p.onView}
              onArea={p.onArea}
              onPin={p.onPin}
              onReady={p.onReady}
            />
          </Suspense>
          {pinnedHit && (
            <Preview
              // A new pin: a new card, which takes the focus again.
              key={pinnedHit.section}
              hit={pinnedHit}
              wide={p.wide}
              onOpen={p.onOpen}
              onClose={() => {
                p.onPin(undefined);
              }}
            />
          )}
        </div>
      )}
    </section>
  );
}
