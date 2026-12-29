import { callServer } from '@flicker/dock-sdk/ui';
import { useEffect } from 'react';
import { offline } from '../offline/client';
import { flags } from './flags';

/** How often the server hears that someone is touching the screen without saving anything. */
const TOUCH_MS = 60_000;
const CHECK_MS = 5_000;

/**
 * Locks a shared device that nobody has touched for this long. The server does the same by itself;
 * this hides the screen. Time is compared, not counted, so a sleeping phone locks as it wakes.
 */
export function useIdleLock(minutes: number, lock: () => void) {
  useEffect(() => {
    const limit = minutes * 60_000;
    let told = Date.now();
    flags.setActive(told);
    const expired = () => Date.now() - flags.lastActive() >= limit;
    const check = () => {
      if (expired()) lock();
    };
    const used = (event: Event) => {
      // A tap on a phone that slept must not count or fire the control under the finger.
      if (expired()) {
        event.preventDefault();
        event.stopPropagation();
        return lock();
      }
      if (event.type === 'click') return;
      const now = Date.now();
      flags.setActive(now);
      offline.touch();
      if (now - told >= TOUCH_MS) {
        told = now;
        void callServer('/api/staff-session/touch', { method: 'POST', body: {} }).catch(
          () => undefined,
        );
      }
    };
    const timer = setInterval(check, CHECK_MS);
    const events = ['pointerdown', 'keydown', 'click'] as const;
    for (const name of events) window.addEventListener(name, used, true);
    document.addEventListener('visibilitychange', check);
    return () => {
      clearInterval(timer);
      for (const name of events) window.removeEventListener(name, used, true);
      document.removeEventListener('visibilitychange', check);
    };
  }, [minutes, lock]);
}
