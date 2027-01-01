import { Minus, Plus, Trash2 } from 'lucide-react';

const ROUND =
  'grid size-touch shrink-0 place-items-center rounded bg-surface-high disabled:opacity-40';

export function Stepper({
  label,
  text,
  less,
  more,
  remove,
}: {
  label: string;
  text: string;
  less: (() => void) | undefined;
  more: (() => void) | undefined;
  /** Takes the last one out: then a bin stands where the minus was. */
  remove?: (() => void) | undefined;
}) {
  const last = !less && remove !== undefined;
  return (
    <div className="flex items-center gap-1">
      <button
        type="button"
        className={ROUND}
        disabled={!less && !last}
        onClick={less ?? remove}
        aria-label={last ? `Remove ${label}` : `Less ${label}`}
      >
        {last ? (
          <Trash2 aria-hidden className="size-4" />
        ) : (
          <Minus aria-hidden className="size-4" />
        )}
      </button>
      <span className="min-w-10 text-center text-title" aria-live="polite">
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
