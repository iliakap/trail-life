import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { Manifest, Stretch } from '@trail-transit/shared';
import { fetchManifest } from '../loader/engine.ts';
import { setLang, t, tp, useLang } from '../i18n.ts';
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
import { Browse } from './Browse.tsx';
import {
  areaFor,
  createHoverChannel,
  ISRAEL,
  readBrowseHistory,
  regionById,
  sameArea,
  sameView,
  withBrowseHistory,
  type Bounds,
  type BrowseHistory,
  type MapView,
  type RegionId,
} from './browse.ts';
import type { BrowseMapHandle, MapCommand } from './BrowseMap.tsx';
import { Detail } from './Detail.tsx';
import { Favourites, type FavouriteNote } from './Favourites.tsx';
import { Footer } from './Footer.tsx';
import { clock, parseClock } from './format.ts';
import { LoadStatus, type LoadState } from './LoadStatus.tsx';
import {
  loadFavourites,
  loadHome,
  loadMapCollapsed,
  loadPace,
  saveFavourites,
  saveHome,
  saveMapCollapsed,
  savePace,
  toggleFavourite,
  type Favourite,
  type Home,
} from './personal.ts';
import { Icon } from './icons.tsx';
import { Results, ResultsLoading } from './Results.tsx';
import {
  DEFAULT_FORM,
  SearchForm,
  SearchSummary,
  type FormValues,
  type Origin,
} from './SearchForm.tsx';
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

/** A search's answer with what was asked. */
type Answer = { result: SearchResult; origin: [lat: number, lon: number]; params: SearchParams };

type SearchState =
  | { status: 'idle' }
  /** `prev`: the answer still shown (dimmed) while the search for a new map area runs. */
  | { status: 'running'; prev?: Answer }
  | ({ status: 'done' } & Answer)
  | { status: 'error'; error: WorkerErrorInfo };

const HASH = /^#hike=(\d+)$/;

const WIDE_QUERY = '(min-width: 900px)';

/** True when the list and the detail view sit side by side (app.css, the wide layout). */
function twoPane(): boolean {
  return window.matchMedia(WIDE_QUERY).matches;
}

function onWideChange(fn: () => void): () => void {
  const mq = window.matchMedia(WIDE_QUERY);
  mq.addEventListener('change', fn);
  return () => {
    mq.removeEventListener('change', fn);
  };
}

/** twoPane(), re-rendering when the window crosses the breakpoint. */
function useWide(): boolean {
  return useSyncExternalStore(onWideChange, twoPane);
}

/** The identifying part of a favourite, which is what the search is given. */
function stretchOf(f: Favourite): Stretch {
  return {
    relationId: f.relationId,
    pieceLat: f.pieceLat,
    pieceLon: f.pieceLon,
    pieceLengthM: f.pieceLengthM,
    loopM: f.loopM,
    startAlongM: f.startAlongM,
    endAlongM: f.endAlongM,
  };
}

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
  // A favourite's section, found by its own lookup: not in the list (or a trail's options).
  const f = result.focusHit;
  return f?.section === section ? { hit: f, family: [f] } : undefined;
}

/**
 * Remember the browse map's place and area in the list's history entry (history.state.browse),
 * so Back puts them back. Not in a detail's entry.
 */
function writeBrowseHistory(
  view: MapView | undefined,
  area: Bounds | undefined,
  region: RegionId | undefined,
): void {
  if (!view || hashSection() !== undefined) return;
  const b: BrowseHistory = { view };
  if (area) b.area = area;
  if (region) b.region = region;
  window.history.replaceState(withBrowseHistory(window.history.state, b), '');
}

/**
 * Drop a `#hike=` hash (a stale one from a reload, or one from before a new search). The entry's
 * state (the browse map's place) stays.
 */
