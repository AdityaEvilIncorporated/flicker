import { atKeyboard } from '@flicker/ui';
import { Search } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { findTables } from './find-table';
import type { Table } from './model';

/** For a computer: the name of a table and Enter open it. A number may be typed right away. */
export function FindTable({
  tables,
  onPick,
  maySeat,
}: {
  tables: readonly Table[];
  onPick: (table: Table) => void;
  /** Else a free table cannot be opened. */
  maySeat: boolean;
}) {
  const field = useRef<HTMLInputElement>(null);
  const [text, setText] = useState('');
  const found = findTables(tables, text);
  const [first] = found;
  const opens = first && (maySeat || first.sittingId !== null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!/^\d$/.test(e.key) || e.ctrlKey || e.metaKey || e.altKey || e.defaultPrevented) return;
      if (document.documentElement.hasAttribute('data-no-letter-keys') || !atKeyboard()) return;
      const at = document.activeElement;
      if (at?.matches('input, textarea, select') || document.querySelector('dialog[open]')) return;
      // The digit itself lands in the field.
      field.current?.focus();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  return (
    <div className="at-keyboard grid-cols-[18rem_1fr] items-center gap-4">
      <div className="relative">
        <Search
          aria-hidden
          className="pointer-events-none absolute top-1/2 left-3 size-5 -translate-y-1/2 text-on-surface-variant"
        />
        <input
          ref={field}
          type="search"
          aria-label="Find a table"
          placeholder="Find a table"
          aria-keyshortcuts="/"
          autoComplete="off"
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== 'Enter' || e.repeat || !opens) return;
            e.preventDefault();
            setText('');
            // So that the next key is for the table.
            e.currentTarget.blur();
            onPick(first);
          }}
          className="h-touch w-full rounded border border-outline bg-surface-bright pr-3 pl-10 text-body-lg"
        />
      </div>
      <p aria-live="polite" className="text-on-surface-variant">
        {text.trim() !== '' &&
          (first && !opens
            ? `${first.name} is free`
            : first
              ? `Enter opens ${first.name}`
              : 'No table has that name.')}
      </p>
    </div>
  );
}
