import { useCallback, useEffect, useRef, useState } from 'react';
import type { Ticket } from './model';

const KEY = 'kitchen.sound';
const isOn = () => localStorage.getItem(KEY) !== 'off';

/**
 * One for the whole app and not one for each page: a browser lets it play once the page has been
 * touched, and a new one, opened when the screen locks, might have to wait for a tap.
 */
let audio: AudioContext | undefined;
let users = 0;
let rest: number | undefined;
const REST_MS = 5_000;

function wake(): Promise<void> {
  audio ??= new AudioContext();
  return audio.resume();
}

function play(): void {
  const context = audio;
  if (!isOn() || context?.state !== 'running') return;
  for (const [frequency, delay] of [
    [880, 0],
    [1320, 0.2],
  ] as const) {
    const tone = context.createOscillator();
    const volume = context.createGain();
    tone.frequency.value = frequency;
    volume.gain.setValueAtTime(0.4, context.currentTime + delay);
    volume.gain.exponentialRampToValueAtTime(0.001, context.currentTime + delay + 0.35);
    tone.connect(volume).connect(context.destination);
    tone.start(context.currentTime + delay);
    tone.stop(context.currentTime + delay + 0.4);
  }
}

/** Which station this device shows. A tablet at one station stays on it. */
export const STATION = 'kitchen.station';

/**
 * What should make a sound the first time it is seen. By its line, which is the same before and after
 * the server has an order that came by QR.
 */
const callsFor = (tickets: readonly Ticket[]) =>
  tickets.flatMap((t) =>
    t.mark === 'cancelled'
      ? t.items.map((i) => `cancelled ${i.lineId}/${i.part}`)
      : t.items.filter((i) => i.state === 'new' && !i.held).map((i) => `${i.lineId}/${i.part}`),
  );

/** Kept from page to page and through a lock, so nothing sounds twice or is missed in between. */
let heard: { station: string; ids: Set<string> } | undefined;

/** Two short notes when there is something this device has not sounded for. */
export function useRing(tickets: readonly Ticket[] | undefined, station: string): void {
  useEffect(() => {
    if (!tickets) return;
    const ids = callsFor(tickets);
    const known = heard?.station === station ? heard.ids : undefined;
    if (known && ids.some((id) => !known.has(id))) play();
    heard = { station, ids: new Set([...(known ?? []), ...ids]) };
  }, [tickets, station]);
}

/**
 * The sound of new tickets. On unless turned off on this device. A browser plays nothing until the
 * page has been touched, which `ready` tells.
 */
export function useSound() {
  const [on, setOn] = useState(isOn);
  const [ready, setReady] = useState(false);

  const start = useCallback(() => void wake().then(() => setReady(audio?.state === 'running')), []);

  useEffect(() => {
    users += 1;
    window.clearTimeout(rest);
    start();
    window.addEventListener('pointerdown', start);
    return () => {
      users -= 1;
      window.removeEventListener('pointerdown', start);
      // Not at once: the next page of the kitchen may need it.
      window.clearTimeout(rest);
      if (users === 0) rest = window.setTimeout(() => void audio?.suspend(), REST_MS);
    };
  }, [start]);

  // Whether the button said "Tap for sound" when the finger went down. The tap itself starts it.
  const silent = useRef(false);
  const press = () => {
    silent.current = on && !ready;
  };
  const toggle = () => {
    start();
    if (silent.current) {
      silent.current = false;
      return;
    }
    setOn(!on);
    localStorage.setItem(KEY, on ? 'off' : 'on');
  };
  return { on, ready, press, toggle };
}

/** Keeps the screen on while the board is open, where the browser can. */
export function useAwake() {
  useEffect(() => {
    let held: WakeLockSentinel | undefined;
    let left = false;
    const ask = () => {
      if (document.visibilityState !== 'visible' || !('wakeLock' in navigator)) return;
      void navigator.wakeLock.request('screen').then(
        (lock) => {
          if (left) void lock.release();
          else held = lock;
        },
        // Low battery, for example. The board works either way.
        () => undefined,
      );
    };
    ask();
    document.addEventListener('visibilitychange', ask);
    return () => {
      left = true;
      document.removeEventListener('visibilitychange', ask);
      void held?.release();
    };
  }, []);
}
