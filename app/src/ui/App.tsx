import { useEffect, useState } from 'react';
import type { Manifest } from '@trail-transit/shared';
import { fetchManifest } from '../loader/engine.ts';
import { t } from '../i18n.ts';
import type { ErrorKind, LoadProgress, LoadSummary, WorkerErrorInfo } from '../protocol.ts';
import { createDataClient, WorkerError, type DataClient } from '../worker/client.ts';
import { Footer } from './Footer.tsx';
import { LoadStatus, type LoadState } from './LoadStatus.tsx';
import { Summary } from './Summary.tsx';

/** `data/manifest.json` next to the page (dev: served from the data folder, see vite.config.ts). */
const MANIFEST_URL = new URL('data/manifest.json', document.baseURI).href;

const weekday = new Intl.DateTimeFormat('en-GB', { weekday: 'short', timeZone: 'UTC' });

/** "Tue 2026-12-15" */
export function dateLabel(iso: string): string {
  return `${weekday.format(new Date(`${iso}T00:00:00Z`))} ${iso}`;
}

/** Today if the build covers it, else the first available day. */
function defaultDate(manifest: Manifest): string {
  const d = new Date();
  const today = `${String(d.getFullYear())}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  return manifest.days.find((x) => x.date >= today)?.date ?? manifest.days[0]?.date ?? '';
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

export function App() {
  const [attempt, setAttempt] = useState(0);
  const [mstate, setMstate] = useState<ManifestState>({ status: 'loading' });
  const [client, setClient] = useState<DataClient>();
  const [date, setDate] = useState('');
  const [load, setLoad] = useState<LoadState>({ status: 'idle' });

  // 1. The manifest, on the main thread; then start the worker.
  useEffect(() => {
    let cancelled = false;
    let created: DataClient | undefined;
    setMstate({ status: 'loading' });
    fetchManifest(MANIFEST_URL)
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
    client
      .load(date, (p) => {
        if (cancelled) return;
        progress.set(p.stage, p);
        setLoad({ status: 'loading', progress: [...progress.values()] });
      })
      .then((summary: LoadSummary) => {
        if (!cancelled) setLoad({ status: 'loaded', summary });
      })
      .catch((e: unknown) => {
        if (!cancelled) setLoad({ status: 'error', error: toError(e) });
      });
    return () => {
      cancelled = true;
    };
  }, [client, date, attempt]);

  const manifest = mstate.status === 'ready' ? mstate.manifest : undefined;
  return (
    <div className="app">
      <header className="header">
        <h1>{t('app.title')}</h1>
        <p>{t('app.tagline')}</p>
      </header>
      <main className="main">
        {manifest && (
          <label className="field">
            <span>{t('date.label')}</span>
            <select
              value={date}
              onChange={(e) => {
                setDate(e.target.value);
              }}
            >
              {manifest.days.map((d) => (
                <option key={d.date} value={d.date}>
                  {dateLabel(d.date)}
                </option>
              ))}
            </select>
          </label>
        )}
        <LoadStatus
          manifest={mstate}
          load={load}
          date={date}
          onRetry={() => {
            setAttempt((n) => n + 1);
          }}
        />
        {load.status === 'loaded' && <Summary summary={load.summary} />}
      </main>
      <Footer manifest={manifest} />
    </div>
  );
}
