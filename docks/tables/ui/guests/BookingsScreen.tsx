import { useServer, type ScreenProps } from '@flicker/dock-sdk/ui';
import { Button, Empty, Field } from '@flicker/ui';
import { Ban, CalendarCheck, Clock, Plus, Utensils } from 'lucide-react';
import { useState } from 'react';
import { Header, useFloor, useMe, useNow, useOnline, useSave } from '../floor/common';
import { FLOOR_HREF, FLOOR_PATH, guestsText, type Floor } from '../floor/model';
import { CallButton, OldNote, Stepper, useAdded, Waiting } from './common';
import {
  BOOKINGS_HREF,
  canCheckIn,
  clock,
  dayOf,
  dayText,
  guestName,
  WAITLIST_HREF,
  type Guest,
  type Guests,
} from './model';
import { TablePicker } from './TablePicker';

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** A day's reservations. The address names the day, so a reload keeps it. */
export default function BookingsScreen({ canChange, rest }: ScreenProps) {
  const now = useNow();
  const today = dayOf(now);
  const [page = '', sub = ''] = rest.split('/');
  const day = DAY.test(page) ? page : today;
  const { data, error, reload } = useServer<Guests>(`${FLOOR_PATH}/guests?day=${day}`, {
    live: true,
  });
  const { floor, error: floorError, reload: reloadFloor } = useFloor();
  const online = useOnline();

  if (!data || !floor) {
    return (
      <Waiting
        what="the reservations"
        error={error ?? floorError}
        reload={() => {
          reload();
          reloadFloor();
        }}
      />
    );
  }
  if ((page === 'new' || sub === 'new') && canChange) {
    return <NewBooking day={day} floor={floor} online={online} />;
  }
  return (
    <List
      data={data}
      floor={floor}
      today={today}
      now={now}
      mayChange={canChange && online}
      note={<OldNote error={error ?? floorError} />}
      reload={() => {
        reload({ background: true });
        reloadFloor({ background: true });
      }}
    />
  );
}

function status(booking: Guest) {
  if (booking.outcome === 'seated') return { text: 'Seated', Icon: Utensils };
  if (booking.outcome === 'no_show') return { text: 'No-show', Icon: Ban };
  if (booking.outcome !== null) return { text: 'Cancelled', Icon: Ban };
  if (booking.arrivedAt !== null) return { text: 'Waiting', Icon: Clock };
  return { text: 'Expected', Icon: CalendarCheck };
}

