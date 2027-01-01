import { Minus, Plus } from 'lucide-react';
import { useRef } from 'react';
import { cx } from './cx';

const SQUARE = 'grid size-touch shrink-0 place-items-center rounded bg-surface-high';

/**
 * "Add" on a dish without choices. Once one is in the cart it is a minus, how many, and a plus. The
 * plus is the button that was "Add", so the keyboard and a screen reader stay where they were.
 */
export function QuickAdd({
  name,
  count,
  most,
  onCount,
}: {
  name: string;
  count: number;
  /** No more than this. */
  most: number;
  onCount: (count: number) => void;
}) {
  const plus = useRef<HTMLButtonElement>(null);
  return (
    <div className="flex shrink-0 items-center">
      {count > 0 && (
        <>
          <button
            type="button"
            className={SQUARE}
            aria-label={`Less ${name}`}
            onClick={() => {
              // The last one takes this button with it.
              if (count === 1) plus.current?.focus();
              onCount(count - 1);
            }}
          >
            <Minus aria-hidden className="size-4" />
          </button>
          <span className="min-w-8 text-center text-title" aria-live="polite">
            {count}
          </span>
        </>
      )}
      <button
        ref={plus}
        type="button"
        disabled={count >= most}
        aria-label={count > 0 ? `More ${name}` : `Add ${name}`}
        onClick={() => onCount(count + 1)}
        className={cx(
          SQUARE,
          'text-label-lg disabled:opacity-40',
          count === 0 && 'w-auto! px-4 text-primary',
        )}
      >
        {count > 0 ? <Plus aria-hidden className="size-4" /> : 'Add'}
      </button>
    </div>
  );
}
