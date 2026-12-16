import { useRef, useState, type SyntheticEvent } from 'react';
import { weekdayOf, type Manifest } from '@trail-transit/shared';
import { locale, t } from '../i18n.ts';
import { CITIES, cityName } from './cities.ts';
import { duration } from './format.ts';

/** The form's inputs, as the controls hold them. */
export type FormValues = {
  /** "HH:MM" */
  departure: string;
  transportMinutes: number;
  hikeMin: number;
  hikeMax: number;
  /** Minutes, or null for no deadline. */
  homeBy: number | null;
};

/**
 * The default "home by", minutes after midnight: one of HOME_BY_OPTIONS, or null for any time
 * (the last ride of the day).
 */
export const DEFAULT_HOME_BY: number | null = 23 * 60;

export const DEFAULT_FORM: FormValues = {
  departure: '08:00',
  transportMinutes: 120,
  hikeMin: 180,
  hikeMax: 360,
  homeBy: DEFAULT_HOME_BY,
};

export type Origin = {
  lat: number;
  lon: number;
  /** City id for a picked city; 'gps' for the device's location. */
  source: string;
  /** Accuracy in meters, for 'gps'. */
  accuracyM?: number;
};

const TRANSPORT_OPTIONS = [30, 45, 60, 90, 120, 150, 180, 240];
const HIKE_OPTIONS = [60, 120, 180, 240, 300, 360, 420, 480, 600];
const HOME_BY_OPTIONS = [16, 17, 18, 19, 20, 21, 22, 23, 24].map((h) => h * 60);

/** "Tue 2026-12-15", the weekday in the current language. */
export function dateLabel(iso: string): string {
  const weekday = new Intl.DateTimeFormat(locale(), { weekday: 'short', timeZone: 'UTC' });
  return `${weekday.format(new Date(`${iso}T00:00:00Z`))} ${iso}`;
}

type GeoState = 'idle' | 'locating' | 'denied' | 'unavailable' | 'failed';

/** Ask the device for its position. Resolves with an Origin, or rejects with the GeoState to show. */
function locate(): Promise<Origin> {
  return new Promise((resolve, reject) => {
    if (typeof navigator === 'undefined' || !('geolocation' in navigator)) {
      reject(new Error('unavailable'));
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        resolve({
          lat: pos.coords.latitude,
          lon: pos.coords.longitude,
          source: 'gps',
          accuracyM: pos.coords.accuracy,
        });
      },
      (err) => {
        reject(new Error(err.code === err.PERMISSION_DENIED ? 'denied' : 'failed'));
      },
      { enableHighAccuracy: false, timeout: 15000, maximumAge: 10 * 60 * 1000 },
    );
  });
}

