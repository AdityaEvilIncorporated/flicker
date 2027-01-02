import { useEffect, useRef, useSyncExternalStore } from 'react';

const AGAIN_MS = 30_000;
/** What a screen loaded is still fresh for this long after it closed. */
const FRESH_MS = 5_000;

/** Two short tones. A browser keeps quiet until the person has touched the page once. */
function beep() {
  try {
    const audio = new AudioContext();
    const gain = audio.createGain();
    gain.gain.value = 0.15;
    gain.connect(audio.destination);
    for (const [at, pitch] of [
      [0, 880],
      [0.2, 1175],
    ] as const) {
      const tone = audio.createOscillator();
      tone.frequency.value = pitch;
      tone.connect(gain);
      tone.start(audio.currentTime + at);
      tone.stop(audio.currentTime + at + 0.15);
    }
    setTimeout(() => void audio.close(), 600);
    navigator.vibrate?.([150, 80, 150]);
  } catch {
    // No sound on this device. The screen still says what is waiting.
  }
}

/** Sounds when something new needs this person, and again while it still does. */
export function useRing(ids: readonly string[]) {
  const heard = useRef(new Set<string>());
  const key = [...ids].sort().join();
  useEffect(() => {
    const now = key === '' ? [] : key.split(',');
    if (now.some((id) => !heard.current.has(id))) beep();
    heard.current = new Set(now);
    if (now.length === 0) return undefined;
    const timer = setInterval(beep, AGAIN_MS);
    return () => clearInterval(timer);
  }, [key]);
}

/**
 * For a dock that sounds on every page, from a part for `app.always`. A screen that has loaded what
 * waits sounds by itself with `useRingHere`, and the part listens only while `useRingsHere` is false,
 * which starts a moment after such a screen closed. Otherwise the same is asked for twice, and again
 * on every change of page, and a device may ask only so much in a minute.
 */
export function createRing() {
  let screens = 0;
  const listeners = new Set<() => void>();
  const count = (by: number) => {
    screens += by;
    listeners.forEach((listener) => listener());
  };
  const listen = (listener: () => void) => {
    listeners.add(listener);
    return () => void listeners.delete(listener);
  };
  return {
    useRingHere(ids: readonly string[]) {
      useRing(ids);
      useEffect(() => {
        count(1);
        return () => void setTimeout(() => count(-1), FRESH_MS);
      }, []);
    },
    useRingsHere: () => useSyncExternalStore(listen, () => screens > 0),
  };
}
