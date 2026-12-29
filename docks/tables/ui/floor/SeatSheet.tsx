import { Button, cx, Field, Sheet } from '@flicker/ui';
import { useState } from 'react';
import { callText, type Table } from './model';

const UP_TO = 8;

/** How many sit down at a free table. */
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
  const [guests, setGuests] = useState<number>();
  const [more, setMore] = useState<string>();
  const typed = more === undefined ? guests : Number(more);
  const chosen =
    typed !== undefined && Number.isInteger(typed) && typed >= 1 && typed <= 999 ? typed : null;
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
        <Button block busy={busy} onClick={() => onSeat(chosen)}>
          {chosen === null ? 'Seat without a count' : `Seat ${chosen}`}
        </Button>
      }
    >
      {waiting.length > 0 && (
        <p className="rounded-md bg-new-order p-3 text-on-new-order">
          From a phone at this table: {waiting.join(', ')}.
        </p>
      )}
      <p className="text-on-surface-variant">How many guests?</p>
      <div className="grid grid-cols-3 gap-2">
        {Array.from({ length: UP_TO }, (_, i) => i + 1).map((n) => (
          <button
            key={n}
            type="button"
            aria-pressed={more === undefined && guests === n}
            onClick={() => {
              setMore(undefined);
              setGuests(n);
            }}
            className={cx(
              'min-h-touch rounded-md border text-label-lg',
              more === undefined && guests === n
                ? 'border-primary bg-primary-container text-on-primary-container'
                : 'border-outline-variant bg-surface-bright',
            )}
          >
            {n}
          </button>
        ))}
        <button
          type="button"
          aria-pressed={more !== undefined}
          onClick={() => setMore('')}
          className="min-h-touch rounded-md border border-outline-variant bg-surface-bright text-label-lg"
        >
          More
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
