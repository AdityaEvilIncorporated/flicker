import {
  isNoAnswer,
  takeWish,
  useSignedIn,
  type LockedProps,
  type ScreenProps,
} from '@flicker/dock-sdk/ui';
import { Button, cx, Empty } from '@flicker/ui';
import { Bell, BellOff } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { STATION, useAwake, useRing, useSound } from './alert';
import { BIG, BOARD, CARDS, ConnectionNote, Header, LINK, SlipWarning, Waiting } from './common';
import {
  courseTap,
  moveTap,
  useBoard,
  useCanSave,
  useNow,
  useRights,
  useSave,
  useTickets,
  type Tap,
  type Tickets,
} from './data';
import ItemSheet from './ItemSheet';
import TicketCard from './TicketCard';
import { isLate, LOCKED_PATH } from './model';
import { useBoardShown } from './shown';

/** What was tapped on the locked board, to be done once a PIN was entered. */
type Wish =
  Tap | { readonly seen: string } | { readonly picked: { ticketId: string; itemId: string } };

/** The last board seen, so that it stays readable when the device locks without a connection. */
let last: { place: string; station: string; data: NonNullable<Tickets['data']> } | undefined;

type Can = Pick<ScreenProps, 'canChange' | 'canFinish'>;

/** The station this device shows, kept through a restart. */
function useStation() {
  const [station, setStation] = useState(() => localStorage.getItem(STATION) ?? '');
  const choose = useCallback((id: string) => {
    setStation(id);
    if (id === '') localStorage.removeItem(STATION);
    else localStorage.setItem(STATION, id);
  }, []);
  return [station, choose] as const;
}

export default function Board({ canChange, canFinish }: Can) {
  const [station, setStation] = useStation();
  const rights = useRights();
  const place = useSignedIn().person.key.split('/')[0];
  const board = useBoard(station);
  return <BoardView {...{ canChange, canFinish, rights, place, board, station, setStation }} />;
}

/** The board of a kitchen screen that is locked, from an address that knows only tickets. */
export function LockedBoardView({
  rights,
  lockedScreen,
}: {
  rights: ReturnType<typeof useRights>;
  lockedScreen: LockedProps;
}) {
  const { place } = lockedScreen;
  const [station, setStation] = useStation();
  const { data, error, reload } = useTickets(
    `${LOCKED_PATH}/board${station ? `?station=${station}` : ''}`,
  );
  const before = last?.place === place && last?.station === station ? last?.data : undefined;
  const shown = data ?? before;
  const now = useNow(shown?.skew);
  const board = { data: shown, error, reload, now, waiting: false, see: async () => undefined };
  return (
    <BoardView
      canChange
      canFinish
      {...{ rights, place, board, station, setStation, lockedScreen }}
    />
  );
}

/** For whoever is signed in or, with `lockedScreen`, for nobody: then each change asks for a PIN first. */
function BoardView({
  canChange,
  canFinish,
  rights,
  place,
  board,
  station,
  setStation,
  lockedScreen,
}: Can & {
  rights: ReturnType<typeof useRights>;
  place: string | undefined;
  board: ReturnType<typeof useBoard>;
  station: string;
  setStation: (id: string) => void;
  lockedScreen?: LockedProps;
}) {
  const { data, error, reload, now, waiting, see } = board;
  const [lateOnly, setLateOnly] = useState(false);
  const [picked, setPicked] = useState<{ ticketId: string; itemId: string }>();
  const can = useCanSave(error);
  const { save, busy, forget } = useSave(reload);
  const sound = useSound();
  useAwake();

  const choose = (id: string) => {
    setStation(id);
    setLateOnly(false);
  };

  // A station that was removed meanwhile.
  const gone = station !== '' && error?.status === 404;
  useEffect(() => {
    if (gone) setStation('');
  }, [gone, setStation]);

  useRing(data?.tickets, station);
  useBoardShown();
  useEffect(() => {
    if (data && place !== undefined) last = { place, station, data };
  }, [data, place, station]);

  // Kitchen was switched off.
  const off = lockedScreen !== undefined && error?.status === 403;
  const goneFrom = lockedScreen?.gone;
  useEffect(() => {
    if (off) goneFrom?.();
  }, [off, goneFrom]);

  const send = (tap: Tap) =>
    save(
      tap.path,
      tap.body,
      tap.here ? { here: tap.here, first: tap.local === true || waiting } : {},
    );
  const change = (tap: Tap) => {
    if (lockedScreen) lockedScreen.ask(tap satisfies Wish);
    else void send(tap);
  };
  const hide = (ticketId: string) => {
    if (lockedScreen) lockedScreen.ask({ seen: ticketId } satisfies Wish);
    else void see(ticketId);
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
    else if ('seen' in wish) void see(wish.seen);
    else void send(wish);
  });
  useEffect(() => begin.current(), []);

  if (!data) return <Waiting error={error} reload={() => reload(false)} />;

  const stations = data.stations ?? [];
  const late = data.tickets.filter((t) => t.items.some((i) => isLate(i, now)));
  const shown = lateOnly ? late : data.tickets;
  // A kitchen screen saves on itself once someone entered a PIN, also without internet.
  const locked = !canFinish || !(can.taps || (lockedScreen && (!error || isNoAnswer(error))));
  const sheetTicket = data.tickets.find((t) => t.ticketId === picked?.ticketId);
  const sheetItem = sheetTicket?.items.find((i) => i.itemId === picked?.itemId);
  // Also a slip that could not be made, or not all of it, is said aloud.
  const toTell = stations.some((s) => s.spoken || s.slip);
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
        {!lockedScreen && canChange && (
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
      <ConnectionNote error={error} loadedAt={data.loadedAt} locked={lockedScreen !== undefined} />
      <SlipWarning stations={stations} slips={data.slips} />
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
              online={can.reaches}
              busy={busy}
              showStation={station === '' && stations.length > 1}
              hasScreen={stations.find((s) => s.id === ticket.stationId)?.screen ?? false}
              links={!lockedScreen}
              onItem={(itemId) => pick({ ticketId: ticket.ticketId, itemId })}
              onMove={(to, items) => change(moveTap(ticket, items, to))}
              onSeen={() =>
                ticket.local
                  ? hide(ticket.ticketId)
                  : change({ path: '/tickets/seen', body: { ticketIds: [ticket.ticketId] } })
              }
              onStart={(course) => change(courseTap(ticket, course))}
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
          online={can.reaches && !sheetItem.local}
          save={save}
          move={(to) => send(moveTap(sheetTicket, [sheetItem], to))}
          onClose={() => {
            forget();
            setPicked(undefined);
          }}
        />
      )}
    </div>
  );
}
