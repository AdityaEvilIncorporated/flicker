import { Button, cx, Sheet } from '@flicker/ui';
import { useState } from 'react';
import type { Floor } from '../floor/model';
import { clock, guestName, type Guest } from './model';

/** Picks one table or several. With `freeOnly`, for seating now; otherwise for a reservation. */
export function TablePicker({
  floor,
  chosen,
  freeOnly,
  bookings,
  title,
  action,
  busy,
  onPick,
  onClose,
}: {
  floor: Floor;
  chosen: readonly string[];
  freeOnly: boolean;
  /** To say which tables somebody has reserved. */
  bookings: readonly Guest[];
  title: string;
  action: string;
  busy?: boolean;
  onPick: (tableIds: string[]) => void;
  onClose: () => void;
}) {
  const offered = floor.tables.filter((t) => !freeOnly || t.sittingId === null);
  const [picked, setPicked] = useState<string[]>(() =>
    chosen.filter((id) => offered.some((t) => t.id === id)),
  );
  const names = picked.map((id) => floor.tables.find((t) => t.id === id)?.name).join(' + ');
  const booked = (tableId: string) =>
    bookings.filter((b) => b.outcome === null && b.tableIds.includes(tableId));

  return (
    <Sheet
      open
      onClose={onClose}
      title={title}
      actions={
        <Button
          block
          busy={busy ?? false}
          disabled={freeOnly && picked.length === 0}
          onClick={() => onPick(picked)}
        >
          {picked.length === 0 ? (freeOnly ? action : 'No table') : `${action} ${names}`}
        </Button>
      }
    >
      {offered.length === 0 && (
        <p className="text-on-surface-variant">
          {freeOnly ? 'No table is free now.' : 'There are no tables yet.'}
        </p>
      )}
      <ul className="grid grid-cols-3 gap-2">
        {offered.map((table) => {
          const on = picked.includes(table.id);
          const reserved = booked(table.id);
          return (
            <li key={table.id}>
              <button
                type="button"
                aria-pressed={on}
                onClick={() =>
                  setPicked(on ? picked.filter((id) => id !== table.id) : [...picked, table.id])
                }
                className={cx(
                  'flex min-h-touch w-full flex-col items-center rounded-md border p-2',
                  on
                    ? 'border-primary bg-primary-container text-on-primary-container'
                    : 'border-outline-variant bg-surface-bright',
                )}
              >
                <span className="text-label-lg">{table.name}</span>
                <span className="text-caption">
                  {table.seats} {table.seats === 1 ? 'seat' : 'seats'}
                </span>
                {reserved.map((booking) => (
                  <span key={booking.guestId} className="text-caption">
                    {clock(booking.bookedFor ?? '')} {guestName(booking)}
                  </span>
                ))}
              </button>
            </li>
          );
        })}
      </ul>
    </Sheet>
  );
}
