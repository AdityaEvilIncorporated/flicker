import { useServer, type ScreenProps } from '@flicker/dock-sdk/ui';
import { Button, Empty, Field } from '@flicker/ui';
import { CalendarDays, CircleCheck, Clock, UserPlus } from 'lucide-react';
import { useState } from 'react';
import { Header, useFloor, useMe, useNow, useOnline, useSave } from '../floor/common';
import { FLOOR_HREF, FLOOR_PATH, guestsText, since, type Floor } from '../floor/model';
import { CallButton, OldNote, Stepper, useAdded, Waiting } from './common';
import {
  BOOKINGS_HREF,
  clock,
  guestName,
  heldTables,
  suggestTables,
  WAITLIST_HREF,
  type Guest,
  type Guests,
} from './model';
import { TablePicker } from './TablePicker';

/** Who is waiting for a table, in the order they came. */
export default function WaitlistScreen({ canChange, canFinish, rest }: ScreenProps) {
  const { data, error, reload } = useServer<Guests>(`${FLOOR_PATH}/guests`, { live: true });
  const { floor, error: floorError, reload: reloadFloor } = useFloor();
  const online = useOnline();

  if (!data || !floor) {
    return (
      <Waiting
        what="the waitlist"
        error={error ?? floorError}
        reload={() => {
          reload();
          reloadFloor();
        }}
      />
    );
  }
  const mayChange = canChange && online;
  if (rest === 'new' && canChange) return <AddWalkIn ahead={data.waiting.length} online={online} />;
  return (
    <List
      data={data}
      floor={floor}
      mayChange={mayChange}
      mayClose={canFinish && online}
      note={<OldNote error={error ?? floorError} />}
      reload={() => {
        reload({ background: true });
        reloadFloor({ background: true });
      }}
    />
  );
}

