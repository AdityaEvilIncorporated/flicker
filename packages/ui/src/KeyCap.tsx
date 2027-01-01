import { capOf, isLetter } from './key-names';

/** The key that presses this, shown only at a computer. Not read out: `aria-keyshortcuts` says it. */
export function KeyCap({ keys }: { keys: string }) {
  const [first = ''] = keys.split(' ');
  return (
    <kbd
      aria-hidden
      className="keycap"
      data-cap={capOf(keys)}
      data-letter={isLetter(first) ? '' : undefined}
    />
  );
}
