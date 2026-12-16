// Registers the service worker (production builds only: the dev server has none).

const supported = (): boolean => import.meta.env.PROD && 'serviceWorker' in navigator;

export function registerServiceWorker(): void {
  if (!supported()) return;
  // Relative to the page, so it works under any base path (GitHub Pages: /trail-life/).
  navigator.serviceWorker.register(new URL('sw.js', document.baseURI)).catch((e: unknown) => {
    console.warn('Service worker registration failed', e);
  });
}

/**
 * On the very first visit the page is not controlled by the service worker yet, so the data
 * fetched now would bypass its cache and the app would not work offline after one load. Wait
 * (at most `timeoutMs`) until the new worker takes control. Returns at once when a worker
 * controls the page, when one is already active (a forced reload skips it: it won't take
 * control again), or when there is no service worker support.
 */
export async function whenControlled(timeoutMs = 4000): Promise<void> {
  if (!supported() || navigator.serviceWorker.controller) return;
  const reg = await navigator.serviceWorker.getRegistration();
  if (reg?.active) return;
  await new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(timer);
      navigator.serviceWorker.removeEventListener('controllerchange', done);
      resolve();
    };
    const timer = setTimeout(done, timeoutMs);
    navigator.serviceWorker.addEventListener('controllerchange', done);
  });
}
