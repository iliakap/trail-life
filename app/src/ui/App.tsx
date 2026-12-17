import { useCallback, useEffect, useRef, useState } from 'react';
import { DEFAULT_RESULT_LIMIT, type Manifest } from '@trail-transit/shared';
import { fetchManifest } from '../loader/engine.ts';
import { setLang, t, useLang } from '../i18n.ts';
import type {
  ErrorKind,
  LoadProgress,
  LoadSummary,
  SearchHit,
  SearchParams,
  SearchResult,
  WorkerErrorInfo,
} from '../protocol.ts';
import { useUpdateReady, whenControlled } from '../pwa.ts';
import { createDataClient, isCancelled, WorkerError, type DataClient } from '../worker/client.ts';
import { About } from './About.tsx';
import { Detail } from './Detail.tsx';
import { Favourites, type FavouriteNote } from './Favourites.tsx';
import { Footer } from './Footer.tsx';
import { clock, parseClock } from './format.ts';
import { LoadStatus, type LoadState } from './LoadStatus.tsx';
import {
  loadFavourites,
  loadHome,
  loadPace,
  matchFavourite,
  saveFavourites,
  saveHome,
  savePace,
  toggleFavourite,
  type Favourite,
  type Home,
} from './personal.ts';
import { Results } from './Results.tsx';
import { DEFAULT_FORM, SearchForm, type FormValues, type Origin } from './SearchForm.tsx';
import { Summary } from './Summary.tsx';
import { useOnline } from './useOnline.ts';

/** `data/manifest.json` next to the page (dev: served from the data folder, see vite.config.ts). */
const MANIFEST_URL = new URL('data/manifest.json', document.baseURI).href;

