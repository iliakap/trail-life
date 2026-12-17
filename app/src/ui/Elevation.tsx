// The detail view's elevation profile: height along the hike as an area chart, from the
// section's climb columns (relative heights, so the scale starts at the hike's lowest point).
import { num, t } from '../i18n.ts';
import type { SectionGeometry } from '../protocol.ts';
import { km } from './format.ts';

const W = 600;
const H = 120;
/** Points drawn at most. */
const MAX_POINTS = 300;

/** The profile's points (distance, height above the lowest point) and its extent. */
export function profile(g: Pick<SectionGeometry, 'distM' | 'elevM'>): {
  points: [distM: number, heightM: number][];
  lengthM: number;
  riseM: number;
} {
  const n = Math.min(g.distM.length, g.elevM.length);
  let low = Infinity;
  let high = -Infinity;
  for (let i = 0; i < n; i++) {
    const e = g.elevM[i] ?? 0;
    low = Math.min(low, e);
    high = Math.max(high, e);
  }
  const stride = Math.max(1, Math.ceil(n / MAX_POINTS));
  const points: [number, number][] = [];
  for (let i = 0; i < n; i += stride) points.push([g.distM[i] ?? 0, (g.elevM[i] ?? 0) - low]);
  if (n > 0 && (n - 1) % stride !== 0)
    points.push([g.distM[n - 1] ?? 0, (g.elevM[n - 1] ?? 0) - low]);
  return {
    points,
    lengthM: n > 0 ? (g.distM[n - 1] ?? 0) : 0,
    riseM: n > 0 ? high - low : 0,
  };
}

export function Elevation({ geometry }: { geometry: SectionGeometry }) {
  const { points, lengthM, riseM } = profile(geometry);
  if (points.length < 2 || lengthM <= 0) return null;
  // A flat hike still gets some height on the chart: at least 50 m of scale.
  const scaleM = Math.max(riseM, 50);
  const x = (dm: number) => (dm / lengthM) * W;
  const y = (hm: number) => H - 4 - (hm / scaleM) * (H - 12);
  const line = points
    .map(([dm, hm], i) => `${i === 0 ? 'M' : 'L'}${x(dm).toFixed(1)} ${y(hm).toFixed(1)}`)
    .join('');
  const area = `${line}L${String(W)} ${String(H)}L0 ${String(H)}Z`;
  const top = `+${num(Math.round(riseM))}`;
  return (
    <figure className="profile" data-testid="profile">
      <figcaption className="profile-head">
        <span className="profile-title">{t('profile.title')}</span>
        <span className="profile-note">{t('profile.note')}</span>
      </figcaption>
      <div
        className="profile-chart"
        dir="ltr"
        role="img"
        aria-label={t('profile.label', { m: num(Math.round(riseM)), km: km(lengthM) })}
      >
        <svg
          viewBox={`0 0 ${String(W)} ${String(H)}`}
          preserveAspectRatio="none"
          aria-hidden="true"
        >
          <line className="profile-grid" x1="0" x2={W} y1={y(riseM)} y2={y(riseM)} />
          <line className="profile-grid" x1="0" x2={W} y1={y(0)} y2={y(0)} />
          <path className="profile-area" d={area} />
          <path className="profile-line" d={line} />
        </svg>
        <span className="profile-y profile-max" style={{ top: `${String((y(riseM) / H) * 100)}%` }}>
          <bdi>{t('profile.m', { m: top })}</bdi>
        </span>
        <span className="profile-y profile-min" style={{ top: `${String((y(0) / H) * 100)}%` }}>
          <bdi>{t('profile.m', { m: '0' })}</bdi>
        </span>
      </div>
      <div className="profile-x" dir="ltr" aria-hidden="true">
        <bdi>{km(0)}</bdi>
        <bdi>{km(lengthM / 2)}</bdi>
        <bdi>{km(lengthM)}</bdi>
      </div>
    </figure>
  );
}
