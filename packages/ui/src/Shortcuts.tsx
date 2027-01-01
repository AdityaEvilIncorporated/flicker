import { Keyboard } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Toggle } from './Choice';
import { capOf, isLetter } from './key-names';
import { isTyping, pressKey, shortcutsOn } from './keys';
import { Dialog } from './Modal';

const KEPT = 'flicker.letter-keys';

function readLetters(): boolean {
  try {
    return window.localStorage.getItem(KEPT) !== 'off';
  } catch {
    return true;
  }
}

type Row = readonly [keys: string, does: string];
interface Keys {
  page: Row[];
  menu: Row[];
  /** What a field can do, in its own words. */
  typing: Row[];
}

function nameOf(el: HTMLElement): string {
  const label = el.getAttribute('aria-label');
  if (label) return label;
  const copy = el.cloneNode(true) as HTMLElement;
  copy.querySelectorAll('[aria-hidden]').forEach((x) => x.remove());
  return copy.textContent.trim();
}

/** Read from the page itself, so the list never promises a key that does nothing. */
function keysNow(): Keys {
  const keys: Keys = { page: [], menu: [], typing: [] };
  const seen = new Set<string>();
  for (const el of shortcutsOn(document)) {
    const shortcut = el.getAttribute('aria-keyshortcuts') ?? '';
    if (seen.has(shortcut)) continue;
    seen.add(shortcut);
    if (el.matches(':disabled')) continue;
    (el.closest('nav') ? keys.menu : keys.page).push([shortcut, nameOf(el)]);
  }
  for (const el of document.querySelectorAll<HTMLElement>('[data-more-keys]')) {
    if (el.getClientRects().length === 0) continue;
    keys.typing.push(...(JSON.parse(el.dataset['moreKeys'] ?? '[]') as Row[]));
  }
  return keys;
}

/** Listens for the keys, and lists them: with the button at a computer, or with "?". */
export function Shortcuts() {
  const [letters, setLetters] = useState(readLetters);
  const [shown, setShown] = useState<Keys>();

  useEffect(() => {
    document.documentElement.toggleAttribute('data-no-letter-keys', !letters);
    const onKey = (e: KeyboardEvent) => {
      const asks = e.key === '?' && letters && !e.defaultPrevented && !e.ctrlKey && !e.metaKey;
      if (asks && !isTyping(document.activeElement) && !document.querySelector('dialog[open]')) {
        e.preventDefault();
        return setShown(keysNow());
      }
      pressKey(e, letters);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [letters]);

  const change = (on: boolean) => {
    setLetters(on);
    try {
      window.localStorage.setItem(KEPT, on ? 'on' : 'off');
    } catch {
      // Then it holds until the app is closed.
    }
  };
  const caps = (rows: readonly Row[] = []) =>
    rows
      .filter(([keys]) => letters || !isLetter(keys.split(' ')[0] ?? ''))
      .map(([keys, does]): Row => [capOf(keys), does]);
  return (
    <>
      <button
        type="button"
        aria-label="Keyboard shortcuts"
        title="Keyboard shortcuts (?)"
        onClick={() => setShown(keysNow())}
        className="at-keyboard size-touch place-items-center rounded text-on-surface-variant"
      >
        <Keyboard aria-hidden className="size-5" />
      </button>
      <Dialog
        open={shown !== undefined}
        onClose={() => setShown(undefined)}
        title="Keyboard shortcuts"
      >
        <KeyList title="On this page" rows={caps(shown?.page)} />
        <KeyList title="While finding an item" rows={shown?.typing} />
        <KeyList title="Go to" rows={caps(shown?.menu)} />
        <Toggle
          label="Letter and number keys"
          hint="Switch off if they get in your way. Ctrl and Enter, and Esc, go on working."
          checked={letters}
          onChange={change}
        />
      </Dialog>
    </>
  );
}

function KeyList({ title, rows = [] }: { title: string; rows?: readonly Row[] | undefined }) {
  if (rows.length === 0) return null;
  return (
    <section aria-label={title}>
      <h3 className="text-label text-on-surface-variant">{title}</h3>
      <dl className="divide-y divide-outline-variant">
        {rows.map(([cap, does]) => (
          <div key={`${cap} ${does}`} className="flex min-h-9 items-center justify-between gap-4">
            <dt className="order-2 shrink-0 font-semibold">{cap}</dt>
            <dd>{does}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
