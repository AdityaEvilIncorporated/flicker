import { Gift } from 'lucide-react';
import { cx } from '@flicker/ui';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { Rules } from './model';

export type Theme = Rules['theme'];

export const THEME_NAMES: Record<Theme, string> = {
  plain: 'Plain',
  leaf: 'Leaf',
  spice: 'Spice',
  night: 'Night',
};
/** The ink, and `--card` for the paper, which also shows where a stamp's ink is left open. */
export const INK: Record<Theme, string> = {
  plain: 'text-on-surface [--card:var(--ui-surface-bright)]',
  leaf: 'text-on-primary [--card:var(--ui-primary)]',
  spice: 'text-on-secondary-container [--card:var(--ui-secondary-container)]',
  night: 'text-inverse-on-surface [--card:var(--ui-inverse-surface)]',
};
export const themeClass = (theme: Theme) => cx('rounded-lg bg-(--card) p-4', INK[theme]);

export const isCalm = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Ends movements at a tap or a key. The function it gives back stops them without ending them. */
export function untilTapped(moving: readonly Animation[]): () => void {
  const skip = () => moving.forEach((m) => m.finish());
  window.addEventListener('pointerdown', skip);
  window.addEventListener('keydown', skip);
  return () => {
    window.removeEventListener('pointerdown', skip);
    window.removeEventListener('keydown', skip);
    moving.forEach((m) => m.cancel());
  };
}

/** Above this many, the stamps are small and have no numbers. */
const MOST_LARGE = 20;
/** No two stamps are put down equally straight. */
const TILTS = [-9, 5, -3, 11, -6, 8, -12, 3];
const LAND_MS = 420;
/** When in that time the stamp is on the paper. */
const TOUCH_MS = LAND_MS * 0.45;
/** All stamps together take no longer than this, so a card of fifty is not a wait. */
const ALL_MS = 500;
export const landingMs = (count: number) =>
  count === 0 ? 0 : LAND_MS + Math.min(ALL_MS, (count - 1) * 110);

/** From one stamp to the next. */
const stepMs = (count: number) => (count > 1 ? (landingMs(count) - LAND_MS) / (count - 1) : 0);

/** A short knock in the hand for each stamp. Phones allow it only after the page was touched. */
function knock(count: number): () => void {
  if (typeof navigator.vibrate !== 'function' || !navigator.userActivation?.hasBeenActive) {
    return () => undefined;
  }
  const rest = Math.max(stepMs(count) - 14, 0);
  const timer = setTimeout(
    () =>
      navigator.vibrate(
        Array.from({ length: count }, () => [14, rest])
          .flat()
          .slice(0, -1),
      ),
    TOUCH_MS,
  );
  return () => clearTimeout(timer);
}

/** The edge of a stamp: sixteen round teeth. */
const SEAL = (() => {
  const teeth = 16;
  const at = (i: number) => {
    const a = (i / teeth) * 2 * Math.PI;
    return `${(50 + 44 * Math.sin(a)).toFixed(1)} ${(50 - 44 * Math.cos(a)).toFixed(1)}`;
  };
  const edge = Array.from({ length: teeth }, (_, i) => `A9 9 0 0 1 ${at(i + 1)}`);
  return `M${at(0)}${edge.join('')}Z`;
})();

/** The first letter of a name as a reader sees it, also in Hindi or Tamil. */
const initialOf = (name: string): string | undefined => {
  const [first] = new Intl.Segmenter('en-IN', { granularity: 'grapheme' }).segment(name.trim());
  return first?.segment.toUpperCase();
};

function Seal({ letter, small }: { letter: string | undefined; small: boolean }) {
  return (
    <svg viewBox="0 0 100 100" className="block size-full">
      <path d={SEAL} fill="currentColor" />
      {!small && (
        <circle cx="50" cy="50" r="36" fill="none" stroke="var(--card)" strokeWidth="2.5" />
      )}
      {letter !== undefined && !small ? (
        <text
          x="50"
          y="53"
          textAnchor="middle"
          dominantBaseline="central"
          fontSize="54"
          fill="var(--card)"
          className="figure"
        >
          {letter}
        </text>
      ) : (
        <path
          d="M32 52 45 65 69 37"
          fill="none"
          stroke="var(--card)"
          strokeWidth="9"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      )}
    </svg>
  );
}

