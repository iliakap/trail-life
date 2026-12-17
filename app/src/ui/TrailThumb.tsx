// The trail's own shape, small: a result card's thumbnail (the section's real line, fitted into
// the box) and the blaze-colour swatch shown beside trail names.
import type { SectionGeometry } from '../protocol.ts';
import { trailColours } from './colours.ts';

/** The blaze colour as a small bar (a white blaze gets a hairline so it shows on white). */
export function Swatch({ colour }: { colour: string }) {
  return (
    <span
      className={colour === 'white' ? 'swatch-blaze light' : 'swatch-blaze'}
      style={{ background: trailColours(colour).line }}
      aria-hidden="true"
    />
  );
}

const SIZE = 76;
const PAD = 11;
/** Points drawn at most: a long section is thinned (the thumbnail is 76 px). */
const MAX_POINTS = 160;

/** The line as SVG coordinates in a SIZE × SIZE box, north up, keeping its proportions. */
export function fitLine(line: Float64Array, size = SIZE, pad = PAD): [number, number][] {
  const n = Math.floor(line.length / 2);
  if (n < 2) return [];
  let latSum = 0;
  for (let i = 0; i < n; i++) latSum += line[2 * i] ?? 0;
  const kx = Math.cos(((latSum / n) * Math.PI) / 180);
  const stride = Math.max(1, Math.ceil(n / MAX_POINTS));
  const pts: [number, number][] = [];
  for (let i = 0; i < n; i += stride) pts.push([(line[2 * i + 1] ?? 0) * kx, -(line[2 * i] ?? 0)]);
  if ((n - 1) % stride !== 0) pts.push([(line[2 * n - 1] ?? 0) * kx, -(line[2 * n - 2] ?? 0)]);
  let x0 = Infinity;
  let x1 = -Infinity;
  let y0 = Infinity;
  let y1 = -Infinity;
  for (const [x, y] of pts) {
    x0 = Math.min(x0, x);
    x1 = Math.max(x1, x);
    y0 = Math.min(y0, y);
    y1 = Math.max(y1, y);
  }
  const span = Math.max(x1 - x0, y1 - y0, 1e-9);
  const scale = (size - 2 * pad) / span;
  const ox = (size - (x1 - x0) * scale) / 2;
  const oy = (size - (y1 - y0) * scale) / 2;
  return pts.map(([x, y]) => [ox + (x - x0) * scale, oy + (y - y0) * scale]);
}

const d = (pts: [number, number][]) =>
  pts.map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${x.toFixed(1)} ${y.toFixed(1)}`).join('');

/** The section's line in its blaze colour, start and end marked; a plain ground until it loads. */
export function TrailThumb({
  geometry,
  colour,
}: {
  geometry: SectionGeometry | undefined;
  colour: string;
}) {
  const pts = geometry ? fitLine(geometry.line) : [];
  const first = pts[0];
  const last = pts[pts.length - 1];
  const { line, outline } = trailColours(colour);
  const loop = first && last && Math.hypot(first[0] - last[0], first[1] - last[1]) < 4;
  return (
    <svg
      className={pts.length > 0 ? 'thumb' : 'thumb thumb-wait'}
      viewBox={`0 0 ${String(SIZE)} ${String(SIZE)}`}
      aria-hidden="true"
      focusable="false"
    >
      <rect width={SIZE} height={SIZE} className="thumb-ground" />
      {first && last && (
        <>
          <path d={d(pts)} className="thumb-casing" stroke={outline} />
          <path d={d(pts)} className="thumb-line" stroke={line} />
          {!loop && <circle cx={last[0]} cy={last[1]} r="4.5" className="thumb-end" />}
          <circle cx={first[0]} cy={first[1]} r="4.5" className="thumb-start" />
        </>
      )}
    </svg>
  );
}
