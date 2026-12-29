import { Minus, Plus } from 'lucide-react';

const ROUND =
  'grid size-touch shrink-0 place-items-center rounded-full border border-outline disabled:opacity-40';

export function Stepper({
  label,
  text,
  less,
  more,
}: {
  label: string;
  text: string;
  less: (() => void) | undefined;
  more: (() => void) | undefined;
}) {
  return (
    <div className="flex items-center gap-1">
      <button
        type="button"
        className={ROUND}
        disabled={!less}
        onClick={less}
        aria-label={`Less ${label}`}
      >
        <Minus aria-hidden className="size-4" />
      </button>
      <span className="min-w-12 text-center text-label-lg" aria-live="polite">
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
