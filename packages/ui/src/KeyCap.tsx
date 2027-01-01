import { capOf, isLetter } from './keys';

/** The key that presses this, shown only at a computer. Not read out: `aria-keyshortcuts` says it. */
export function KeyCap({ keys }: { keys: string }) {
  const [first = ''] = keys.split(' ');
  return (
    <kbd aria-hidden className="keycap" data-letter={isLetter(first) ? '' : undefined}>
      {capOf(keys)}
    </kbd>
  );
}
