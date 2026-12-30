import { takeWish, useSignedIn, type LockedProps, type ScreenProps } from '@flicker/dock-sdk/ui';
import { Button, cx, Empty } from '@flicker/ui';
import { Bell, BellOff } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { STATION, useAwake, useRing, useSound } from './alert';
import { BIG, BOARD, CARDS, ConnectionNote, Header, LINK, SlipWarning, Waiting } from './common';
import { useNow, useOnline, useRights, useSave, useTickets, type Tickets } from './data';
import ItemSheet from './ItemSheet';
import TicketCard from './TicketCard';
import { isLate, KITCHEN_PATH, LOCKED_PATH } from './model';
import { useBoardShown } from './shown';

/** What was tapped on the locked board, to be done once a PIN was entered. */
type Wish =
  | { readonly path: string; readonly body: unknown }
  | { readonly picked: { ticketId: string; itemId: string } };

/** The last board seen, so that it stays readable when the device locks without a connection. */
let last: { place: string; station: string; data: NonNullable<Tickets['data']> } | undefined;

type Can = Pick<ScreenProps, 'canChange' | 'canFinish'>;

export default function Board({ canChange, canFinish }: Can) {
  const rights = useRights();
  const place = useSignedIn().person.key.split('/')[0];
  return <BoardView canChange={canChange} canFinish={canFinish} rights={rights} place={place} />;
}

/**
 * The board, for whoever is signed in or for a kitchen screen that is locked. Locked, it reads from
 * an address that knows only tickets, and each change asks for a PIN first.
 */
export function BoardView({
  canChange,
  canFinish,
  rights,
  place,
  lockedScreen,
}: Can & {
  rights: ReturnType<typeof useRights>;
  place: string | undefined;
  lockedScreen?: LockedProps;
}) {
  const [station, setStation] = useState(() => localStorage.getItem(STATION) ?? '');
  const [lateOnly, setLateOnly] = useState(false);
  const [picked, setPicked] = useState<{ ticketId: string; itemId: string }>();
  const {
    data: loaded,
    error,
    reload,
  } = useTickets(
    `${lockedScreen ? LOCKED_PATH : KITCHEN_PATH}/board${station ? `?station=${station}` : ''}`,
  );
  const before =
    lockedScreen && last && last.place === place && last.station === station
      ? last.data
      : undefined;
  const data = loaded ?? before;
  const now = useNow(data?.skew);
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

  useRing(data?.tickets, station);
  useBoardShown();
  useEffect(() => {
    if (loaded && place !== undefined) last = { place, station, data: loaded };
  }, [loaded, place, station]);

  // Kitchen was switched off.
  const off = lockedScreen !== undefined && error?.status === 403;
  const goneFrom = lockedScreen?.gone;
  useEffect(() => {
    if (off) goneFrom?.();
  }, [off, goneFrom]);

  const change = (path: string, body: unknown) => {
    if (lockedScreen) lockedScreen.ask({ path, body } satisfies Wish);
    else void save(path, body);
  };
  const pick = (item: { ticketId: string; itemId: string }) => {
    if (lockedScreen) lockedScreen.ask({ picked: item } satisfies Wish);
    else setPicked(item);
  };
  // The first thing after the PIN is what was tapped before it. If someone else was quicker, the
  // server says so, as with any other tap.
  const begin = useRef(() => {
    const wish = lockedScreen ? undefined : (takeWish('kitchen') as Wish | undefined);
    if (wish === undefined) return;
    if ('picked' in wish) setPicked(wish.picked);
    else void save(wish.path, wish.body);
  });
  useEffect(() => begin.current(), []);

  if (!data) return <Waiting error={error} reload={() => reload(false)} />;

  const stations = data.stations ?? [];
  const late = data.tickets.filter((t) => t.items.some((i) => isLate(i, now)));
  const shown = lateOnly ? late : data.tickets;
  const locked = !canFinish || !online || error !== undefined || !rights.known;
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
        {!lockedScreen && (
          <a href={`${BOARD}/done`} className={LINK}>
            Done
          </a>
        )}
        {!lockedScreen && canChange && rights.known && (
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
              links={!lockedScreen}
              onItem={(itemId) => pick({ ticketId: ticket.ticketId, itemId })}
              onMove={(to, items) =>
                change('/items/move', {
                  to,
                  items: items.map((i) => ({ itemId: i.itemId, from: i.state })),
                })
              }
              onSeen={() => change('/tickets/seen', { ticketIds: [ticket.ticketId] })}
              onStart={(course) => change(`/orders/${ticket.orderId}/release`, { course })}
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
