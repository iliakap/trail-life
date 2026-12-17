// The About sheet: disclaimer, data credits, the data build date and the app version. A modal
// <dialog>, so focus stays inside it and Escape closes it.
import { useEffect, useRef, useState } from 'react';
import type { Manifest } from '@trail-transit/shared';
import { t, useLang, type MessageKey } from '../i18n.ts';

/** `version.txt` at the site root, written by the deploy; absent in dev and in local builds. */
const VERSION_URL = new URL('version.txt', document.baseURI).href;

/** Read the deployed version; undefined when there is none (or the answer is not a version). */
export async function fetchVersion(fetchFn: typeof fetch = fetch): Promise<string | undefined> {
  try {
    const res = await fetchFn(VERSION_URL, { cache: 'no-cache' });
    if (!res.ok) return undefined;
    const text = (await res.text()).trim();
    // A dev server answers unknown paths with index.html: only accept a short token.
    return /^[\w.+-]{1,40}$/.test(text) ? text : undefined;
  } catch {
    return undefined;
  }
}

const CREDITS: { name: MessageKey; desc: MessageKey; url: string }[] = [
  {
    name: 'about.osm',
    desc: 'about.osmDesc',
    url: 'https://www.openstreetmap.org/copyright',
  },
  {
    name: 'about.mot',
    desc: 'about.motDesc',
    url: 'https://www.gov.il/en/departments/ministry_of_transport_and_road_safety',
  },
  {
    name: 'about.srtm',
    desc: 'about.srtmDesc',
    url: 'https://www.earthdata.nasa.gov/data/instruments/srtm',
  },
  { name: 'about.otm', desc: 'about.otmDesc', url: 'https://opentopomap.org' },
];

export function About({
  open,
  onClose,
  manifest,
}: {
  open: boolean;
  onClose: () => void;
  manifest: Manifest | undefined;
}) {
  useLang();
  const dialog = useRef<HTMLDialogElement>(null);
  const [version, setVersion] = useState<string | null | undefined>(undefined);

  useEffect(() => {
    const d = dialog.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);

  useEffect(() => {
    if (!open || version !== undefined) return;
    void fetchVersion().then((v) => {
      setVersion(v ?? null);
    });
  }, [open, version]);

  return (
    <dialog
      ref={dialog}
      className="about"
      aria-labelledby="about-title"
      data-testid="about"
      onClose={onClose}
      onClick={(e) => {
        // A click on the backdrop (the dialog element itself) closes the sheet.
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="about-body">
        <h2 id="about-title">{t('about.title')}</h2>
        <h3>{t('about.disclaimerTitle')}</h3>
        <p>{t('about.disclaimer')}</p>
        <p>{t('about.noAlerts')}</p>
        <h3>{t('about.privacyTitle')}</h3>
        <p data-testid="about-privacy">{t('about.privacy')}</p>
        <h3>{t('about.creditsTitle')}</h3>
        <ul>
          {CREDITS.map((c) => (
            <li key={c.name}>
              <a href={c.url} target="_blank" rel="noopener noreferrer">
                {c.name === 'about.osm' && '© '}
                {t(c.name)}
              </a>
              {': '}
              {t(c.desc)}
              {c.name === 'about.osm' && (
                <>
                  {' ('}
                  <a
                    href="https://opendatacommons.org/licenses/odbl/"
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    ODbL
                  </a>
                  {')'}
                </>
              )}
              {'.'}
            </li>
          ))}
        </ul>
        <h3>{t('about.builtTitle')}</h3>
        <p>
          {manifest && (
            <>
              {t('about.dataBuilt', { date: manifest.builtAt.slice(0, 10) })}
              <br />
            </>
          )}
          {t('about.version', { version: version ?? t('about.versionUnknown') })}
        </p>
        <button type="button" className="button primary" onClick={onClose}>
          {t('about.close')}
        </button>
      </div>
    </dialog>
  );
}