function clearHash(): void {
  if (hashSection() !== undefined)
    window.history.replaceState(
      window.history.state,
      '',
      window.location.pathname + window.location.search,
    );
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
  // The form reopened over the results (Edit, or a change to its values); a search collapses it.
  const [editing, setEditing] = useState(false);
  // Only the newest search's answer is shown, and only for the date chosen now.
  const [openSection, setOpenSection] = useState<number | undefined>(undefined);
  // True when this page itself pushed the hash, so "back" can go back in history.
  const pushed = useRef(false);
  const listScroll = useRef(0);
  // Only the newest search's answer is shown (a stale one, e.g. for an earlier map area, is
  // dropped by its number).
  const searchSeq = useRef(0);
  const shownDate = useRef('');
  // The browse map: where it looks (kept here, so it reopens there), the area searched (from the
  // map's visible box; undefined is the whole country), the region chip that set it, moves asked
  // of it, and the pin tapped. The refs hold the latest values for history and handlers.
  const wide = useWide();
  const [mapCollapsed, setMapCollapsedState] = useState(() => loadMapCollapsed());
  const [area, setAreaState] = useState<Bounds | undefined>();
  const [region, setRegionState] = useState<RegionId | undefined>();
  const [command, setCommand] = useState<MapCommand>();
  const [pinned, setPinned] = useState<number | undefined>();
  const [hover] = useState(createHoverChannel);
  const [pinHover] = useState(createHoverChannel);
  const areaNow = useRef<Bounds | undefined>(undefined);
  const regionNow = useRef<RegionId | undefined>(undefined);
  const viewNow = useRef<MapView | undefined>(undefined);
  // Without a view (a region picked while there was no map), the box the map opens on.
  const boxNow = useRef<Bounds | undefined>(undefined);
  const commandSeq = useRef(0);
  const mapHandle = useRef<BrowseMapHandle | undefined>(undefined);
  const lastParams = useRef<SearchParams | undefined>(undefined);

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
  // click (or back/forward within this page) may open it. The map's place isn't kept across a
  // reload either.
  useEffect(() => {
    clearHash();
    if (readBrowseHistory(window.history.state))
      window.history.replaceState(withBrowseHistory(window.history.state, undefined), '');
  }, []);
  const openDetail = useCallback((section: number) => {
    // The map was just moved by hand and its search hasn't started: don't search behind the
    // detail view, but keep that area in the list's history entry, so Back searches it there
    // (the map already shows it).
    const moved = mapHandle.current?.takePending();
    if (moved) writeBrowseHistory(viewNow.current, areaFor(moved), undefined);
    listScroll.current = window.scrollY;
    pushed.current = true;
    window.location.hash = `hike=${String(section)}`;
  }, []);
  const switchDetail = useCallback((section: number) => {
    // Another stretch of the same trail replaces the view: "back" still returns to the list.
    window.history.replaceState(null, '', `#hike=${String(section)}`);
    setOpenSection(section);
    if (twoPane()) document.querySelector('.main-detail')?.scrollTo(0, 0);
    else window.scrollTo(0, 0);
  }, []);
  const closeDetail = useCallback(() => {
    if (pushed.current) {
      pushed.current = false;
      window.history.back();
    } else {
      window.history.replaceState(
        window.history.state,
        '',
        window.location.pathname + window.location.search,
      );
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
    setPinned(undefined);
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
    setEditing(true);
  };
  const pickOrigin = (o: Origin | undefined) => {
    setOrigin(o);
    setEditing(true);
  };
  const toggleStar = (hit: SearchHit) => {
    setFavourites((list) => toggleFavourite(list, hit));
  };
  const removeFavourite = (f: Favourite) => {
    setFavourites((list) => list.filter((x) => x.key !== f.key));
    setFavNote(undefined);
  };
  // Every change to the favourites is written once, here.
  useEffect(() => {
    saveFavourites(favourites);
  }, [favourites]);

  /**
   * Run `params`; with `fav`, open the favourite's section when found (or say it isn't
   * reachable). `quiet` (a new map area): the form stays as it is and the old answer stays
   * shown, dimmed, until the new one arrives.
   */
  const start = (params: SearchParams, fav: Favourite | undefined, quiet: boolean) => {
    if (!client) return;
    const seq = ++searchSeq.current;
    lastParams.current = params;
    if (!quiet) {
      setEditing(false);
      setPinned(undefined);
    }
    setSearch((s) => {
      const prev = !quiet
        ? undefined
        : s.status === 'done'
          ? { result: s.result, origin: s.origin, params: s.params }
          : s.status === 'running'
            ? s.prev
            : undefined;
      return prev ? { status: 'running', prev } : { status: 'running' };
    });
    client
      .search(params)
      .then((result) => {
        if (seq !== searchSeq.current || result.date !== shownDate.current) return;
        // A tapped pin whose trail isn't in the new answer (another area) closes.
        setPinned((p) =>
          p !== undefined && result.hits.some((h) => h.section === p) ? p : undefined,
        );
        setSearch({
          status: 'done',
          result,
          origin: [params.origin.lat, params.origin.lon],
          params,
        });
        if (import.meta.env.DEV)
          Object.assign(window, { __trailTransitSearch: { params, result } });
        if (fav) {
          if (result.focusHit) {
            setFavNote(undefined);
            openDetail(result.focusHit.section);
          } else setFavNote({ key: fav.key, kind: 'unreachable' });
        }
      })
      .catch((e: unknown) => {
        if (seq !== searchSeq.current || isCancelled(e)) return;
        setSearch({ status: 'error', error: toError(e) });
      });
  };

  /**
   * Search; with `fav`, also look that favourite's stretch up (the worker scans its trail's
   * sections directly) and open the best feasible section covering it, or say it isn't
   * reachable with these settings. The map's area, if any, applies.
   */
  const runSearch = (fav?: Favourite) => {
    if (!client || !origin || departure === undefined) return;
    clearHash();
    setOpenSection(undefined);
    if (!fav) setFavNote(undefined);
    const nowAtSearch = date === today() ? nowMinutes() : -1;
    const params: SearchParams = {
      date,
      origin: { lat: origin.lat, lon: origin.lon },
      earliestDeparture: Math.max(departure, nowAtSearch),
      maxTransportMinutes: form.transportMinutes,
      hikeMinutes: { min: form.hikeMin, max: form.hikeMax },
      ...(form.pace === 1 ? {} : { speedFactor: form.pace }),
      ...(fav ? { focus: stretchOf(fav) } : {}),
      ...(form.homeBy === null ? {} : { homeBy: form.homeBy }),
      ...(areaNow.current ? { area: areaNow.current } : {}),
    };
    start(params, fav, false);
  };

  /** The last search again, for another map area (undefined: the whole country). */
  const searchArea = (a: Bounds | undefined) => {
    const prev = lastParams.current;
    if (!prev || prev.date !== shownDate.current) return;
    const params: SearchParams = { ...prev };
    delete params.focus;
    delete params.area;
    if (a) params.area = a;
    start(params, undefined, true);
  };

  /** Remember the map's place and area in the list's history entry (not a detail's). */
  const writeHistory = () => {
    writeBrowseHistory(viewNow.current, areaNow.current, regionNow.current);
  };
  const setArea = (a: Bounds | undefined) => {
    areaNow.current = a;
    setAreaState(a);
  };
  const setRegion = (r: RegionId | undefined) => {
    regionNow.current = r;
    setRegionState(r);
  };
  const setMapCollapsed = (c: boolean) => {
    setMapCollapsedState(c);
    saveMapCollapsed(c);
  };

  /** The map settled on a new visible box: moved by hand, or fitted to a region chip. */
  const onMapArea = (visible: Bounds, byRegion: boolean) => {
    const a = areaFor(visible);
    if (!byRegion || a === undefined) setRegion(undefined);
    if (!sameArea(a, areaNow.current)) {
      setArea(a);
      searchArea(a);
    }
    writeHistory();
  };
  const onMapView = (view: MapView) => {
    viewNow.current = view;
    writeHistory();
  };
  /** A region chip, or "All Israel" / "Show all" (undefined). */
  const pickRegion = (id: RegionId | undefined) => {
    setPinned(undefined);
    const target = regionById(id)?.bounds ?? ISRAEL;
    setRegion(id);
    const map = mapHandle.current;
    if (map) {
      // A move by hand waiting to search gives way to the chip.
      map.takePending();
      // The search follows when the map has moved there (onMapArea).
      setCommand({ seq: ++commandSeq.current, kind: 'fit', bounds: target });
      return;
    }
    // No map (hidden, still loading, or no WebGL): search the region's own box; the map opens
    // on it.
    viewNow.current = undefined;
    boxNow.current = target;
    const a = id === undefined ? undefined : areaFor(target);
    if (!sameArea(a, areaNow.current)) {
      setArea(a);
      searchArea(a);
    }
  };
  const tapPin = (section: number | undefined) => {
    setPinned(section);
    // Side by side, bring its card into view. Stacked, the list is below the map: scrolling the
    // page would take the map (and the pin's card on it) away from under the finger.
    if (section === undefined || !twoPane()) return;
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    document
      .querySelector(`.hit[data-section="${String(section)}"]`)
      ?.scrollIntoView({ block: 'nearest', behavior: reduce ? 'auto' : 'smooth' });
  };
  /** Back or forward to the list's entry: put the map, and its area, back where they were. */
  const restoreBrowse = (b: BrowseHistory | undefined) => {
    if (!b) return;
    if (!sameView(b.view, viewNow.current)) {
      viewNow.current = b.view;
      if (mapHandle.current) setCommand({ seq: ++commandSeq.current, kind: 'jump', view: b.view });
    }
    setRegion(b.region);
    if (!sameArea(b.area, areaNow.current)) {
      setArea(b.area);
      searchArea(b.area);
    }
  };
  const restoreNow = useRef(restoreBrowse);
  restoreNow.current = restoreBrowse;
  useEffect(() => {
    const onPop = () => {
      restoreNow.current(readBrowseHistory(window.history.state));
    };
    window.addEventListener('popstate', onPop);
    return () => {
      window.removeEventListener('popstate', onPop);
    };
  }, []);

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
    // Side by side (wide screens) the list stays where it is.
    if (twoPane()) return;
    if (detailOpen) window.scrollTo(0, 0);
    else window.scrollTo(0, listScroll.current);
  }, [detailOpen]);
  const searched = search.status === 'done' && search.result.date === date;
  const collapsed = (searched || search.status === 'running') && !editing;
  // The answer on screen: the newest, or while a new map area is searched, the one before.
  const answer =
    search.status === 'done' ? search : search.status === 'running' ? search.prev : undefined;
  const shownAnswer = answer?.result.date === date ? answer : undefined;
  // Said to screen readers when a search starts and ends. With a map area set, the map's own
  // line ("N trails in this area") says it instead.
  const searchStatus =
    area !== undefined
      ? ''
      : search.status === 'running'
        ? t('form.searching')
        : searched && search.result.originStops > 0
          ? tp('results.title', search.result.hits.length)
          : '';
  // The browse map appears once a search has run, beside the list (wide) or above it.
  const browse =
    search.status === 'idle' ? null : (
      <Browse
        wide={wide}
        hidden={wide && detailOpen}
        collapsed={mapCollapsed}
        onCollapse={setMapCollapsed}
        hits={shownAnswer?.result.hits ?? []}
        count={search.status === 'done' ? search.result.feasibleTrails : undefined}
        area={area}
        region={region}
        onRegion={pickRegion}
        origin={shownAnswer?.origin ?? (origin ? [origin.lat, origin.lon] : undefined)}
        pinned={pinned}
        onPin={tapPin}
        onOpen={openDetail}
        hover={hover}
        pinHover={pinHover}
        initialView={viewNow.current}
        initialBox={boxNow.current}
        command={command}
        onView={onMapView}
        onArea={onMapArea}
        onReady={(handle) => {
          mapHandle.current = handle;
        }}
      />
    );
  return (
    <div className="app">
      <header className="header">
        <div className="header-top">
          <h1 className="brand">
            <span className="brand-mark" aria-hidden="true">
              <Icon name="hike" />
            </span>
            {t('app.title')}
          </h1>
          <div className="header-actions">
            {!online && (
              <span className="badge offline" role="status" title={t('offline.title')}>
                <Icon name="offline" />
                {t('offline.badge')}
              </span>
            )}
            <button
              type="button"
              className="text-button"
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
              className="text-button"
              name="about"
              onClick={() => {
                setAboutOpen(true);
              }}
            >
              {t('about.open')}
            </button>
          </div>
        </div>
        {search.status === 'idle' && !detailOpen && <p className="tagline">{t('app.tagline')}</p>}
      </header>
      {updateReady && (
        <div className="update-notice" role="status" data-testid="update-notice">
          <span>{t('update.notice')}</span>
          <button
            type="button"
            className="button small"
            onClick={() => {
              window.location.reload();
            }}
          >
            {t('update.reload')}
          </button>
        </div>
      )}
      <main className={detailOpen ? 'main has-detail' : 'main'}>
        <div className="main-list">
          {collapsed && (
            <SearchSummary
              date={date}
              values={form}
              origin={origin}
              home={home}
              onEdit={() => {
                setEditing(true);
              }}
            />
          )}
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
              onOrigin={pickOrigin}
              home={home}
              onHome={setHome}
              canSearch={canSearch}
              searching={search.status === 'running'}
              hidden={collapsed}
              onSearch={() => {
                runSearch();
              }}
            />
          )}
          {search.status === 'error' && (
            <p className="card notice error" role="alert">
              <Icon name="warning" />
              <span>{t('error.search', { message: search.error.message })}</span>
            </p>
          )}
          {departurePast && (
            <p className="card notice" role="status" data-testid="departure-past">
              <Icon name="clock" />
              <span>{t('form.departurePast', { time: form.departure, now: clock(now) })}</span>
            </p>
          )}
          <p className="visually-hidden" role="status" data-testid="search-status">
            {searchStatus}
          </p>
          {!wide && browse}
          {search.status === 'running' && !search.prev && <ResultsLoading />}
          {shownAnswer && (
            <Results
              result={shownAnswer.result}
              openSection={detailOpen ? openSection : undefined}
              pinned={pinned}
              areaTransport={
                shownAnswer.params.area ? shownAnswer.params.maxTransportMinutes : undefined
              }
              stale={search.status === 'running'}
              hover={hover}
              pinHover={pinHover}
              client={client}
              favourites={favourites}
              onOpen={openDetail}
              onToggleFavourite={toggleStar}
            />
          )}
          <LoadStatus
            manifest={mstate}
            load={load}
            date={date}
            online={online}
            onRetry={() => {
              setAttempt((n) => n + 1);
            }}
          />
          <Favourites
            list={favourites}
            note={favNote}
            onOpen={openFavourite}
            onRemove={removeFavourite}
          />
          {load.status === 'loaded' && (
            <details className="card disclosure">
              <summary>
                <span>{t('summary.title')}</span>
                <Icon name="chevronDown" />
              </summary>
              <Summary summary={load.summary} />
            </details>
          )}
        </div>
        <div className="main-detail">
          {detailOpen ? (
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
          ) : (
            !(wide && browse) && (
              <div className="pane-empty" aria-hidden="true">
                <Icon name="hike" />
                <p>{t('pane.start')}</p>
              </div>
            )
          )}
          {wide && browse}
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
