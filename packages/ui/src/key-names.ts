/** Apart from `keys.ts`, because buttons need this at the start and the rest can come later. */

/** Keys that also write something. They can be switched off, and rest while someone types. */
export const isLetter = (key: string) => key.length === 1 || key === 'Plus' || key === 'Backspace';

const CAPS: Record<string, string> = {
  'Control+Enter': 'Ctrl ↵',
  Enter: '↵',
  Escape: 'Esc',
  Plus: '+',
  '-': '−',
  Backspace: '⌫',
};
/** As it is printed on the key. Of several, the first. */
export function capOf(shortcuts: string): string {
  const [first = ''] = shortcuts.split(' ');
  return CAPS[first] ?? first.toUpperCase();
}
