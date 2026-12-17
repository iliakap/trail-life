// The detail view of one result: the map, the step-by-step legs, links to open the transit
// legs in Google Maps, and the other sections of the same trail. Opened from a result card
// (App.tsx keeps the open section in the URL hash, so the browser's back button closes it).
import { lazy, Suspense, useEffect, useMemo, useState } from 'react';
import { arrow, num, t, useLang } from '../i18n.ts';
import type { RideShape, SearchHit, SectionGeometry } from '../protocol.ts';
import type { DataClient } from '../worker/client.ts';
import { detailModel, googleMapsLink, mapRides, type LatLon, type Step } from './detail.ts';
import { clock, duration, km } from './format.ts';
import { stopLabel } from './legs.ts';
import { TrailName } from './TrailName.tsx';
import { StarButton } from './Favourites.tsx';
import { isFavourite, type Favourite } from './personal.ts';
import { Warnings } from './Warnings.tsx';

// MapLibre is large: its own chunk, fetched when a detail view opens.
const MapView = lazy(() => import('./MapView.tsx'));

function StepList({ steps }: { steps: Step[] }) {
  return (
    <ol>
      {steps.map((s, i) => (
        <li key={i} className={`step ${s.kind}`}>
          {s.text}
        </li>
      ))}
    </ol>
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
    client
      .sectionGeometry(hit.section, stopsOf(hit))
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
    <section className="box detail" data-testid="detail">
      <button type="button" className="back" name="back" onClick={onBack}>
        <span className="flip" aria-hidden="true">
          ←
        </span>{' '}
        {t('detail.back')}
      </button>
      <div className="detail-head">
        <h2 className="detail-name">
          <TrailName hit={hit} />
        </h2>
        <StarButton
          starred={isFavourite(favourites, hit)}
          onToggle={() => {
            onToggleFavourite(hit);
          }}
        />
      </div>
      <p className="detail-facts">
        {km(hit.trailM)} · {t('results.climb', { m: num(Math.round(hit.climbM)) })} ·{' '}
        {t('results.hike', { d: duration(hit.hikeMinutes) })}
        {hit.isLoop && <> · {t('results.lap', { km: km(hit.pieceLengthM) })}</>}
      </p>

      <Warnings hit={hit} date={date} />

      <div className="map-box">
        {geo.status === 'ready' && (
          <Suspense fallback={<div className="map map-wait">{t('map.loading')}</div>}>
            <MapView hit={hit} geometry={geo.geometry} origin={origin} rideShapes={rideShapes} />
          </Suspense>
        )}
        {geo.status === 'loading' && <div className="map map-wait">{t('map.loading')}</div>}
        {geo.status === 'error' && <p className="hint">{t('map.failed')}</p>}
      </div>

      <div className="legs" data-testid="legs">
        <h3>{t('legs.out')}</h3>
        <StepList steps={model.out} />
        {!model.sameWay && (
          <>
            <h3>{t('legs.afterHike')}</h3>
            <StepList steps={model.afterHike} />
          </>
        )}
        <h3>{t(model.sameWay ? 'legs.wayHome' : 'legs.lastRide')}</h3>
        <StepList steps={model.lastRide} />
        <p className="hint">
          {t('detail.times', { leave: clock(hit.leaveHome), last: clock(hit.lastRideHome) })}
        </p>
      </div>

      {startC && endC && (
        <div className="links">
          <h3>{t('detail.openIn')}</h3>
          <ul>
            <li>
              <a
                href={googleMapsLink(origin, startC)}
                target="_blank"
                rel="noopener noreferrer"
                data-testid="link-out"
              >
                {t('detail.googleOut', { stop: stopLabel(hit.startStop) })}
              </a>
            </li>
            <li>
              <a
                href={googleMapsLink(endC, origin)}
                target="_blank"
                rel="noopener noreferrer"
                data-testid="link-back"
              >
                {t('detail.googleBack', { stop: stopLabel(hit.endStop) })}
              </a>
            </li>
          </ul>
          <p className="hint">{t('detail.linkNote')}</p>
        </div>
      )}

      {others.length > 0 && (
        <div className="others" data-testid="others">
          <h3>{t('detail.others')}</h3>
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
                  {t('results.option', {
                    km: km(o.trailM),
                    m: num(Math.round(o.climbM)),
                    arrow: arrow(),
                    d: duration(o.hikeMinutes),
                    from: stopLabel(o.startStop),
                    to: stopLabel(o.endStop),
                    leave: clock(o.leaveHome),
                    last: clock(o.lastRideHome),
                  })}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