/** The device's date, "YYYY-MM-DD" (the app assumes it runs on Israel time). */
function today(): string {
  const d = new Date();
  return `${String(d.getFullYear())}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** Minutes after midnight now, on the device's clock. */
function nowMinutes(): number {
  const d = new Date();
  return d.getHours() * 60 + d.getMinutes();
}

/** Today if the build covers it, else the first available day. */
function defaultDate(manifest: Manifest): string {
  const t0 = today();
  return manifest.days.find((x) => x.date >= t0)?.date ?? manifest.days[0]?.date ?? '';
}

function toError(e: unknown): WorkerErrorInfo {
  if (e instanceof WorkerError) return e.info;
  const kind: ErrorKind = e instanceof Error && 'kind' in e ? (e.kind as ErrorKind) : 'unknown';
  return { kind, message: e instanceof Error ? e.message : String(e) };
}

type ManifestState =
  | { status: 'loading' }
  | { status: 'error'; error: WorkerErrorInfo }
  | { status: 'ready'; manifest: Manifest };

type SearchState =
  | { status: 'idle' }
  | { status: 'running' }
  | { status: 'done'; result: SearchResult; origin: [lat: number, lon: number] }
  | { status: 'error'; error: WorkerErrorInfo };

/** A favourite's lookup asks for this many trails, so it is found wherever it ranks. */
const FAVOURITE_SEARCH_LIMIT = 2000;

const HASH = /^#hike=(\d+)$/;

/** The section the URL hash asks for (`#hike=<section>`), if any. */
function hashSection(): number | undefined {
  const m = HASH.exec(window.location.hash);
  return m?.[1] === undefined ? undefined : Number(m[1]);
}

/** The result's hit for a section, and the best section of its trail with the other options. */
function findHit(
  result: SearchResult,
  section: number,
): { hit: SearchHit; family: SearchHit[] } | undefined {
  for (const top of result.hits) {
    const family = [top, ...top.otherOptions];
    const hit = family.find((h) => h.section === section);
    if (hit) return { hit, family };
  }
  return undefined;
}

/** Drop a `#hike=` hash (a stale one from a reload, or one from before a new search). */
function clearHash(): void {
  if (hashSection() !== undefined)
    window.history.replaceState(null, '', window.location.pathname + window.location.search);
}

export function App() {
  const lang = useLang();
  const online = useOnline();
  const [aboutOpen, setAboutOpen] = useState(false);
  const updateReady = useUpdateReady();
  // After a hash error the manifest is refetched fresh and the load retried once.
  const hashRetried = useRef(false);
  const freshManifest = useRef(false);
  const [attempt, setAttempt] = useState(0);
  const [mstate, setMstate] = useState<ManifestState>({ status: 'loading' });
  const [client, setClient] = useState<DataClient>();
  const [date, setDate] = useState('');
  const [load, setLoad] = useState<LoadState>({ status: 'idle' });
  const [form, setForm] = useState<FormValues>(() => ({ ...DEFAULT_FORM, pace: loadPace() }));
  // The saved home (localStorage only) is the starting point until another one is picked.
  const [home, setHomeState] = useState<Home | undefined>(() => loadHome());
  const [origin, setOrigin] = useState<Origin | undefined>(() => {
    const h = loadHome();
    return h ? { lat: h.lat, lon: h.lon, source: 'home' } : undefined;
  });
  const [favourites, setFavourites] = useState<Favourite[]>(() => loadFavourites());
  const [favNote, setFavNote] = useState<FavouriteNote>();
  const [search, setSearch] = useState<SearchState>({ status: 'idle' });
  // Only the newest search's answer is shown, and only for the date chosen now.
  const [openSection, setOpenSection] = useState<number | undefined>(undefined);
  // True when this page itself pushed the hash, so "back" can go back in history.
  const pushed = useRef(false);
  const listScroll = useRef(0);
  const searchSeq = useRef(0);
  const shownDate = useRef('');

  // The browser's back and forward buttons change the hash; the detail view follows it.
  useEffect(() => {
    const onHash = () => {
      setOpenSection(hashSection());
    };
    window.addEventListener('hashchange', onHash);
    return () => {
      window.removeEventListener('hashchange', onHash);
    };
  }, []);
  // A hash left from an earlier visit opens nothing: the detail view needs a result, and only a
  // click (or back/forward within this page) may open it.
  useEffect(() => {
    clearHash();
  }, []);
  const openDetail = useCallback((section: number) => {
    listScroll.current = window.scrollY;
    pushed.current = true;
    window.location.hash = `hike=${String(section)}`;
  }, []);
  const switchDetail = useCallback((section: number) => {
    // Another stretch of the same trail replaces the view: "back" still returns to the list.
    window.history.replaceState(null, '', `#hike=${String(section)}`);
    setOpenSection(section);
    window.scrollTo(0, 0);
  }, []);
  const closeDetail = useCallback(() => {
    if (pushed.current) {
      pushed.current = false;
      window.history.back();
    } else {
      window.history.replaceState(null, '', window.location.pathname + window.location.search);
      setOpenSection(undefined);
    }
  }, []);

  // 1. The manifest, on the main thread; then start the worker.
  useEffect(() => {
    let cancelled = false;
    let created: DataClient | undefined;
    setMstate({ status: 'loading' });
    // First visit: let the service worker take control first, so the data gets cached.
    whenControlled()
      .then(() => {
        const fresh = freshManifest.current;
        freshManifest.current = false;
        return fetchManifest(MANIFEST_URL, fetch, fresh);
      })
      .then((manifest) => {
        if (cancelled) return;
        created = createDataClient(MANIFEST_URL, manifest);
        setClient(created);
        setDate((d) => (manifest.days.some((x) => x.date === d) ? d : defaultDate(manifest)));
        setMstate({ status: 'ready', manifest });
      })
      .catch((e: unknown) => {
        if (!cancelled) setMstate({ status: 'error', error: toError(e) });
      });
    return () => {
      cancelled = true;
      created?.dispose();
      setClient(undefined);
    };
  }, [attempt]);

  // 2. The chosen day. The worker keeps meta and trails, so a date switch fetches only the day.
  useEffect(() => {
    if (!client || date === '') return;
    let cancelled = false;
    const progress = new Map<string, LoadProgress>();
    setLoad({ status: 'loading', progress: [] });
    // A search still running for the previous date is no longer wanted.
    searchSeq.current++;
    shownDate.current = date;
    setSearch({ status: 'idle' });
    client
      .load(date, (p) => {
        if (cancelled) return;
        progress.set(p.stage, p);
        setLoad({ status: 'loading', progress: [...progress.values()] });
      })
      .then((summary: LoadSummary) => {
        hashRetried.current = false;
        if (!cancelled) setLoad({ status: 'loaded', summary });
      })
      .catch((e: unknown) => {
        if (cancelled || isCancelled(e)) return;
        const error = toError(e);
        if (error.kind === 'hash' && !hashRetried.current) {
          // The manifest is older than the files: fetch it fresh and try once more.
          hashRetried.current = true;
          freshManifest.current = true;
          setAttempt((n) => n + 1);
          return;
        }
        setLoad({ status: 'error', error });
      });
    return () => {
      cancelled = true;
    };
  }, [client, date, attempt]);

  const departure = parseClock(form.departure);
  // Today, a departure already past is searched from now.
  const now = date === today() ? nowMinutes() : undefined;
  const departurePast = departure !== undefined && now !== undefined && departure < now;
  const canSearch =
    client !== undefined &&
    load.status === 'loaded' &&
    origin !== undefined &&
    departure !== undefined;

  const setHome = (h: Home | undefined) => {
    setHomeState(h);
    saveHome(h);
  };
  const setValues = (v: FormValues) => {
    if (v.pace !== form.pace) savePace(v.pace);
    setForm(v);
  };
  const toggleStar = (hit: SearchHit) => {
    setFavourites((list) => {
      const next = toggleFavourite(list, hit);
      saveFavourites(next);
      return next;
    });
  };
  const removeFavourite = (f: Favourite) => {
    setFavourites((list) => {
      const next = list.filter((x) => x.key !== f.key);
      saveFavourites(next);
      return next;
    });
    setFavNote(undefined);
  };

  /**
   * Search; with `fav`, look that favourite up in the result (asking for every trail) and open
   * its best matching section, or say it isn't reachable with these settings.
   */
  const runSearch = (fav?: Favourite) => {
    if (!client || !origin || departure === undefined) return;
    clearHash();
    setOpenSection(undefined);
    const nowAtSearch = date === today() ? nowMinutes() : -1;
    const params: SearchParams = {
      date,
      origin: { lat: origin.lat, lon: origin.lon },
      earliestDeparture: Math.max(departure, nowAtSearch),
      maxTransportMinutes: form.transportMinutes,
      hikeMinutes: { min: form.hikeMin, max: form.hikeMax },
      ...(form.pace === 1 ? {} : { speedFactor: form.pace }),
      ...(fav ? { limit: FAVOURITE_SEARCH_LIMIT } : {}),
      ...(form.homeBy === null ? {} : { homeBy: form.homeBy }),
    };
    const seq = ++searchSeq.current;
    setSearch({ status: 'running' });
    client
      .search(params)
      .then((result) => {
        if (seq !== searchSeq.current || result.date !== shownDate.current) return;
        let shownResult = result;
        let match: SearchHit | undefined;
        if (fav) {
          // Show the usual list, as far down as the favourite's trail ranks.
          const rank = result.hits.findIndex((h) => h.relationId === fav.relationId);
          const top = result.hits[rank];
          match = top && matchFavourite(fav, [top, ...top.otherOptions]);
          const keep = Math.max(DEFAULT_RESULT_LIMIT, match ? rank + 1 : 0);
          shownResult = { ...result, hits: result.hits.slice(0, keep) };
        }
        setSearch({
          status: 'done',
          result: shownResult,
          origin: [params.origin.lat, params.origin.lon],
        });
        if (import.meta.env.DEV)
          Object.assign(window, { __trailTransitSearch: { params, result: shownResult } });
        if (fav) {
          if (match) {
            setFavNote(undefined);
            openDetail(match.section);
          } else setFavNote({ key: fav.key, kind: 'unreachable' });
        }
      })
      .catch((e: unknown) => {
        if (seq !== searchSeq.current || isCancelled(e)) return;
        setSearch({ status: 'error', error: toError(e) });
      });
  };

  /** A favourite was tapped: is its trail still in the data, then search and jump to it. */
  const openFavourite = (fav: Favourite) => {
    if (!client || !canSearch) {
      setFavNote({ key: fav.key, kind: 'needOrigin' });
      return;
    }
    setFavNote({ key: fav.key, kind: 'checking' });
    client
      .knownRelations([fav.relationId])
      .then((known) => {
        if (known.length === 0) setFavNote({ key: fav.key, kind: 'gone' });
        else runSearch(fav);
      })
      .catch((e: unknown) => {
        if (!isCancelled(e)) setFavNote(undefined);
      });
  };

  const manifest = mstate.status === 'ready' ? mstate.manifest : undefined;
  const shown =
    search.status === 'done' && search.result.date === date && openSection !== undefined
      ? findHit(search.result, openSection)
      : undefined;
  const detailOpen = client !== undefined && shown !== undefined && search.status === 'done';
  // Show the detail from its top, and the list where it was left.
  useEffect(() => {
    if (detailOpen) window.scrollTo(0, 0);
    else window.scrollTo(0, listScroll.current);
  }, [detailOpen]);
  return (
    <div className="app">
      <header className="header">
        <div className="header-top">
          <h1>{t('app.title')}</h1>
          <div className="header-actions">
            {!online && (
              <span className="badge offline" role="status" title={t('offline.title')}>
                {t('offline.badge')}
              </span>
            )}
            <button
              type="button"
              className="small"
              name="lang"
              lang={lang === 'he' ? 'en' : 'he'}
              aria-label={t('lang.switchLabel')}
              onClick={() => {
                setLang(lang === 'he' ? 'en' : 'he');
              }}
            >
              {t('lang.switchTo')}
            </button>
            <button
              type="button"
              className="small"
              name="about"
              onClick={() => {
                setAboutOpen(true);
              }}
            >
              {t('about.open')}
            </button>
          </div>
        </div>
        <p>{t('app.tagline')}</p>
      </header>
      {updateReady && (
        <div className="update-notice" role="status" data-testid="update-notice">
          <span>{t('update.notice')}</span>
          <button
            type="button"
            className="small"
            onClick={() => {
              window.location.reload();
            }}
          >
            {t('update.reload')}
          </button>
        </div>
      )}
      <main className="main">
        {detailOpen && (
          <Detail
            client={client}
            hit={shown.hit}
            family={shown.family}
            origin={search.origin}
            date={search.result.date}
            favourites={favourites}
            onToggleFavourite={toggleStar}
            onBack={closeDetail}
            onSwitch={switchDetail}
          />
        )}
        <div className="main-list" hidden={detailOpen}>
          {manifest && (
            <SearchForm
              manifest={manifest}
              date={date}
              onDate={(d) => {
                // Only the manifest's days (the select offers nothing else).
                if (manifest.days.some((x) => x.date === d)) setDate(d);
              }}
              values={form}
              onValues={setValues}
              origin={origin}
              onOrigin={setOrigin}
              home={home}
              onHome={setHome}
              canSearch={canSearch}
              searching={search.status === 'running'}
              onSearch={() => {
                runSearch();
              }}
            />
          )}
          <Favourites
            list={favourites}
            note={favNote}
            onOpen={openFavourite}
            onRemove={removeFavourite}
          />
          <LoadStatus
            manifest={mstate}
            load={load}
            date={date}
            online={online}
            onRetry={() => {
              setAttempt((n) => n + 1);
            }}
          />
          {search.status === 'error' && (
            <p className="box error" role="alert">
              {t('error.search', { message: search.error.message })}
            </p>
          )}
          {departurePast && (
            <p className="box hint" role="status" data-testid="departure-past">
              {t('form.departurePast', { time: form.departure, now: clock(now) })}
            </p>
          )}
          {search.status === 'done' && search.result.date === date && (
            <Results
              result={search.result}
              favourites={favourites}
              onOpen={openDetail}
              onToggleFavourite={toggleStar}
            />
          )}
          {load.status === 'loaded' && (
            <details>
              <summary>{t('summary.title')}</summary>
              <Summary summary={load.summary} />
            </details>
          )}
        </div>
      </main>
      <Footer
        manifest={manifest}
        onAbout={() => {
          setAboutOpen(true);
        }}
      />
      <About
        open={aboutOpen}
        manifest={manifest}
        onClose={() => {
          setAboutOpen(false);
        }}
      />
    </div>
  );
}
