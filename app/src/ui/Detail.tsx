// The detail view of one result: the map, the step-by-step legs, links to open the transit
// legs in Google Maps, and the other sections of the same trail. Opened from a result card
// (App.tsx keeps the open section in the URL hash, so the browser's back button closes it).
import { lazy, Suspense, useEffect, useMemo, useState } from 'react';
import { arrow, num, t, useLang } from '../i18n.ts';
import type { RideShape, SearchHit, SectionGeometry } from '../protocol.ts';
import type { DataClient } from '../worker/client.ts';
import { detailModel, googleMapsLink, mapRides, type LatLon, type Step } from './detail.ts';
import { Elevation } from './Elevation.tsx';
import { clock, duration, km } from './format.ts';
import { Icon } from './icons.tsx';
import { LinePill } from './LegRow.tsx';
import { rideBody, stopLabel } from './legs.ts';
import { Times } from './Results.tsx';
import { Swatch } from './TrailThumb.tsx';
import { TrailName } from './TrailName.tsx';
import { StarButton } from './Favourites.tsx';
import { isFavourite, type Favourite } from './personal.ts';
import { geometryOf } from './useGeometry.ts';
import { Warnings } from './Warnings.tsx';

// MapLibre is large: its own chunk, fetched when a detail view opens.
const MapView = lazy(() => import('./MapView.tsx'));

function Timeline({ title, steps }: { title: string; steps: Step[] }) {
  return (
    <section className="timeline-group">
      <h3 className="section-title">{title}</h3>
      <ol className="timeline">
        {steps.map((s, i) => (
          <li key={i} className={`step ${s.kind}`}>
            <span className="step-time num">{clock(s.start)}</span>
            <span className="step-rail" aria-hidden="true">
              <span className="step-dot" />
            </span>
            <span className="step-body">
              {s.ride ? (
                <>
                  <LinePill leg={s.ride} />
                  <span className="step-text">{rideBody(s.ride)}</span>
                </>
              ) : (
                <>
                  <Icon name={s.kind === 'hike' ? 'hike' : 'walk'} className="step-icon" />
                  <span className="step-text">{s.text}</span>
                </>
              )}
            </span>
          </li>
        ))}
      </ol>
    </section>
  );
}

type GeometryState =
  | { status: 'loading' }
  | { status: 'ready'; geometry: SectionGeometry }
  | { status: 'error'; message: string };

/** Every stop of the hit's legs, for their coordinates. */
function stopsOf(h: SearchHit): number[] {
  const stops = [h.startStop.stop, h.endStop.stop];
  for (const l of [...h.legsOut, ...h.legsBack])
    if (l.kind === 'ride') stops.push(l.from.stop, l.to.stop);
  return [...new Set(stops)];
}

