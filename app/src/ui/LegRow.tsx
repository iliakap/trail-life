// A result's journey at a glance: walk, the lines ridden out, the hike, and the lines back.
import { Fragment } from 'react';
import { t } from '../i18n.ts';
import type { SearchHit, SearchLeg, SearchRideLeg } from '../protocol.ts';
import { Icon } from './icons.tsx';

/** A line number in a filled pill (teal for buses, dark grey for trains). */
export function LinePill({ leg, small = false }: { leg: SearchRideLeg; small?: boolean }) {
  const train = leg.routeType === 2;
  const cls = ['pill', train ? 'pill-train' : 'pill-bus', small ? 'pill-small' : '']
    .filter((c) => c !== '')
    .join(' ');
  return (
    <span className={cls}>
      {!small && <Icon name={train ? 'train' : 'bus'} />}
      <bdi>{train ? t('results.train') : leg.line}</bdi>
    </span>
  );
}

const rides = (legs: readonly SearchLeg[]) =>
  legs.filter((l): l is SearchRideLeg => l.kind === 'ride');

function Sep() {
  return <Icon name="chevron" className="leg-sep" />;
}

export function LegRow({ hit }: { hit: SearchHit }) {
  const out = rides(hit.legsOut);
  const back = rides(hit.legsBack);
  const walksFirst = hit.legsOut[0]?.kind === 'walk' && Math.round(hit.legsOut[0].minutes) > 0;
  return (
    <div className="leg-row" aria-hidden="true">
      {walksFirst && (
        <>
          <Icon name="walk" className="leg-walk" />
          <Sep />
        </>
      )}
      {out.map((l, i) => (
        <Fragment key={i}>
          <LinePill leg={l} />
          <Sep />
        </Fragment>
      ))}
      <Icon name="hike" className="leg-hike" />
      <span className="leg-back">
        <Icon name="ret" />
        <span>{t('results.back')}</span>
        {back.length === 0 ? (
          <Icon name="walk" className="leg-walk" />
        ) : (
          back.map((l, i) => <LinePill key={i} leg={l} />)
        )}
      </span>
    </div>
  );
}
