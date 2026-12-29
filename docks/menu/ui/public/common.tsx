import { cx } from '@flicker/ui';
import { Minus, Plus } from 'lucide-react';
import type { PublicItem } from '../../client/public-menu';

export const DIETS = {
  veg: { word: 'Veg', colour: 'text-green-700' },
  egg: { word: 'Egg', colour: 'text-amber-700' },
  non_veg: { word: 'Non-veg', colour: 'text-red-800' },
} as const;

/** The square mark used on Indian food. The shape inside differs too, not only the colour. */
export function DietMark({
  diet,
  silent = false,
}: {
  diet: PublicItem['diet'];
  /** The word is written beside it, so it is not read out twice. */
  silent?: boolean;
}) {
  const { word, colour } = DIETS[diet];
  return (
    <svg
      viewBox="0 0 16 16"
      {...(silent ? { 'aria-hidden': true } : { role: 'img', 'aria-label': word })}
      className={cx('size-4 shrink-0 rounded-xs bg-white', colour)}
    >
      <rect
        x="1"
        y="1"
        width="14"
        height="14"
        rx="2"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
      />
      {diet === 'veg' && <circle cx="8" cy="8" r="3.5" fill="currentColor" />}
      {diet === 'egg' && <ellipse cx="8" cy="8" rx="2.6" ry="3.8" fill="currentColor" />}
      {diet === 'non_veg' && <path d="M8 4 12 11.5H4Z" fill="currentColor" />}
    </svg>
  );
}

const ROUND =
  'grid size-touch shrink-0 place-items-center rounded-full border border-outline disabled:opacity-40';

export function Stepper({
  label,
  text,
  less,
  more,
}: {
  label: string;
  text: string;
  less: (() => void) | undefined;
  more: (() => void) | undefined;
}) {
  return (
    <div className="flex items-center gap-1">
      <button
        type="button"
        className={ROUND}
        disabled={!less}
        onClick={less}
        aria-label={`Less ${label}`}
      >
        <Minus aria-hidden className="size-4" />
      </button>
      <span className="min-w-12 text-center text-label-lg" aria-live="polite">
        {text}
      </span>
      <button
        type="button"
        className={ROUND}
        disabled={!more}
        onClick={more}
        aria-label={`More ${label}`}
      >
        <Plus aria-hidden className="size-4" />
      </button>
    </div>
  );
}
