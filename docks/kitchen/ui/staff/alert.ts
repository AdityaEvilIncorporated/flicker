import { useCallback, useEffect, useRef, useState } from 'react';

const KEY = 'kitchen.sound';

/**
 * Two short notes for something new. On unless turned off on this device. A browser plays nothing
 * until the page has been touched, which `ready` tells.
 */
export function useSound() {
  const [on, setOn] = useState(() => localStorage.getItem(KEY) !== 'off');
  const audio = useRef<AudioContext>(undefined);
  const [ready, setReady] = useState(false);

  const wake = useCallback(() => {
    const context = (audio.current ??= new AudioContext());
    void context.resume().then(() => setReady(context.state === 'running'));
  }, []);

  useEffect(() => {
    wake();
    window.addEventListener('pointerdown', wake);
    return () => {
      window.removeEventListener('pointerdown', wake);
      void audio.current?.close();
      audio.current = undefined;
    };
  }, [wake]);

  const play = useCallback(() => {
    const context = audio.current;
    if (!on || context?.state !== 'running') return;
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
  }, [on]);

  // Whether the button said "Tap for sound" when the finger went down. The tap itself starts it.
  const silent = useRef(false);
  const press = () => {
    silent.current = on && !ready;
  };
  const toggle = () => {
    wake();
    if (silent.current) {
      silent.current = false;
      return;
    }
    setOn(!on);
    localStorage.setItem(KEY, on ? 'off' : 'on');
  };
  return { on, ready, press, toggle, play };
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
