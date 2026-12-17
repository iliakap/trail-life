import { useRef, useState, type SyntheticEvent } from 'react';
import { weekdayOf, type Manifest } from '@trail-transit/shared';
import { locale, t } from '../i18n.ts';
import { CITIES, cityName } from './cities.ts';
import { duration } from './format.ts';
import { MAX_HOME_NAME, pacePercent, PACE_STEPS, snapPace, type Home } from './personal.ts';

/** The form's inputs, as the controls hold them. */
export type FormValues = {
  /** "HH:MM" */
  departure: string;
  transportMinutes: number;
  hikeMin: number;
  hikeMax: number;
  /** Minutes, or null for no deadline. */
  homeBy: number | null;
  /** Personal speed factor (SearchParams.speedFactor): 1.2 = hikes take 20% longer. */
  pace: number;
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
  pace: 1,
};

export type Origin = {
  lat: number;
  lon: number;
  /** City id for a picked city; 'gps' for the device's location; 'home' for the saved home. */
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

/** The pace slider's label: "Brisk: hikes take 20% less time than the standard estimate". */
function paceText(pace: number): string {
  const p = pacePercent(pace);
  const name = t(p < 0 ? 'pace.brisk' : p > 0 ? 'pace.relaxed' : 'pace.average');
  if (p === 0) return t('pace.standard', { name });
  return t(p < 0 ? 'pace.faster' : 'pace.slower', { name, p: Math.abs(p) });
}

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
  /** The saved home place, if any (kept in localStorage by the App). */
  home: Home | undefined;
  onHome: (h: Home | undefined) => void;
  canSearch: boolean;
  searching: boolean;
  onSearch: () => void;
}) {
  const { values: v, onValues, origin, home } = props;
  const homeName = home ? home.name || t('home.name') : '';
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
              if (e.target.value === 'home' && home) {
                props.onOrigin({ lat: home.lat, lon: home.lon, source: 'home' });
                return;
              }
              const c = CITIES.find((x) => x.id === e.target.value);
              props.onOrigin(c ? { lat: c.lat, lon: c.lon, source: c.id } : undefined);
            }}
          >
            <option value="">{t('location.choose')}</option>
            {home && (
              <option value="home" data-testid="home-option">
                {homeName}
              </option>
            )}
            {CITIES.map((c) => (
              <option key={c.id} value={c.id}>
                {cityName(c)}
              </option>
            ))}
          </select>
        </label>
        {origin && origin.source !== 'home' && (
          <button
            type="button"
            name="saveHome"
            className="small"
            onClick={() => {
              props.onHome({ name: home?.name ?? '', lat: origin.lat, lon: origin.lon });
              props.onOrigin({ lat: origin.lat, lon: origin.lon, source: 'home' });
            }}
          >
            {t('home.save')}
          </button>
        )}
        {origin?.source === 'home' && home && (
          <div className="home-edit">
            <p className="hint" role="status">
              {t('home.using', { name: homeName })} {t('home.saved')}
            </p>
            <label className="field">
              <span>{t('home.rename')}</span>
              <input
                type="text"
                name="homeName"
                maxLength={MAX_HOME_NAME}
                placeholder={t('home.name')}
                value={home.name}
                onChange={(e) => {
                  props.onHome({ ...home, name: e.target.value });
                }}
              />
            </label>
            <button
              type="button"
              name="clearHome"
              className="small"
              onClick={() => {
                props.onHome(undefined);
                props.onOrigin(undefined);
              }}
            >
              {t('home.clear')}
            </button>
          </div>
        )}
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

      <div className="field pace">
        <label htmlFor="pace">{t('pace.label')}</label>
        <input
          id="pace"
          type="range"
          name="pace"
          min={0}
          max={PACE_STEPS.length - 1}
          step={1}
          value={PACE_STEPS.indexOf(snapPace(v.pace))}
          aria-valuetext={paceText(v.pace)}
          onChange={(e) => {
            set({ pace: PACE_STEPS[Number(e.target.value)] ?? 1 });
          }}
        />
        <div className="pace-ends" aria-hidden="true">
          <span>{t('pace.brisk')}</span>
          <span>{t('pace.average')}</span>
          <span>{t('pace.relaxed')}</span>
        </div>
        <span className="hint" data-testid="pace-text">
          {paceText(v.pace)}
        </span>
      </div>

      <button type="submit" name="search" className="primary" disabled={!props.canSearch}>
        {props.searching ? t('form.searching') : t('form.search')}
      </button>
      {!origin && <p className="hint">{t('form.needOrigin')}</p>}
    </form>
  );
}
