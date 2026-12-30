import { Button, Chip, cx } from '@flicker/ui';
import { BIG, BOARD } from './common';
import { useSettling } from './settle';
import {
  amount,
  cooking,
  isLate,
  itemName,
  minutes,
  open,
  type Item,
  type ItemState,
  type Ticket,
} from './model';

export interface Rights {
  cook: boolean;
  takesOrders: boolean;
}

export interface CardProps {
  ticket: Ticket;
  now: number;
  rights: Rights;
  locked: boolean;
  /** The server answers: some changes cannot wait on the device. */
  online: boolean;
  busy: boolean;
  /** Shown when the board mixes stations. */
  showStation: boolean;
  /** False where nobody at the station can tap, so whoever serves finishes it. */
  hasScreen: boolean;
  /** Pages that need someone signed in are offered. */
  links: boolean;
  /** Its place on the board. */
  place: number;
  onItem: (itemId: string) => void;
  onMove: (to: ItemState, items: readonly Item[]) => void;
  onSeen: () => void;
  onStart: (course: number) => void;
}

const WORD: Partial<Record<ItemState, string>> = {
  preparing: 'Cooking',
  ready: 'Ready',
  served: 'Served',
  cancelled: 'Cancelled',
};

export function Details({ item }: { item: Item }) {
  return (
    <>
      {item.comboName && (
        <span className="block text-body-lg text-on-surface-variant">In {item.comboName}</span>
      )}
      {item.choices.length > 0 && (
        <span className="block text-body-lg">{item.choices.map((c) => c.name).join(', ')}</span>
      )}
      {item.note && <span className="block text-title text-secondary">Note: {item.note}</span>}
      {item.problem && (
        <span className="block text-title text-error">
          Problem: {item.problem.note ?? 'the waiter is being told'}
        </span>
      )}
    </>
  );
}

/** The one step most of the ticket is waiting for. */
function next(items: readonly Item[], rights: Rights, hasScreen: boolean) {
  const wanted = items.filter((i) => open(i) && !i.held);
  const of = (state: ItemState) => wanted.filter((i) => i.state === state);
  if (rights.cook && of('new').length > 0)
    return { word: 'Start', to: 'preparing' as const, items: of('new') };
  if (rights.cook && of('preparing').length > 0)
    return { word: 'Ready', to: 'ready' as const, items: of('preparing') };
  if (of('ready').length > 0) return { word: 'Served', to: 'served' as const, items: of('ready') };
  // Where the kitchen cannot tap, whoever carries it out does. Elsewhere one stray tap by a waiter
  // must not finish food that is still being cooked: the item itself offers it.
  return !hasScreen && wanted.length > 0
    ? { word: 'Served', to: 'served' as const, items: wanted }
    : undefined;
}

export default function TicketCard(props: CardProps) {
  const { ticket, now, rights, locked, online, busy } = props;
  const cancelled = ticket.mark === 'cancelled';
  const late = ticket.items.filter((i) => isLate(i, now));
  const lateBy = Math.max(0, ...late.map((i) => minutes(i.dueAt as string, now)));
  const wanted = ticket.items.filter(open);
  const ready = wanted.length > 0 && wanted.every((i) => i.state === 'ready');
  const held = [...new Set(ticket.items.filter((i) => i.held).map((i) => i.course as number))];
  const courses = ticket.items.some((i) => i.course !== null);
  const step = cancelled ? undefined : next(ticket.items, rights, props.hasScreen);
  const name = `${ticket.label}, ${ticket.number > 0 ? `ticket ${ticket.number}` : 'no number yet'}`;
  const settling = useSettling(
    [props.place, step?.to, ...(step?.items.map((i) => i.itemId) ?? []), ...held].join(),
  );

  return (
    <li
      aria-label={name}
      className={cx(
        'flex flex-col gap-2 rounded-lg border-2 bg-surface-bright p-3 wrap-anywhere',
        cancelled || late.length > 0
          ? 'border-error'
          : ready
            ? 'border-primary'
            : 'border-outline-variant',
      )}
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 className="text-headline">{ticket.label}</h3>
          <p className="text-body-lg text-on-surface-variant">
            {ticket.number > 0 ? `#${ticket.number}` : 'No number yet'} ·{' '}
            {minutes(ticket.sentAt, now)} min
            {props.showStation && ` · ${ticket.stationName}`}
          </p>
        </div>
        <div className="flex flex-col items-end gap-1">
          {cancelled ? (
            <Chip status="overdue" label="Cancelled" />
          ) : late.length > 0 ? (
            <Chip status="overdue" label={lateBy > 0 ? `Late ${lateBy} min` : 'Late'} />
          ) : ready ? (
            <Chip status="ready" />
          ) : ticket.mark === 'added' ? (
            <Chip status="newOrder" label="Added" />
          ) : wanted.every((i) => i.state === 'new') ? (
            <Chip status="newOrder" label="New" />
          ) : null}
          {ticket.toTell && <Chip status="queued" label="Not told" />}
          {ticket.unsent && <Chip status="queued" label="Not sent yet" />}
        </div>
      </div>
      {cancelled && (
        <p className="rounded-md bg-error-container p-2 text-title text-on-error-container">
          Stop making these. {ticket.reason}
        </p>
      )}
      {ticket.note && <p className="text-title text-secondary">Note: {ticket.note}</p>}
      {ticket.notes?.map((note) => (
        <p key={note} className="text-body-lg text-error">
          {note}
        </p>
      ))}

      <ul className="divide-y divide-outline-variant border-y border-outline-variant">
        {ticket.items.map((item) => {
          const struck = cancelled || item.state === 'cancelled';
          const inside = (
            <>
              <span className="min-w-0 grow">
                <span className={cx('block text-heading', struck && 'line-through')}>
                  {amount(item)} {itemName(item)}
                </span>
                <Details item={item} />
              </span>
              {!cancelled && (
                <span className="shrink-0 text-label-lg text-on-surface-variant">
                  {item.held ? `Held, course ${item.course}` : WORD[item.state]}
                </span>
              )}
            </>
          );
          return (
            <li key={item.itemId}>
              {struck || locked || (item.state === 'served' && !rights.cook) ? (
                <div className="flex min-h-14 items-center gap-3 py-2">{inside}</div>
              ) : (
                <button
                  type="button"
                  onClick={() => props.onItem(item.itemId)}
                  className="flex min-h-14 w-full items-center gap-3 py-2 text-left"
                >
                  {inside}
                </button>
              )}
            </li>
          );
        })}
      </ul>

      {!locked &&
        held.map((course) => (
          <Button
            key={course}
            look="secondary"
            className={BIG}
            disabled={busy || settling}
            onClick={() => props.onStart(course)}
          >
            Start course {course}
          </Button>
        ))}
      {!locked && cancelled && rights.cook && (
        <Button
          className={BIG}
          disabled={busy || settling || (!online && !ticket.local)}
          onClick={props.onSeen}
        >
          Seen
        </Button>
      )}
      {!locked && step && (
        <Button
          className={BIG}
          look={
            step.to === 'served' && !step.items.every((i) => !cooking(i)) ? 'secondary' : 'primary'
          }
          disabled={busy || settling}
          aria-label={`${step.word}: ${name}`}
          onClick={() => props.onMove(step.to, step.items)}
        >
          {step.word}
        </Button>
      )}
      {props.links && online && courses && !ticket.local && (
        <a
          href={`${BOARD}/order/${ticket.orderId}`}
          className="flex min-h-touch items-center justify-center text-label-lg text-primary"
        >
          Courses of this order
        </a>
      )}
    </li>
  );
}
