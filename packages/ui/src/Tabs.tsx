import { useId, useState, type KeyboardEvent, type ReactNode } from 'react';
import { cx } from './cx';

export type Tab = { id: string; label: string; content: ReactNode };

/** Arrow keys, Home and End move between tabs, as screen reader users expect. */
export function Tabs({ label, tabs }: { label: string; tabs: Tab[] }) {
  const base = useId();
  const [chosen, setChosen] = useState(tabs[0]?.id);
  // The chosen tab can disappear, for example when a dock is switched off.
  const current = tabs.find((t) => t.id === chosen) ?? tabs[0];
  if (!current) return null;

  const move = (e: KeyboardEvent<HTMLDivElement>) => {
    const at = tabs.indexOf(current);
    const to = {
      ArrowRight: (at + 1) % tabs.length,
      ArrowLeft: (at - 1 + tabs.length) % tabs.length,
      Home: 0,
      End: tabs.length - 1,
    }[e.key];
    const next = to === undefined ? undefined : tabs[to];
    if (!next) return;
    e.preventDefault();
    setChosen(next.id);
    document.getElementById(`${base}-tab-${next.id}`)?.focus();
  };

  return (
    <div>
      <div
        role="tablist"
        aria-label={label}
        onKeyDown={move}
        className="flex overflow-x-auto border-b border-outline-variant"
      >
        {tabs.map((t) => {
          const on = t === current;
          return (
            <button
              key={t.id}
              type="button"
              role="tab"
              id={`${base}-tab-${t.id}`}
              aria-selected={on}
              aria-controls={`${base}-panel`}
              tabIndex={on ? 0 : -1}
              onClick={() => setChosen(t.id)}
              className={cx(
                'min-h-touch grow border-b-2 px-4 text-label-lg whitespace-nowrap -outline-offset-2',
                on ? 'border-primary text-primary' : 'border-transparent text-on-surface-variant',
              )}
            >
              {t.label}
            </button>
          );
        })}
      </div>
      <div
        role="tabpanel"
        id={`${base}-panel`}
        aria-labelledby={`${base}-tab-${current.id}`}
        tabIndex={0}
        className="py-3"
      >
        {current.content}
      </div>
    </div>
  );
}