function List({
  data,
  floor,
  today,
  now,
  mayChange,
  note,
  reload,
}: {
  data: Guests;
  floor: Floor;
  today: string;
  now: number;
  mayChange: boolean;
  note: React.ReactNode;
  reload: () => void;
}) {
  const me = useMe();
  const { save, busy } = useSave(reload);
  const [open, setOpen] = useState<string>();
  const [picking, setPicking] = useState<Guest>();
  const isToday = data.day === today;
  const tableNamesOf = (ids: readonly string[]) =>
    ids
      .map((id) => floor.tables.find((t) => t.id === id)?.name)
      .filter(Boolean)
      .join(' + ');
  const close = (booking: Guest, as: 'no_show' | 'cancelled') =>
    void save({ path: `/guests/${booking.guestId}/close`, body: { as } });
  const arrive = (booking: Guest) => void save({ path: `/guests/${booking.guestId}/arrive` });

  return (
    <div className="flex flex-col gap-3">
      <Header back={FLOOR_HREF} title={`Reservations · ${isToday ? 'Today' : dayText(data.day)}`}>
        {mayChange && (
          <a
            href={`${BOOKINGS_HREF}/${data.day}/new`}
            className="flex min-h-touch items-center gap-2 rounded bg-primary px-3 text-label-lg text-on-primary"
          >
            <Plus aria-hidden className="size-5" />
            New
          </a>
        )}
      </Header>
      {note}
      <div className="flex items-end gap-2">
        <Field
          label="Day"
          type="date"
          className="grow"
          value={data.day}
          onChange={(e) => {
            if (DAY.test(e.target.value)) {
              window.location.hash = `${BOOKINGS_HREF}/${e.target.value}`;
            }
          }}
        />
        <a
          href={WAITLIST_HREF}
          className="flex min-h-touch items-center rounded border border-outline bg-surface-bright px-3 text-label-lg"
        >
          Waitlist ({data.waiting.length})
        </a>
      </div>
      {data.bookings.length === 0 && (
        <Empty title="No reservations">
          {isToday ? 'Nobody has reserved for today.' : 'Nobody has reserved for this day.'}
        </Empty>
      )}
      <ul aria-label="Reservations" className="flex flex-col gap-2">
        {data.bookings.map((booking) => {
          const { text, Icon } = status(booking);
          const expected = booking.outcome === null && booking.arrivedAt === null;
          const pending = booking.outcome === null;
          const late = booking.outcome === 'no_show';
          const shown = open === booking.guestId;
          const names = tableNamesOf(booking.tableIds);
          const due = canCheckIn(booking.bookedFor ?? '', now);
          const bookedDay = dayOf(Date.parse(booking.bookedFor ?? ''));
          return (
            <li
              key={booking.guestId}
              className="flex flex-col gap-2 rounded-md border border-outline-variant bg-surface-bright p-3"
            >
              <button
                type="button"
                aria-expanded={shown}
                onClick={() => setOpen(shown ? undefined : booking.guestId)}
                className="flex min-h-touch items-start justify-between gap-2 text-left"
              >
                <span className="min-w-0">
                  <span className="block text-title">
                    {bookedDay !== data.day && `${dayText(bookedDay)} `}
                    {clock(booking.bookedFor ?? '')} · {guestName(booking)} ({booking.guests})
                  </span>
                  <span className="block text-on-surface-variant">
                    {[names === '' ? '' : `Table ${names}`, booking.note ?? '']
                      .filter(Boolean)
                      .join(' · ') || guestsText(booking.guests)}
                  </span>
                </span>
                <span className="flex shrink-0 items-center gap-1 text-label">
                  <Icon aria-hidden className="size-4" />
                  {text}
                </span>
              </button>
              {mayChange && pending && (due || !expected) && (
                <div className="grid grid-cols-2 gap-2">
                  {expected && (
                    <Button look="secondary" busy={busy} onClick={() => close(booking, 'no_show')}>
                      No-show
                    </Button>
                  )}
                  {me.serve && (
                    <Button onClick={() => setPicking(booking)}>
                      {expected ? 'Check in & seat' : 'Seat'}
                    </Button>
                  )}
                </div>
              )}
              {shown && (
                <div className="grid grid-cols-2 gap-2">
                  {booking.hasPhone && me.phone && <CallButton customerId={booking.customerId} />}
                  {mayChange && expected && due && (
                    <Button look="secondary" busy={busy} onClick={() => arrive(booking)}>
                      Here, table not ready
                    </Button>
                  )}
                  {mayChange && late && due && (
                    <Button look="secondary" busy={busy} onClick={() => arrive(booking)}>
                      They came
                    </Button>
                  )}
                  {mayChange && pending && (
                    <Button look="quiet" busy={busy} onClick={() => close(booking, 'cancelled')}>
                      Cancel reservation
                    </Button>
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ul>
      {picking && (
        <TablePicker
          floor={floor}
          freeOnly
          chosen={picking.tableIds}
          bookings={data.upcoming.filter((b) => b.guestId !== picking.guestId)}
          title={`Seat ${guestName(picking)}, ${guestsText(picking.guests)}`}
          action="Seat at"
          busy={busy}
          onPick={async (tableIds) => {
            await save({
              path: `/guests/${picking.guestId}/seat`,
              body: { tableIds },
              withId: true,
            });
            setPicking(undefined);
          }}
          onClose={() => setPicking(undefined)}
        />
      )}
    </div>
  );
}

function NewBooking({ day, floor, online }: { day: string; floor: Floor; online: boolean }) {
  const { save, busy } = useSave(() => undefined);
  const added = useAdded();
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [date, setDate] = useState(day);
  const [time, setTime] = useState('');
  const [guests, setGuests] = useState(2);
  const [tableIds, setTableIds] = useState<string[]>([]);
  const [note, setNote] = useState('');
  const [picking, setPicking] = useState(false);
  // Who else has a table on the chosen day. Shown, never a bar.
  const { data: onDay } = useServer<Guests>(
    `${FLOOR_PATH}/guests?day=${DAY.test(date) ? date : day}`,
    { live: true },
  );
  const names = tableIds.map((id) => floor.tables.find((t) => t.id === id)?.name).join(' + ');
  const ready = name.trim() !== '' && DAY.test(date) && /^\d{2}:\d{2}$/.test(time);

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
            bookedFor: `${date}T${time}:00+05:30`,
            tableIds,
          },
          withId: true,
          saved: (answer) => void added(answer, name),
        });
        if (saved !== undefined) window.location.hash = `${BOOKINGS_HREF}/${date}`;
      }}
    >
      <Header back={`${BOOKINGS_HREF}/${day}`} title="New reservation" />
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
      <div className="grid grid-cols-2 gap-2">
        <Field
          label="Date"
          type="date"
          required
          value={date}
          onChange={(e) => setDate(e.target.value)}
        />
        <Field
          label="Time"
          type="time"
          required
          value={time}
          onChange={(e) => setTime(e.target.value)}
        />
      </div>
      <Stepper label="Guests" value={guests} onChange={setGuests} />
      <div className="flex items-center justify-between gap-2 border-t border-outline-variant pt-3">
        <span>
          <span className="block text-label">Table (optional)</span>
          <span className="block">{names === '' ? 'Not chosen' : names}</span>
        </span>
        <Button look="quiet" onClick={() => setPicking(true)}>
          Change
        </Button>
      </div>
      <Field
        label="Note (optional)"
        maxLength={200}
        value={note}
        onChange={(e) => setNote(e.target.value)}
      />
      <Button type="submit" block busy={busy} disabled={!online || !ready}>
        Save reservation
      </Button>
      {picking && (
        <TablePicker
          floor={floor}
          freeOnly={false}
          chosen={tableIds}
          bookings={onDay?.bookings ?? []}
          title="Table for them"
          action="Keep"
          onPick={(ids) => {
            setTableIds(ids);
            setPicking(false);
          }}
          onClose={() => setPicking(false)}
        />
      )}
    </form>
  );
}
