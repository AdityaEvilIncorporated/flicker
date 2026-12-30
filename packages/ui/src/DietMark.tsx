import { cx } from './cx';

export type Diet = 'veg' | 'egg' | 'non_veg';

// The theme has no stock colours, and the mark keeps its own on every look.
export const DIETS = {
  veg: { word: 'Veg', colour: 'text-[#15803d]' },
  egg: { word: 'Egg', colour: 'text-[#b45309]' },
  non_veg: { word: 'Non-veg', colour: 'text-[#991b1b]' },
} as const;

/** The square mark used on Indian food. The shape inside differs too, not only the colour. */
export function DietMark({
  diet,
  silent = false,
}: {
  diet: Diet;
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