/** One stamp comes down, presses the paper, and its ink spreads. */
function land(slot: HTMLElement, delay: number): Animation[] {
  const [seal, ink] = slot.children;
  const timing = { duration: LAND_MS, delay, fill: 'backwards' } as const;
  return [
    ...(seal
      ? [
          seal.animate(
            [
              { transform: 'scale(2.1) rotate(-16deg)', opacity: 0, easing: 'ease-in' },
              { transform: 'scale(0.88)', opacity: 1, offset: 0.45, easing: 'ease-out' },
              { transform: 'scale(1.05)', offset: 0.72 },
              { transform: 'none' },
            ],
            timing,
          ),
        ]
      : []),
    ...(ink
      ? [
          ink.animate(
            [
              { transform: 'scale(0.8)', opacity: 0 },
              { transform: 'scale(0.9)', opacity: 0.45, offset: 0.45, easing: 'ease-out' },
              { transform: 'scale(1.55)', opacity: 0 },
            ],
            timing,
          ),
        ]
      : []),
  ];
}

/** The reward in its box, rattling: `times` with a rest between. */
function rattle(box: Element, times: number, delay = 0): Animation {
  const turn = (deg: number, offset: number) => ({
    transform: `rotate(${deg}deg) scale(1.12)`,
    offset,
  });
  return box.animate(
    [
      { transform: 'none' },
      turn(-16, 0.05),
      turn(14, 0.11),
      turn(-10, 0.17),
      turn(7, 0.23),
      { transform: 'none', offset: 0.3 },
      { transform: 'none' },
    ],
    { duration: 1_700, iterations: times, delay, easing: 'ease-in-out' },
  );
}

/** An empty card's places appear one after the other, as if somebody draws them. */
function draw(places: readonly Element[]): Animation[] {
  const step = Math.min(45, ALL_MS / places.length);
  return places.map((place, i) =>
    place.animate(
      [
        { transform: 'scale(0.5) rotate(-60deg)', opacity: 0 },
        { transform: 'none', opacity: 1 },
      ],
      { duration: 260, delay: 260 + i * step, easing: 'ease-out', fill: 'backwards' },
    ),
  );
}

/** A wave through the stamps from the one that was touched. */
function ripple(grid: HTMLElement, { clientX, clientY }: MouseEvent) {
  if (isCalm()) return;
  const gift = grid.querySelector('[data-gift]');
  if (gift) rattle(gift, 1);
  for (const slot of grid.querySelectorAll('[data-stamp]')) {
    const box = slot.getBoundingClientRect();
    const far = Math.hypot(box.x + box.width / 2 - clientX, box.y + box.height / 2 - clientY);
    slot.firstElementChild?.animate(
      [
        { transform: 'none' },
        { transform: 'scale(0.8) rotate(-10deg)', offset: 0.3 },
        { transform: 'scale(1.1) rotate(5deg)', offset: 0.65 },
        { transform: 'none' },
      ],
      { duration: 460, delay: far * 0.9, easing: 'ease-in-out' },
    );
  }
}

/**
 * A card's stamps, with the reward in the last place. Those after `from` land one after the other, in
 * about a second. Left out, nothing moves. With one stamp to go, the reward rattles in its box.
 */
