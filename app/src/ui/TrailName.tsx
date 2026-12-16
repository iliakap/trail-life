import { t } from '../i18n.ts';
import type { SearchHit } from '../protocol.ts';

/** The English name to show and whether it was generated (must be marked, DESIGN §6.3). */
export function displayName(h: SearchHit): { name: string; generated: boolean } {
  return h.nameEn !== undefined
    ? { name: h.nameEn, generated: h.nameEnGenerated }
    : { name: h.name, generated: h.nameGenerated };
}

export function TrailName({ hit }: { hit: SearchHit }) {
  const { name, generated } = displayName(hit);
  return (
    <>
      <span className={generated ? 'generated' : undefined}>{name}</span>
      {generated && <small className="tag">{t('results.generated')}</small>}
      {hit.isLoop && <small className="tag">{t('results.loop')}</small>}
    </>
  );
}
