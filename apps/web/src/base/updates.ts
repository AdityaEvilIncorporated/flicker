import { useEffect, useRef } from 'react';
import { offline, reloadQuietly } from '../offline/client';

/** A till that is never closed still looks for a new version this often. */
const LOOK_MS = 60 * 60_000;
/** Nobody has touched a locked screen for this long. */
const QUIET_MS = 5_000;
/**
 * After a reload a browser plays no sound until it is touched, so a kitchen screen that still shows its
 * board waits until the kitchen has surely closed.
 */
export const BOARD_QUIET_MS = 4 * 60 * 60_000;
const CHECK_MS = 2_000;

/** Without the internet this fails, and is tried again later. */
const look = () =>
  void navigator.serviceWorker
    ?.getRegistration()
    .then((r) => r?.update())
    .catch(() => undefined);

/**
 * Lets a new version of the app take over, but only while the screen is locked and left alone, so
 * that nothing being typed is ever lost. Saved records are on the device and stay.
 */
export function useQuietUpdates(quiet: boolean, quietMs = QUIET_MS) {
  const quietNow = useRef(quiet);
  const howLong = useRef(quietMs);
  useEffect(() => {
    quietNow.current = quiet;
    howLong.current = quietMs;
    if (quiet) look();
  }, [quiet, quietMs]);

  useEffect(() => {
    const workers = navigator.serviceWorker;
    if (!workers) return;
    let touched = Date.now();
    // The first install also takes control; only a later change is a new version.
    let controlled = workers.controller !== null;
    let stale = false;
    const touch = () => (touched = Date.now());
    const changed = () => {
      if (controlled) stale = true;
      controlled = true;
    };
    const check = async () => {
      if (!quietNow.current || Date.now() - touched < howLong.current) return;
      // Leaving with unsent records makes the browser ask "leave site?", so wait until they left.
      if (offline.status().waiting > 0) return;
      if (stale) return reloadQuietly();
      const registration = await workers.getRegistration();
      // Note: activating deletes the old cache; another open tab may need a reload before lazy chunks load.
      registration?.waiting?.postMessage('use-new-version');
    };
    workers.addEventListener('controllerchange', changed);
    window.addEventListener('pointerdown', touch, true);
    window.addEventListener('keydown', touch, true);
    const timer = setInterval(() => void check(), CHECK_MS);
    const hourly = setInterval(look, LOOK_MS);
    return () => {
      workers.removeEventListener('controllerchange', changed);
      window.removeEventListener('pointerdown', touch, true);
      window.removeEventListener('keydown', touch, true);
      clearInterval(timer);
      clearInterval(hourly);
    };
  }, []);
}