export function SearchForm(props: {
  manifest: Manifest;
  date: string;
  onDate: (date: string) => void;
  values: FormValues;
  onValues: (v: FormValues) => void;
  origin: Origin | undefined;
  onOrigin: (o: Origin | undefined) => void;
  canSearch: boolean;
  searching: boolean;
  onSearch: () => void;
}) {
  const { values: v, onValues, origin } = props;
  const [geo, setGeo] = useState<GeoState>('idle');
  const citySelect = useRef<HTMLSelectElement>(null);
  const set = (patch: Partial<FormValues>) => {
    onValues({ ...v, ...patch });
  };

  const useMyLocation = () => {
    setGeo('locating');
    locate()
      .then((o) => {
        setGeo('idle');
        props.onOrigin(o);
      })
      .catch((e: unknown) => {
        const state = e instanceof Error ? (e.message as GeoState) : 'failed';
        setGeo(state);
        // Fall back to the city list.
        if (origin?.source === 'gps') props.onOrigin(undefined);
        citySelect.current?.focus();
      });
  };

  const submit = (e: SyntheticEvent) => {
    e.preventDefault();
    if (props.canSearch) props.onSearch();
  };

  const geoMessage =
    geo === 'denied'
      ? t('location.denied')
      : geo === 'unavailable'
        ? t('location.unavailable')
        : geo === 'failed'
          ? t('location.failed')
          : undefined;

  return (
    <form className="box form" onSubmit={submit}>
      <label className="field">
        <span>{t('date.label')}</span>
        {/* Only the manifest's days can be chosen. */}
        <select
          name="date"
          value={props.date}
          onChange={(e) => {
            props.onDate(e.target.value);
          }}
        >
          {props.manifest.days.map((d) => (
            <option key={d.date} value={d.date}>
              {dateLabel(d.date)}
            </option>
          ))}
        </select>
        {props.date !== '' && weekdayOf(props.date) === 6 && (
          <span className="hint warn" data-testid="saturday">
            {t('results.saturday')}
          </span>
        )}
      </label>

      <fieldset className="field location">
        <legend>{t('location.label')}</legend>
        <button
          type="button"
          name="locate"
          onClick={useMyLocation}
          disabled={geo === 'locating'}
          className={origin?.source === 'gps' ? 'selected' : undefined}
        >
          {geo === 'locating' ? t('location.locating') : t('location.useMine')}
        </button>
        {origin?.source === 'gps' && (
          <p className="hint" role="status">
            {t('location.using', { m: Math.round(origin.accuracyM ?? 0) })}
          </p>
        )}
        {geoMessage && (
          <p className="hint warn" role="alert" data-testid="geo-fallback">
            {geoMessage}
          </p>
        )}
        <label className="field">
          <span>{t('location.city')}</span>
          <select
            ref={citySelect}
            name="city"
            value={origin && origin.source !== 'gps' ? origin.source : ''}
            onChange={(e) => {
              const c = CITIES.find((x) => x.id === e.target.value);
              props.onOrigin(c ? { lat: c.lat, lon: c.lon, source: c.id } : undefined);
            }}
          >
            <option value="">{t('location.choose')}</option>
            {CITIES.map((c) => (
              <option key={c.id} value={c.id}>
                {cityName(c)}
              </option>
            ))}
          </select>
        </label>
      </fieldset>

      <div className="row">
        <label className="field">
          <span>{t('form.departure')}</span>
          <input
            type="time"
            name="departure"
            required
            value={v.departure}
            onChange={(e) => {
              set({ departure: e.target.value });
            }}
          />
        </label>
        <label className="field">
          <span>{t('form.homeBy')}</span>
          <select
            name="homeBy"
            value={v.homeBy ?? ''}
            onChange={(e) => {
              set({ homeBy: e.target.value === '' ? null : Number(e.target.value) });
            }}
          >
            <option value="">{t('form.homeByAny')}</option>
            {HOME_BY_OPTIONS.map((m) => (
              <option key={m} value={m}>
                {m === 1440 ? t('form.midnight') : `${String(m / 60)}:00`}
              </option>
            ))}
          </select>
        </label>
      </div>

      <label className="field">
        <span>{t('form.transport')}</span>
        <select
          name="transport"
          value={v.transportMinutes}
          onChange={(e) => {
            set({ transportMinutes: Number(e.target.value) });
          }}
        >
          {TRANSPORT_OPTIONS.map((m) => (
            <option key={m} value={m}>
              {duration(m)}
            </option>
          ))}
        </select>
      </label>

      <div className="row">
        <label className="field">
          <span>{t('form.hikeMin')}</span>
          <select
            name="hikeMin"
            value={v.hikeMin}
            onChange={(e) => {
              const m = Number(e.target.value);
              set({ hikeMin: m, hikeMax: Math.max(m, v.hikeMax) });
            }}
          >
            {HIKE_OPTIONS.map((m) => (
              <option key={m} value={m}>
                {duration(m)}
              </option>
            ))}
          </select>
        </label>
        <label className="field">
          <span>{t('form.hikeMax')}</span>
          <select
            name="hikeMax"
            value={v.hikeMax}
            onChange={(e) => {
              const m = Number(e.target.value);
              set({ hikeMax: m, hikeMin: Math.min(m, v.hikeMin) });
            }}
          >
            {HIKE_OPTIONS.map((m) => (
              <option key={m} value={m}>
                {duration(m)}
              </option>
            ))}
          </select>
        </label>
      </div>

      <button type="submit" name="search" className="primary" disabled={!props.canSearch}>
        {props.searching ? t('form.searching') : t('form.search')}
      </button>
      {!origin && <p className="hint">{t('form.needOrigin')}</p>}
    </form>
  );
}
