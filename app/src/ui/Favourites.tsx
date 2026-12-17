// Starred hikes: the star button (on result cards and the detail view) and the list. The list
// shows what was saved (name, distance, climb), so it works before any data has loaded.
import { getLang, num, t } from '../i18n.ts';
import { km } from './format.ts';
import { Icon } from './icons.tsx';
import type { Favourite } from './personal.ts';

/** What happened when a favourite was tapped, shown under the list. */
export type FavouriteNote = {
  key: string;
  kind: 'checking' | 'unreachable' | 'gone' | 'needOrigin';
};

/** A favourite's name in the current language (English falls back to the local name). */
export function favouriteName(f: Favourite): { name: string; generated: boolean } {
  const en = getLang() === 'en' && f.nameEn !== undefined && f.nameEn !== '';
  return en
    ? { name: f.nameEn ?? f.name, generated: f.nameEnGenerated }
    : { name: f.name, generated: f.nameGenerated };
}

export function StarButton({ starred, onToggle }: { starred: boolean; onToggle: () => void }) {
  const label = t(starred ? 'fav.remove' : 'fav.add');
  return (
    <button
      type="button"
      className={starred ? 'star starred' : 'star'}
      name="star"
      aria-pressed={starred}
      aria-label={label}
      title={label}
      onClick={(e) => {
        e.stopPropagation();
        onToggle();
      }}
    >
      <Icon name="star" filled={starred} />
    </button>
  );
}

export function Favourites({
  list,
  note,
  onOpen,
  onRemove,
}: {
  list: readonly Favourite[];
  note: FavouriteNote | undefined;
  onOpen: (f: Favourite) => void;
  onRemove: (f: Favourite) => void;
}) {
  return (
    <section className="card favourites" data-testid="favourites">
      <h2 className="card-title">
        {t('fav.title')}
        {list.length > 0 && <span className="count num"> ({num(list.length)})</span>}
      </h2>
      {list.length === 0 ? (
        <p className="hint">{t('fav.empty')}</p>
      ) : (
        <ul className="fav-list">
          {list.map((f) => {
            const { name, generated } = favouriteName(f);
            const n = note?.key === f.key ? note : undefined;
            return (
              <li key={f.key} className="fav">
                <button
                  type="button"
                  className="fav-open"
                  aria-label={t('fav.open', { name })}
                  onClick={() => {
                    onOpen(f);
                  }}
                >
                  <span className="fav-name">
                    <bdi className={generated ? 'generated' : undefined}>{name}</bdi>
                    {f.isLoop && <small className="tag">{t('results.loop')}</small>}
                  </span>
                  <span className="fav-facts">
                    {km(f.trailM)} · {t('results.climb', { m: num(Math.round(f.climbM)) })}
                  </span>
                </button>
                <StarButton
                  starred
                  onToggle={() => {
                    onRemove(f);
                  }}
                />
                {n && (
                  <p
                    className={n.kind === 'checking' ? 'hint fav-note' : 'hint warn fav-note'}
                    role="status"
                    data-testid={`fav-${n.kind}`}
                  >
                    {t(`fav.${n.kind}`, { name })}
                  </p>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
