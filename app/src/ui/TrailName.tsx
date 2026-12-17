import { getLang, t } from '../i18n.ts';
import type { SearchHit } from '../protocol.ts';

/**
 * The name to show in the current language and whether it was generated (must be marked,
 * TECH_DESIGN §6.3). Hebrew shows the Hebrew name; English the English one, else the Hebrew one.
 */
export function displayName(h: SearchHit): { name: string; generated: boolean } {
  return getLang() === 'he' || h.nameEn === undefined
    ? { name: h.name, generated: h.nameGenerated }
    : { name: h.nameEn, generated: h.nameEnGenerated };
}

export function TrailName({ hit }: { hit: SearchHit }) {
  const { name, generated } = displayName(hit);
  return (
    <>
      <bdi className={generated ? 'generated' : undefined}>{name}</bdi>
      {generated && <small className="tag">{t('results.generated')}</small>}
      {hit.isLoop && <small className="tag">{t('results.loop')}</small>}
    </>
  );
}