export function Detail({
  client,
  hit,
  family,
  origin,
  date,
  favourites,
  onToggleFavourite,
  onBack,
  onSwitch,
}: {
  client: DataClient;
  /** The section shown. */
  hit: SearchHit;
  /** The result's best section of this trail first, then its other options. */
  family: SearchHit[];
  origin: LatLon;
  /** The service day of the result. */
  date: string;
  favourites: readonly Favourite[];
  onToggleFavourite: (hit: SearchHit) => void;
  onBack: () => void;
  onSwitch: (section: number) => void;
}) {
  const [geo, setGeo] = useState<GeometryState>({ status: 'loading' });
  useEffect(() => {
    let cancelled = false;
    setGeo({ status: 'loading' });
    geometryOf(client, hit.section, stopsOf(hit))
      .then((geometry) => {
        if (!cancelled) setGeo({ status: 'ready', geometry });
      })
      .catch((e: unknown) => {
        if (!cancelled) setGeo({ status: 'error', message: e instanceof Error ? e.message : '' });
      });
    return () => {
      cancelled = true;
    };
  }, [client, hit]);

  // The rides along their route shapes: fetched after the geometry (the first time, the shapes
  // file downloads), so the map shows straight lines until then, or for good if it fails.
  const [rideShapes, setRideShapes] = useState<(RideShape | null)[] | undefined>(undefined);
  const ready = geo.status === 'ready';
  useEffect(() => {
    setRideShapes(undefined);
    if (!ready) return;
    let cancelled = false;
    client
      .rideShapes(date, mapRides(hit))
      .then((shapes) => {
        if (!cancelled) setRideShapes(shapes);
      })
      .catch((e: unknown) => {
        console.warn('route shapes unavailable; transit legs drawn straight', e);
      });
    return () => {
      cancelled = true;
    };
  }, [client, hit, date, ready]);

  // The step texts are in the current language.
  const lang = useLang();
  const model = useMemo(() => detailModel(hit), [hit, lang]);
  const stopAt = (stop: number): LatLon | undefined => {
    const s = geo.status === 'ready' ? geo.geometry.stops.find((x) => x.stop === stop) : undefined;
    return s ? [s.lat, s.lon] : undefined;
  };
  const startC = stopAt(hit.startStop.stop);
  const endC = stopAt(hit.endStop.stop);
  const others = family.filter((o) => o.section !== hit.section);

  return (
    <section className="detail" data-testid="detail">
      <button type="button" className="back-button" name="back" onClick={onBack}>
        <Icon name="back" />
        {t('detail.back')}
      </button>
      <div className="card detail-card">
        <div className="detail-head">
          <h2 className="detail-name">
            <Swatch colour={hit.colour} />
            <span>
              <TrailName hit={hit} />
            </span>
          </h2>
          <StarButton
            starred={isFavourite(favourites, hit)}
            onToggle={() => {
              onToggleFavourite(hit);
            }}
          />
        </div>
        <p className="detail-facts num">
          {km(hit.trailM)} · {t('results.climb', { m: num(Math.round(hit.climbM)) })} ·{' '}
          <span className="nowrap">≈ {duration(hit.hikeMinutes)}</span>
          {hit.isLoop && <> · {t('results.lap', { km: km(hit.pieceLengthM) })}</>}
        </p>
        <p className="detail-sub">{t('results.hikeNote')}</p>
        <Times hit={hit} />
        <Warnings hit={hit} date={date} />
      </div>

      <div className="map-box">
        {geo.status === 'ready' && (
          <Suspense fallback={<div className="map map-wait">{t('map.loading')}</div>}>
            <MapView hit={hit} geometry={geo.geometry} origin={origin} rideShapes={rideShapes} />
          </Suspense>
        )}
        {geo.status === 'loading' && <div className="map map-wait">{t('map.loading')}</div>}
        {geo.status === 'error' && <p className="hint">{t('map.failed')}</p>}
      </div>

      {geo.status === 'ready' && (
        <div className="card">
          <Elevation geometry={geo.geometry} />
        </div>
      )}

      <div className="card legs" data-testid="legs">
        <Timeline title={t('legs.out')} steps={model.out} />
        {!model.sameWay && <Timeline title={t('legs.afterHike')} steps={model.afterHike} />}
        <Timeline
          title={t(model.sameWay ? 'legs.wayHome' : 'legs.lastRide')}
          steps={model.lastRide}
        />
        <p className="hint">
          {t('detail.times', { leave: clock(hit.leaveHome), last: clock(hit.lastRideHome) })}
        </p>
      </div>

      {startC && endC && (
        <div className="card links">
          <h3 className="section-title">{t('detail.openIn')}</h3>
          <div className="link-buttons">
            <a
              className="button secondary"
              href={googleMapsLink(origin, startC)}
              target="_blank"
              rel="noopener noreferrer"
              data-testid="link-out"
            >
              <span>{t('detail.googleOut', { stop: stopLabel(hit.startStop) })}</span>
              <Icon name="external" />
            </a>
            <a
              className="button secondary"
              href={googleMapsLink(endC, origin)}
              target="_blank"
              rel="noopener noreferrer"
              data-testid="link-back"
            >
              <span>{t('detail.googleBack', { stop: stopLabel(hit.endStop) })}</span>
              <Icon name="external" />
            </a>
          </div>
          <p className="hint">{t('detail.linkNote')}</p>
        </div>
      )}

      {others.length > 0 && (
        <div className="card others" data-testid="others">
          <h3 className="section-title">{t('detail.others')}</h3>
          <ul>
            {others.map((o) => (
              <li key={o.section}>
                <button
                  type="button"
                  className="option"
                  onClick={() => {
                    onSwitch(o.section);
                  }}
                >
                  <span className="option-main num">
                    <span className="option-route">
                      <bdi>{stopLabel(o.startStop)}</bdi> {arrow()}{' '}
                      <bdi>{stopLabel(o.endStop)}</bdi>
                    </span>
                    <span className="option-facts">
                      {km(o.trailM)} · {t('results.climb', { m: num(Math.round(o.climbM)) })} · ≈{' '}
                      {duration(o.hikeMinutes)} · {t('times.leave')} {clock(o.leaveHome)} ·{' '}
                      {t('times.lastRide')} {clock(o.lastRideHome)}
                    </span>
                  </span>
                  <Icon name="chevron" />
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
