import { t } from '../i18n.ts';
import type { LoadSummary } from '../protocol.ts';

const nf = new Intl.NumberFormat('en-US');
const kb = (bytes: number) => `${nf.format(Math.round(bytes / 1024))} KB`;
const ms = (n: number) => `${nf.format(Math.round(n))} ms`;

export function Summary({ summary: s }: { summary: LoadSummary }) {
  const rows: [string, string][] = [
    [t('summary.stops'), nf.format(s.stopCount)],
    [t('summary.routes'), nf.format(s.routeCount)],
    [t('summary.patterns'), nf.format(s.patternCount)],
    [t('summary.trips'), nf.format(s.tripCount)],
  ];
  if (s.hasTrails)
    rows.push(
      [t('summary.pieces'), nf.format(s.pieceCount)],
      [t('summary.accessPoints'), nf.format(s.accessPointCount)],
      [t('summary.sections'), nf.format(s.sectionCount)],
    );
  rows.push(
    [t('summary.downloaded'), kb(s.downloadedBytes)],
    [t('summary.time'), ms(s.timings.total)],
  );
  return (
    <section className="summary-body">
      <h2 className="visually-hidden">{t('summary.title')}</h2>
      <dl className="summary num">
        {rows.map(([k, v]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
      </dl>
      {!s.hasTrails && <p>{t('summary.noTrails')}</p>}
    </section>
  );
}
