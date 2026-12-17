// The results screen's browse map with its region chips, the "N trails in this area" line and a
// tapped pin's preview card. The map itself (MapLibre) loads lazily, like the detail map.
import { lazy, Suspense } from 'react';
import { t, tp } from '../i18n.ts';
import type { SearchHit } from '../protocol.ts';
import type { Bounds, HoverChannel, MapView, RegionId } from './browse.ts';
import { REGIONS } from './browse.ts';
import type { MapCommand } from './BrowseMap.tsx';
import { duration, km } from './format.ts';
import { Icon } from './icons.tsx';
import { Swatch } from './TrailThumb.tsx';
import { TrailName } from './TrailName.tsx';

const BrowseMap = lazy(() => import('./BrowseMap.tsx'));

function Preview({
  hit: h,
  onOpen,
  onClose,
}: {
  hit: SearchHit;
  onOpen: (section: number) => void;
  onClose: () => void;
}) {
  return (
    <div className="browse-preview card" data-testid="pin-preview">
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
      <button
        type="button"
        className="button primary small"
        onClick={() => {
          onOpen(h.section);
        }}
      >
        {t('browse.open')}
      </button>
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
  initialView: MapView | undefined;
  command: MapCommand | undefined;
  onView: (view: MapView) => void;
  onArea: (visible: Bounds, byRegion: boolean) => void;
  onReady: (ready: boolean) => void;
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
              initialView={p.initialView}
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
              hit={pinnedHit}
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
