import { Button, cx, Empty } from '@flicker/ui';
import { Bell, BellOff } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useAwake, useSound } from './alert';
import { BIG, BOARD, CARDS, ConnectionNote, Header, LINK, SlipWarning, Waiting } from './common';
import { useNow, useOnline, useRights, useSave, useTickets } from './data';
import ItemSheet from './ItemSheet';
import TicketCard from './TicketCard';
import { isLate, KITCHEN_PATH, type Ticket } from './model';

/** Which station this device shows. A tablet at one station stays on it. */
const STATION = 'kitchen.station';

/** What should make a sound the first time it is seen. */
const callsFor = (tickets: readonly Ticket[]) =>
  tickets.flatMap((t) =>
    t.mark === 'cancelled'
      ? [t.ticketId]
      : t.items.filter((i) => i.state === 'new' && !i.held).map((i) => i.itemId),
  );

export default function Board({ canChange }: { canChange: boolean }) {
  const [station, setStation] = useState(() => localStorage.getItem(STATION) ?? '');
  const [lateOnly, setLateOnly] = useState(false);
  const [picked, setPicked] = useState<{ ticketId: string; itemId: string }>();
  const { data, error, reload } = useTickets(
    `${KITCHEN_PATH}/board${station ? `?station=${station}` : ''}`,
  );
  const now = useNow(data?.skew);
  const rights = useRights();
  const online = useOnline();
  const { save, busy, forget } = useSave(reload);
  const sound = useSound();
  useAwake();

  const choose = (id: string) => {
    setStation(id);
    setLateOnly(false);
    localStorage.setItem(STATION, id);
  };

  // A station that was removed meanwhile.
  const gone = station !== '' && error?.status === 404;
  useEffect(() => {
    if (gone) {
      setStation('');
      localStorage.removeItem(STATION);
    }
  }, [gone]);

  const heard = useRef<{ station: string; ids: Set<string> }>(undefined);
  const { play } = sound;
  useEffect(() => {
    if (!data) return;
    const ids = callsFor(data.tickets);
    const last = heard.current;
    if (last?.station === station && ids.some((id) => !last.ids.has(id))) play();
    heard.current = {
      station,
      ids: new Set([...(last?.station === station ? last.ids : []), ...ids]),
    };
  }, [data, station, play]);

  if (!data) return <Waiting error={error} reload={() => reload(false)} />;

  const stations = data.stations ?? [];
  const late = data.tickets.filter((t) => t.items.some((i) => isLate(i, now)));
  const shown = lateOnly ? late : data.tickets;
  const locked = !canChange || !online || error !== undefined || !rights.known;
  const sheetTicket = data.tickets.find((t) => t.ticketId === picked?.ticketId);
  const sheetItem = sheetTicket?.items.find((i) => i.itemId === picked?.itemId);
  const toTell = stations.some((s) => s.spoken);
  const tabs = stations.length > 1 || stations.some((s) => !s.screen);
  const elsewhere =
    station === '' && !lateOnly ? stations.filter((s) => !s.screen && s.openTickets) : [];

  const chip = (label: string, on: boolean, onClick: () => void) => (
    <button
      key={label}
      type="button"
      aria-pressed={on}
      onClick={onClick}
      className={cx(
        'min-h-touch shrink-0 rounded-md border px-4 text-title',
        on
          ? 'border-primary bg-primary-container text-on-primary-container'
          : 'border-outline-variant bg-surface-bright',
      )}
    >
      {label}
    </button>
  );

  return (
    <div className="flex flex-col gap-3 wrap-anywhere">
      <Header title={`Kitchen (${data.total})`}>
        <button
          type="button"
          onPointerDown={sound.press}
          onClick={sound.toggle}
          aria-pressed={sound.on}
          className={LINK}
        >
          {sound.on ? (
            <Bell aria-hidden className="size-5" />
          ) : (
            <BellOff aria-hidden className="size-5" />
          )}
          {!sound.on ? 'Sound off' : sound.ready ? 'Sound on' : 'Tap for sound'}
        </button>
        <a href={`${BOARD}/done`} className={LINK}>
          Done
        </a>
        {canChange && rights.known && (
          <a href={`${BOARD}/new`} className={LINK}>
            New ticket
          </a>
        )}
        {rights.takesOrders && toTell && (
          <a href="#/d/kitchen/tell" className={LINK}>
            To tell
          </a>
        )}
        {rights.manages && (
          <a href="#/d/kitchen/stations" className={LINK}>
            Stations
          </a>
        )}
      </Header>
      <ConnectionNote error={error} loadedAt={data.loadedAt} />
      <SlipWarning stations={stations} />
      {!rights.known && rights.error && (
        <p role="alert" className="text-body-lg text-error">
          Could not check who is signed in, so there are no buttons yet. Trying again.
        </p>
      )}
      <div role="group" aria-label="Show" className="flex gap-2 overflow-x-auto pb-1">
        {tabs && chip('All screens', station === '' && !lateOnly, () => choose(''))}
        {tabs &&
          stations.map((s) =>
            chip(`${s.name} (${s.openTickets ?? 0})`, station === s.id && !lateOnly, () =>
              choose(s.id),
            ),
          )}
        {(late.length > 0 || lateOnly) &&
          chip(`Late (${late.length})`, lateOnly, () => setLateOnly(!lateOnly))}
      </div>
      {elsewhere.map((s) => (
        <Button key={s.id} look="secondary" className={BIG} onClick={() => choose(s.id)}>
          {s.name} has no screen: {s.openTickets} open
        </Button>
      ))}
      {shown.length === 0 && elsewhere.length > 0 ? null : shown.length === 0 ? (
        <Empty title={lateOnly ? 'Nothing is late' : 'Nothing to cook'}>
          {lateOnly ? 'Everything is within its time.' : 'New tickets appear here by themselves.'}
        </Empty>
      ) : (
        <ul aria-label="Tickets" className={CARDS}>
          {shown.map((ticket, place) => (
            <TicketCard
              key={ticket.ticketId}
              place={place}
              ticket={ticket}
              now={now}
              rights={rights}
              locked={locked}
              busy={busy}
              showStation={station === '' && stations.length > 1}
              hasScreen={stations.find((s) => s.id === ticket.stationId)?.screen ?? false}
              onItem={(itemId) => setPicked({ ticketId: ticket.ticketId, itemId })}
              onMove={(to, items) =>
                void save('/items/move', {
                  to,
                  items: items.map((i) => ({ itemId: i.itemId, from: i.state })),
                })
              }
              onSeen={() => void save('/tickets/seen', { ticketIds: [ticket.ticketId] })}
              onStart={(course) => void save(`/orders/${ticket.orderId}/release`, { course })}
            />
          ))}
        </ul>
      )}
      {sheetTicket && sheetItem && sheetItem.state !== 'cancelled' && (
        <ItemSheet
          ticket={sheetTicket}
          item={sheetItem}
          rights={rights}
          busy={busy}
          locked={locked}
          save={save}
          onClose={() => {
            forget();
            setPicked(undefined);
          }}
        />
      )}
    </div>
  );
}
