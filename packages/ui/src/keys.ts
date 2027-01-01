/**
 * Keys that press what is on the screen. A control names its key in `aria-keyshortcuts`, and the key
 * does what a click on it does. So a key can do nothing that a click cannot, and it stops where a
 * click stops: a switched-off button, a question that is open, a manager's PIN.
 */

type KeyPress = Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>;

const NAMED = new Set(['Enter', 'Escape', 'Backspace']);

/** The key as `aria-keyshortcuts` writes it. Undefined: one that belongs to the browser. */
export function keyName(e: KeyPress): string | undefined {
  if (e.altKey) return undefined;
  if (e.ctrlKey || e.metaKey) return e.key === 'Enter' && !e.shiftKey ? 'Control+Enter' : undefined;
  if (NAMED.has(e.key)) return e.shiftKey ? undefined : e.key;
  // The same key on most keyboards, with and without Shift.
  if (e.key === '+' || e.key === '=') return 'Plus';
  if (e.key.length !== 1 || e.key === ' ') return undefined;
  const key = e.key.toLowerCase();
  return e.shiftKey && /[a-z]/.test(key) ? undefined : key;
}

/** Whether a control that names these keys answers to this one. */
export const answersTo = (shortcuts: string | null, key: string): boolean =>
  (shortcuts ?? '').split(' ').some((s) => s.toLowerCase() === key.toLowerCase());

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

const NOT_TYPED = new Set(['checkbox', 'radio', 'button', 'submit', 'range', 'file', 'color']);
export const isTyping = (at: Element | null): boolean =>
  at instanceof HTMLInputElement
    ? !NOT_TYPED.has(at.type)
    : at instanceof HTMLTextAreaElement ||
      at instanceof HTMLSelectElement ||
      (at instanceof HTMLElement && at.isContentEditable);

const isShown = (el: Element) => el.getClientRects().length > 0;

/** What may be pressed now: the question that is open, or else the page. */
function inReach(): ParentNode {
  const open = [...document.querySelectorAll('dialog[open]')];
  return open.find((d) => d.contains(document.activeElement)) ?? open.at(-1) ?? document;
}

/** The page's own controls first, so that they may use a key of the menu. */
export function shortcutsOn(scope: ParentNode): HTMLElement[] {
  const all = [...scope.querySelectorAll<HTMLElement>('[aria-keyshortcuts]')].filter(isShown);
  const inPage = (el: Element) => (el.closest('main, dialog') ? 0 : 1);
  return all.sort((a, b) => inPage(a) - inPage(b));
}

/** Enter already means something to these. */
const hasOwnEnter = (at: Element | null) =>
  at !== null &&
  (at.matches('button, a[href], summary, select, textarea') ||
    (at instanceof HTMLInputElement && at.form !== null));

/** Follows one key. Answers whether it did something. */
export function pressKey(e: KeyboardEvent, letters: boolean): boolean {
  // A key that is held down must not press twice.
  if (e.defaultPrevented || e.isComposing || e.repeat) return false;
  const key = keyName(e);
  if (key === undefined) return false;
  const at = document.activeElement;
  const scope = inReach();
  if (isLetter(key) && (!letters || isTyping(at))) return false;
  if (key === 'Enter' && hasOwnEnter(at)) return false;
  if (key === 'Escape') {
    // The browser closes the question itself.
    if (scope !== document) return false;
    if (isTyping(at) && !(at instanceof HTMLInputElement && at.value === '')) {
      // First out of the field. A search field empties itself.
      if (!(at instanceof HTMLInputElement && at.type === 'search')) (at as HTMLElement).blur();
      return false;
    }
  }
  const control = shortcutsOn(scope).find((el) =>
    answersTo(el.getAttribute('aria-keyshortcuts'), key),
  );
  if (!control || control.matches(':disabled')) return false;
  e.preventDefault();
  if (control instanceof HTMLInputElement && isTyping(control)) {
    control.focus();
    control.select();
  } else {
    control.click();
  }
  return true;
}

/** A mouse and a wide screen, so most likely a keyboard too. Nothing here opens a phone's keys. */
export const atKeyboard = () =>
  window.matchMedia('(width >= 64rem) and (hover: hover) and (pointer: fine)').matches;