export function Stamps({
  stamps,
  needed,
  from = stamps,
  name = '',
  playful = false,
  fresh = false,
}: {
  stamps: number;
  needed: number;
  from?: number;
  /** The restaurant, whose first letter is on the stamp. A tick without it. */
  name?: string;
  /** The stamps answer a tap. Only for the guest. */
  playful?: boolean;
  /** A card seen for the first time: its empty places are drawn. */
  fresh?: boolean;
}) {
  const grid = useRef<HTMLDivElement>(null);
  const have = Math.max(Math.min(stamps, needed), 0);
  useEffect(() => {
    if (!grid.current || from >= have || isCalm()) return undefined;
    const slots = [...grid.current.querySelectorAll<HTMLElement>('[data-stamp]')].slice(from);
    const step = stepMs(slots.length);
    const pressed = grid.current.animate(
      [{ transform: 'none' }, { transform: 'scale(0.985)' }, { transform: 'none' }],
      { duration: 200, delay: (slots.length - 1) * step + LAND_MS * 0.42 },
    );
    const hush = playful ? knock(slots.length) : undefined;
    const stop = untilTapped([...slots.flatMap((slot, i) => land(slot, i * step)), pressed]);
    return () => {
      hush?.();
      stop();
    };
  }, [from, have, playful]);
  const nearly = playful && needed - have === 1;
  useEffect(() => {
    const gift = grid.current?.querySelector('[data-gift]');
    if (!nearly || !gift || isCalm()) return undefined;
    const moving = rattle(gift, 3, landingMs(have - from) + 200);
    return () => moving.cancel();
  }, [nearly, have, from]);
  useEffect(() => {
    if (!fresh || !grid.current || isCalm()) return undefined;
    return untilTapped(draw([...grid.current.children]));
  }, [fresh]);
  useEffect(() => {
    const el = grid.current;
    if (!playful || !el) return undefined;
    const tapped = (e: MouseEvent) => ripple(el, e);
    el.addEventListener('click', tapped);
    return () => el.removeEventListener('click', tapped);
  }, [playful]);

  const small = needed > MOST_LARGE;
  const letter = initialOf(name);
  return (
    <div
      ref={grid}
      aria-hidden
      data-raised
      className={cx(
        'grid',
        small ? 'grid-cols-10 gap-1' : 'grid-cols-[repeat(5,minmax(0,4rem))] gap-2',
      )}
    >
      {Array.from({ length: needed }, (_, i) =>
        i < have ? (
          <span
            key={i}
            data-stamp
            className="relative block aspect-square"
            style={{ rotate: `${TILTS[i % TILTS.length]}deg` }}
          >
            <span className="block size-full">
              <Seal letter={letter} small={small} />
            </span>
            <span className="absolute inset-0 rounded-full border-2 border-current opacity-0" />
          </span>
        ) : (
          <span
            key={i}
            className="grid aspect-square place-items-center rounded-full border-2 border-dashed border-current text-label"
          >
            {i === needed - 1 ? (
              <span data-gift className="block">
                <Gift className={small ? 'size-3.5' : 'size-6'} />
              </span>
            ) : small ? null : (
              i + 1
            )}
          </span>
        ),
      )}
    </div>
  );
}

/** How many stamps there are, counting along as they land. */
export function Counted({ from, to }: { from: number; to: number }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [shown, setShown] = useState(from);
  const [target, setTarget] = useState(to);
  if (target !== to) {
    setTarget(to);
    setShown(from);
  }
  useEffect(() => {
    const el = ref.current;
    if (from >= to || !el || isCalm()) return undefined;
    const end = () => setShown(to);
    const step = stepMs(to - from);
    const timers = Array.from({ length: to - from }, (_, i) =>
      setTimeout(
        () => {
          setShown((n) => Math.max(n, from + i + 1));
          el.animate([{ transform: 'scale(1.3)' }, { transform: 'none' }], {
            duration: 180,
            easing: 'ease-out',
          });
        },
        i * step + TOUCH_MS,
      ),
    );
    window.addEventListener('pointerdown', end);
    window.addEventListener('keydown', end);
    return () => {
      timers.forEach(clearTimeout);
      window.removeEventListener('pointerdown', end);
      window.removeEventListener('keydown', end);
    };
  }, [from, to]);
  return (
    <span ref={ref} className="figure inline-block text-display">
      {from >= to || isCalm() ? to : shown}
    </span>
  );
}

/** A new card is dealt onto the table. */
export function Dealt({ fresh, children }: { fresh: boolean; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!fresh || !ref.current || isCalm()) return undefined;
    return untilTapped([
      ref.current.animate(
        [
          {
            transform: 'translate(40%, 60vh) rotate(24deg)',
            easing: 'cubic-bezier(0.2, 0.8, 0.3, 1)',
          },
          { transform: 'translate(0, -6px) rotate(-2deg)', offset: 0.75, easing: 'ease-in-out' },
          { transform: 'none' },
        ],
        { duration: 620 },
      ),
    ]);
  }, [fresh]);
  return <div ref={ref}>{children}</div>;
}

/** Words that grow into place once. */
export function Arrive({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!ref.current || isCalm()) return undefined;
    return untilTapped([
      ref.current.animate(
        [
          { transform: 'scale(0.8)', opacity: 0 },
          { transform: 'scale(1.06)', opacity: 1, offset: 0.6 },
          { transform: 'none' },
        ],
        { duration: 800, easing: 'ease-out' },
      ),
    ]);
  }, []);
  return (
    <div ref={ref} role="status">
      {children}
    </div>
  );
}