function List({
  data,
  floor,
  mayChange,
  mayClose,
  note,
  reload,
}: {
  data: Guests;
  floor: Floor;
  mayChange: boolean;
  mayClose: boolean;
  note: React.ReactNode;
  reload: () => void;
}) {
  const me = useMe();
  const now = useNow();
  const { save, busy } = useSave(reload);
  const [open, setOpen] = useState<string>();
  const [picking, setPicking] = useState<{ guest: Guest; tables: string[] }>();
  const suggested = suggestTables(data.waiting, floor.tables, heldTables(data.upcoming, now));

  const seat = (guest: Guest, tableIds: string[]) =>
    save({ path: `/guests/${guest.guestId}/seat`, body: { tableIds }, withId: true }).then(
      (saved) => {
        setPicking(undefined);
        return saved;
      },
    );

  return (
    <div className="flex flex-col gap-3">
      <Header back={FLOOR_HREF} title={`Waitlist (${data.waiting.length})`}>
        {me.book && (
          <a
            href={BOOKINGS_HREF}
            className="flex min-h-touch items-center gap-2 rounded border border-outline bg-surface-bright px-3 text-label-lg"
          >
            <CalendarDays aria-hidden className="size-5" />
            Bookings
          </a>
        )}
      </Header>
      {note}
      {mayChange && (
        <a
          href={`${WAITLIST_HREF}/new`}
          className="flex min-h-touch items-center justify-center gap-2 rounded bg-primary text-label-lg text-on-primary"
        >
          <UserPlus aria-hidden className="size-5" />
          Add walk-in party
        </a>
      )}
      {data.waiting.length === 0 && (
        <Empty title="Nobody is waiting">Add a party when there is no table for them.</Empty>
      )}
      <ol aria-label="Waiting parties" className="flex flex-col gap-2">
        {data.waiting.map((guest, i) => {
          const table = suggested.get(guest.guestId);
          const shown = open === guest.guestId || table !== undefined;
          return (
            <li
              key={guest.guestId}
              className="flex flex-col gap-2 rounded-md border border-outline-variant bg-surface-bright p-3"
            >
              <button
                type="button"
                aria-expanded={shown}
                onClick={() => setOpen(open === guest.guestId ? undefined : guest.guestId)}
                className="flex min-h-touch items-start justify-between gap-2 text-left"
              >
                <span className="min-w-0">
                  <span className="block text-title">
                    {guestName(guest)} · {guestsText(guest.guests)}
                  </span>
                  <span className="block text-on-surface-variant">
                    Waiting {since(guest.arrivedAt ?? '', now)}
                    {guest.bookedFor !== null && ` · Booked ${clock(guest.bookedFor)}`}
                    {guest.note !== null && ` · ${guest.note}`}
                  </span>
                </span>
                <span className="flex shrink-0 items-center gap-1 text-label">
                  {table ? (
                    <>
                      <CircleCheck aria-hidden className="size-4" />
                      Table ready
                    </>
                  ) : (
                    <>
                      <Clock aria-hidden className="size-4" />#{i + 1}
                    </>
                  )}
                </span>
              </button>
              {shown && (
                <div className="grid grid-cols-2 gap-2">
                  {guest.hasPhone && me.phone && <CallButton customerId={guest.customerId} />}
                  {mayChange && me.serve && table && (
                    <Button busy={busy} onClick={() => void seat(guest, table.ids)}>
                      Seat at {table.name}
                    </Button>
                  )}
                  {mayChange && me.serve && (
                    <Button
                      look="secondary"
                      onClick={() => setPicking({ guest, tables: table?.ids ?? [] })}
                    >
                      {table ? 'Other table' : 'Seat'}
                    </Button>
                  )}
                  {mayClose && (
                    <Button
                      look="quiet"
                      busy={busy}
                      onClick={() =>
                        void save({
                          path: `/guests/${guest.guestId}/close`,
                          body: { as: 'left' },
                        })
                      }
                    >
                      They left
                    </Button>
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ol>
      {picking && (
        <TablePicker
          floor={floor}
          freeOnly
          chosen={picking.tables}
          bookings={data.upcoming}
          title={`Seat ${guestName(picking.guest)}, ${guestsText(picking.guest.guests)}`}
          action="Seat at"
          busy={busy}
          onPick={(tableIds) => void seat(picking.guest, tableIds)}
          onClose={() => setPicking(undefined)}
        />
      )}
    </div>
  );
}

function AddWalkIn({ ahead, online }: { ahead: number; online: boolean }) {
  const { save, busy } = useSave(() => undefined);
  const added = useAdded();
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [guests, setGuests] = useState(2);
  const [note, setNote] = useState('');

  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={async (e) => {
        e.preventDefault();
        const saved = await save({
          path: '/guests',
          body: {
            name,
            phone: phone.trim() === '' ? null : phone,
            guests,
            note: note.trim() === '' ? null : note,
          },
          withId: true,
          saved: (answer) => void added(answer, name),
        });
        if (saved === undefined) return;
        window.location.hash = WAITLIST_HREF;
      }}
    >
      <Header back={WAITLIST_HREF} title="Add to waitlist" />
      <OldNote error={undefined} />
      <Field
        label="Name"
        required
        maxLength={120}
        value={name}
        onChange={(e) => setName(e.target.value)}
      />
      <Field
        label="Phone (optional)"
        type="tel"
        maxLength={40}
        value={phone}
        onChange={(e) => setPhone(e.target.value)}
      />
      <Stepper label="Guests" value={guests} onChange={setGuests} />
      <Field
        label="Note (optional)"
        maxLength={200}
        value={note}
        onChange={(e) => setNote(e.target.value)}
      />
      <p className="text-on-surface-variant">
        {ahead === 0 ? 'Nobody is ahead' : `${ahead} ${ahead === 1 ? 'party' : 'parties'} ahead`}
      </p>
      <Button type="submit" block busy={busy} disabled={!online || name.trim() === ''}>
        Add
      </Button>
    </form>
  );
}
