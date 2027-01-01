import { Button, Field, KeyCap, Sheet } from '@flicker/ui';
import { useState } from 'react';
import { callText, type Table } from './model';

const UP_TO = 8;

/** How many sit down at a free table. One tap seats them: the count can be changed on their table. */
export function SeatSheet({
  table,
  busy,
  onSeat,
  onClose,
}: {
  table: Table;
  busy: boolean;
  onSeat: (guests: number | null) => void;
  onClose: () => void;
}) {
  const [more, setMore] = useState<string>();
  const typed = Number(more);
  const chosen =
    more !== undefined && Number.isInteger(typed) && typed >= 1 && typed <= 999 ? typed : null;
  const waiting = [
    ...(table.calls ?? []).map((c) => callText(c.reason)),
    ...((table.waitingOrders ?? 0) > 0 ? ['An order is waiting'] : []),
  ];

  return (
    <Sheet
      open
      onClose={onClose}
      title={`Table ${table.name}, ${table.seats} seats`}
      actions={
        <Button
          block
          shortcut="Enter"
          look={chosen === null ? 'secondary' : 'primary'}
          busy={busy}
          onClick={() => onSeat(chosen)}
        >
          {chosen === null ? 'Seat without a count' : `Seat ${chosen}`}
        </Button>
      }
    >
      {waiting.length > 0 && (
        <p className="rounded-md bg-new-order p-3 text-on-new-order">
          From a phone at this table: {waiting.join(', ')}.
        </p>
      )}
      <p id="how-many" className="text-on-surface-variant">
        How many guests?
      </p>
      {/* The keys start here, not on the button that closes it. */}
      <div
        tabIndex={-1}
        data-autofocus
        role="group"
        aria-labelledby="how-many"
        className="grid grid-cols-3 gap-2 outline-none"
      >
        {Array.from({ length: UP_TO }, (_, i) => i + 1).map((n) => (
          <button
            key={n}
            type="button"
            aria-keyshortcuts={String(n)}
            disabled={busy}
            onClick={() => onSeat(n)}
            className="min-h-14 rounded bg-surface-bright text-heading disabled:opacity-50"
          >
            {n}
          </button>
        ))}
        <button
          type="button"
          aria-pressed={more !== undefined}
          aria-keyshortcuts="m"
          onClick={() => setMore('')}
          className="flex min-h-14 items-center justify-center gap-2 rounded bg-surface-bright text-label-lg"
        >
          More
          <KeyCap keys="m" />
        </button>
      </div>
      {more !== undefined && (
        <Field
          label="Guests"
          inputMode="numeric"
          autoFocus
          value={more}
          onChange={(e) => setMore(e.target.value.replace(/\D/g, '').slice(0, 3))}
        />
      )}
    </Sheet>
  );
}
