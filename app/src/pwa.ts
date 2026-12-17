// Registers the service worker (production builds only: the dev server has none), and handles
// the two things a new deploy can do to an open tab.
import { useSyncExternalStore } from 'react';

const supported = (): boolean => import.meta.env.PROD && 'serviceWorker' in navigator;
const isControlled = (): boolean => navigator.serviceWorker.controller !== null;

/** Resolves with the registration, or undefined when there is no worker or registering failed. */
let registration: Promise<ServiceWorkerRegistration | undefined> = Promise.resolve(undefined);

// A new worker took control of a page that already had one: the open page may be running old
// code, so offer a reload (never reload silently under the user).
let updateReady = false;
const listeners = new Set<() => void>();

export function registerServiceWorker(): void {
  if (!supported()) return;
  const hadController = navigator.serviceWorker.controller !== null;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController || updateReady) return;
    updateReady = true;
    for (const l of listeners) l();
  });
  // Relative to the page, so it works under any base path (GitHub Pages: /trail-life/).
  registration = navigator.serviceWorker
    .register(new URL('sw.js', document.baseURI))
    .catch((e: unknown) => {
      console.warn('Service worker registration failed', e);
      return undefined;
    });

  // After a deploy an old tab may ask for a lazy chunk that no longer exists: reload once.
  window.addEventListener('vite:preloadError', () => {
    try {
      if (sessionStorage.getItem('tt-preload-reload')) return;
      sessionStorage.setItem('tt-preload-reload', '1');
    } catch {
      return;
    }
    window.location.reload();
  });
}

/** True once a new version has taken over from the one this page loaded with. */
export function useUpdateReady(): boolean {
  return useSyncExternalStore(
    (fn) => {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    () => updateReady,
    () => false,
  );
}

/**
 * On the very first visit the page is not controlled by the service worker yet, so the data
 * fetched now would bypass its cache and the app would not work offline after one load. Wait
 * (at most `timeoutMs`) until the new worker takes control. Returns at once when a worker
 * controls the page, when one is already active (a forced reload skips it: it won't take
 * control again), when registering failed, or when there is no service worker support.
 */
export async function whenControlled(timeoutMs = 4000): Promise<void> {
  if (!supported() || isControlled()) return;
  const reg = await registration;
  if (!reg || reg.active || isControlled()) return;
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
