import { t, type MessageKey } from '../i18n.ts';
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

function ErrorBox({ error, onRetry }: { error: WorkerErrorInfo; onRetry: () => void }) {
  return (
    <div className="box error" role="alert">
      <strong>{t('error.title')}</strong>
      <p>{t(errorKey[error.kind], { message: error.message })}</p>
      <button type="button" onClick={onRetry}>
        {t('error.retry')}
      </button>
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
  onRetry: () => void;
}) {
  const { manifest, load } = props;
  if (manifest.status === 'error')
    return <ErrorBox error={manifest.error} onRetry={props.onRetry} />;
  if (manifest.status === 'loading')
    return (
      <p className="status" role="status">
        {t('status.manifest')}
      </p>
    );
  if (load.status === 'error') return <ErrorBox error={load.error} onRetry={props.onRetry} />;
  if (load.status === 'loading') {
    const p = current(load.progress);
    const ratio = p?.total ? Math.min(1, p.loaded / p.total) : undefined;
    return (
      <div className="status" role="status">
        <p>{t('status.loading', { stage: p ? t(`stage.${p.stage}`) : '' })}</p>
        <progress max={1} value={ratio} />
      </div>
    );
  }
  if (load.status === 'loaded')
    return (
      <p className="status" role="status">
        {t('status.ready', { date: props.date })}
        {load.summary.reusedStatic && <small>{t('status.dayOnly')}</small>}
      </p>
    );
  return null;
}
