import type { Manifest } from '@trail-transit/shared';
import { t } from '../i18n.ts';

export function Footer({ manifest }: { manifest: Manifest | undefined }) {
  return (
    <footer className="footer">
      <p>{t('footer.disclaimer')}</p>
      <p>{t('footer.credits')}</p>
      {manifest && <p>{t('footer.built', { date: manifest.builtAt.slice(0, 10) })}</p>}
    </footer>
  );
}
