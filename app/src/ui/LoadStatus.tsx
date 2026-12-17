import { t, type MessageKey } from '../i18n.ts';
import { Icon } from './icons.tsx';
import type { LoadProgress, LoadSummary, WorkerErrorInfo } from '../protocol.ts';

export type LoadState =
  | { status: 'idle' }
  | { status: 'loading'; progress: LoadProgress[] }
  | { status: 'loaded'; summary: LoadSummary }
  | { status: 'error'; error: WorkerErrorInfo };

type ManifestStatus =
  { status: 'loading' } | { status: 'error'; error: WorkerErrorInfo } | { status: 'ready' };

const errorKey = {
  network: 'error.network',
  hash: 'error.hash',
  format: 'error.format',
  consistency: 'error.consistency',
  cancelled: 'error.cancelled',
  unknown: 'error.unknown',
} as const satisfies Record<WorkerErrorInfo['kind'], MessageKey>;

/**
 * True when a network error means "no connection": the browser says it is offline, or the fetch
 * itself failed (an HTTP error status such as 404 means the server answered).
 */
export function isOffline(error: WorkerErrorInfo, online: boolean): boolean {
  return error.kind === 'network' && (!online || !/: HTTP \d{3}$/.test(error.message));
}

function ErrorBox({
  error,
  onRetry,
  offlineText,
}: {
  error: WorkerErrorInfo;
  onRetry: () => void;
  /** Shown instead of the technical message when a network failure happened while offline. */
  offlineText?: string;
}) {
  return (
    <div
      className="card error-card"
      role="alert"
      data-testid={offlineText ? 'offline-error' : undefined}
    >
      <Icon name={offlineText ? 'offline' : 'warning'} className="error-icon" />
      <div className="error-body">
        <strong>{t('error.title')}</strong>
        <p>{offlineText ?? t(errorKey[error.kind], { message: error.message })}</p>
        <button type="button" className="button secondary small" onClick={onRetry}>
          {t('error.retry')}
        </button>
      </div>
    </div>
  );
}

/** The stage being worked on: the first one not done yet. */
function current(progress: LoadProgress[]): LoadProgress | undefined {
  return progress.find((p) => !p.done) ?? progress.at(-1);
}

export function LoadStatus(props: {
  manifest: ManifestStatus;
  load: LoadState;
  date: string;
  /** False when the device has no connection (a network error is then explained as that). */
  online: boolean;
  onRetry: () => void;
}) {
  const { manifest, load } = props;
  if (manifest.status === 'error')
    return (
      <ErrorBox
        error={manifest.error}
        onRetry={props.onRetry}
        {...(isOffline(manifest.error, props.online)
          ? { offlineText: t('offline.noManifest') }
          : {})}
      />
    );
  if (manifest.status === 'loading')
    return (
      <div className="card status loading" role="status">
        <p>{t('status.manifest')}</p>
        <progress />
      </div>
    );
  if (load.status === 'error')
    return (
      <ErrorBox
        error={load.error}
        onRetry={props.onRetry}
        {...(isOffline(load.error, props.online)
          ? { offlineText: t('offline.noDay', { date: props.date }) }
          : {})}
      />
    );
  if (load.status === 'loading') {
    const p = current(load.progress);
    const ratio = p?.total ? Math.min(1, p.loaded / p.total) : undefined;
    return (
      <div className="card status loading" role="status">
        <p>{t('status.loading', { stage: p ? t(`stage.${p.stage}`) : '' })}</p>
        <progress max={1} value={ratio} />
      </div>
    );
  }
  if (load.status === 'loaded')
    return (
      <div className="status ready" role="status">
        <Icon name="check" />
        <p>
          {t('status.ready', { date: props.date })}
          {load.summary.reusedStatic && <small>{t('status.dayOnly')}</small>}
        </p>
      </div>
    );
  return null;
}
