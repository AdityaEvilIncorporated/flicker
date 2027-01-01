import { Check } from 'lucide-react';
import { cx } from '@flicker/ui';
import { useEffect, useRef } from 'react';
import type { Rules } from './model';

export type Theme = Rules['theme'];

export const THEME_NAMES: Record<Theme, string> = {
  plain: 'Plain',
  leaf: 'Leaf',
  spice: 'Spice',
  night: 'Night',
};
const CARD: Record<Theme, string> = {
  plain: 'border border-outline-variant bg-surface-bright text-on-surface',
  leaf: 'bg-primary text-on-primary',
  spice: 'bg-secondary-container text-on-secondary-container',
  night: 'bg-inverse-surface text-inverse-on-surface',
};
export const themeClass = (theme: Theme) => cx('rounded-lg p-4', CARD[theme]);

/** Above this many, dots would be too small to count. */
const MOST_DOTS = 20;

/** Moves only for who allows it, and ends at a tap or a key. */
function useOnce(play: boolean, frames: Keyframe[], options: KeyframeAnimationOptions) {
  const ref = useRef<HTMLElement>(null);
  const now = useRef({ frames, options });
  useEffect(() => {
    const calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (!play || calm || ref.current === null) return undefined;
    const moving = ref.current.animate(now.current.frames, now.current.options);
    const skip = () => moving.finish();
    window.addEventListener('pointerdown', skip);
    window.addEventListener('keydown', skip);
    return () => {
      moving.cancel();
      window.removeEventListener('pointerdown', skip);
      window.removeEventListener('keydown', skip);
    };
  }, [play]);
  return ref;
}

/** The stamps of a card as dots. `landed` shows the last one come down, in about a second. */
export function Dots({
  stamps,
  needed,
  landed = false,
}: {
  stamps: number;
  needed: number;
  landed?: boolean;
}) {
  const ref = useOnce(
    landed,
    [
      { transform: 'scale(2.4) rotate(-14deg)', opacity: 0 },
      { transform: 'scale(0.9) rotate(4deg)', opacity: 1, offset: 0.55 },
      { transform: 'none' },
    ],
    { duration: 900, easing: 'ease-out' },
  );
  const have = Math.min(stamps, needed);
  if (needed > MOST_DOTS) return null;
  return (
    <div aria-hidden className="grid grid-cols-5 gap-2">
      {Array.from({ length: needed }, (_, i) => (
        <span
          key={i}
          ref={i === have - 1 ? ref : undefined}
          className={cx(
            'grid aspect-square max-h-12 w-full place-items-center rounded-full border-2 border-current text-label',
            i >= have && 'border-dashed',
          )}
        >
          {i < have ? <Check strokeWidth={3} className="size-5" /> : i + 1}
        </span>
      ))}
    </div>
  );
}

/** Words that grow into place once. */
export function Arrive({ children }: { children: React.ReactNode }) {
  const ref = useOnce(
    true,
    [
      { transform: 'scale(0.8)', opacity: 0 },
      { transform: 'scale(1.06)', opacity: 1, offset: 0.6 },
      { transform: 'none' },
    ],
    { duration: 800, easing: 'ease-out' },
  );
  return (
    <div ref={ref as React.RefObject<HTMLDivElement | null>} role="status">
      {children}
    </div>
  );
}
