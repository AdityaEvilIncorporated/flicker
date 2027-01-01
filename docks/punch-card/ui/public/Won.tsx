import { cx } from '@flicker/ui';
import { useEffect, useRef, type ReactNode } from 'react';
import {
  Counted,
  INK,
  isCalm,
  landingMs,
  Stamps,
  themeClass,
  untilTapped,
  type Theme,
} from '../look';

/** A moment to see the full card before it turns. */
const HOLD_MS = 180;
const HALF_MS = 230;
/** Round bits of paper, as a punch leaves them. */
const BITS = Array.from({ length: 18 }, (_, i) => {
  const angle = (i / 18) * 2 * Math.PI + (i % 3) * 0.2;
  const far = 90 + ((i * 37) % 60);
  return { x: Math.cos(angle) * far * 1.25, y: Math.sin(angle) * far * 0.8 - 40 };
});
const PAPER = ['bg-new-order', 'bg-(--card)', 'bg-current'];

const fly = (paper: HTMLElement, delay = 0): Animation[] =>
  [...paper.children].map((bit, i) => {
    const { x, y } = BITS[i] ?? { x: 0, y: 0 };
    return bit.animate(
      [
        { transform: 'none', opacity: 1, easing: 'cubic-bezier(0.1, 0.7, 0.4, 1)' },
        { transform: `translate(${x}px, ${y}px)`, opacity: 1, offset: 0.45, easing: 'ease-in' },
        { transform: `translate(${x * 1.15}px, ${y + 110}px)`, opacity: 0 },
      ],
      { duration: 900, delay },
    );
  });

/**
 * The card that was just filled: its last stamps land, it turns over, and the reward is on its back.
 * `onDone` is called when the reward lies there, at once after a tap.
 */
export function Won({
  from,
  needed,
  name,
  theme,
  playing,
  onDone,
  children,
}: {
  from: number;
  needed: number;
  name: string;
  theme: Theme;
  playing: boolean;
  onDone: () => void;
  children: ReactNode;
}) {
  const front = useRef<HTMLDivElement>(null);
  const back = useRef<HTMLDivElement>(null);
  const bits = useRef<HTMLDivElement>(null);
  const done = useRef(onDone);
  useEffect(() => {
    done.current = onDone;
  }, [onDone]);
  useEffect(() => {
    if (!playing || !front.current || !back.current || !bits.current) return undefined;
    const turn = landingMs(needed - from) + HOLD_MS;
    const away = front.current.animate(
      [
        { transform: 'perspective(900px) rotateY(0)' },
        { transform: 'perspective(900px) rotateY(90deg)' },
      ],
      { duration: HALF_MS, delay: turn, easing: 'ease-in', fill: 'both' },
    );
    const here = back.current.animate(
      [
        { transform: 'perspective(900px) rotateY(-90deg)', easing: 'ease-out' },
        { transform: 'perspective(900px) rotateY(9deg)', offset: 0.7, easing: 'ease-in-out' },
        { transform: 'perspective(900px) rotateY(0)' },
      ],
      { duration: HALF_MS * 2, delay: turn + HALF_MS, fill: 'both' },
    );
    const paper = fly(bits.current, turn + HALF_MS);
    let gone = false;
    here.finished.then(
      () => !gone && done.current(),
      () => undefined,
    );
    const stop = untilTapped([away, here]);
    return () => {
      gone = true;
      stop();
      // Paper in the air falls on. After an early tap it never flies.
      paper.filter((p) => Number(p.currentTime) < turn + HALF_MS).forEach((p) => p.cancel());
    };
  }, [playing, from, needed]);

  // Once it lies there, a tap throws the paper again.
  useEffect(() => {
    const el = back.current;
    if (playing || !el) return undefined;
    const again = () => bits.current && !isCalm() && fly(bits.current);
    el.addEventListener('click', again);
    return () => el.removeEventListener('click', again);
  }, [playing]);

  return (
    <div className={cx('relative grid', INK[theme])}>
      {/* It stays when it is over, so that the page below does not jump. */}
      <div
        ref={front}
        aria-hidden
        className={cx(
          themeClass(theme),
          'flex flex-col gap-4 py-5 [grid-area:1/1]',
          !playing && 'invisible',
        )}
      >
        <p className="text-heading">
          <Counted from={from} to={needed} /> of {needed} stamps
        </p>
        <Stamps stamps={needed} needed={needed} from={from} name={name} />
      </div>
      <div
        ref={back}
        role="status"
        className={cx(
          themeClass(theme),
          'flex min-h-52 flex-col justify-center gap-2 py-5 [grid-area:1/1]',
        )}
      >
        {children}
      </div>
      <div ref={bits} aria-hidden className="pointer-events-none absolute top-1/2 left-1/2">
        {BITS.map((_, i) => (
          <span
            key={i}
            className={cx('absolute size-2.5 rounded-full opacity-0', PAPER[i % PAPER.length])}
          />
        ))}
      </div>
    </div>
  );
}
