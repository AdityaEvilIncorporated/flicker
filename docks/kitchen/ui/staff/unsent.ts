import {
  reasonText,
  type DeviceRecord,
  type KitchenRecord,
  type OpenRecord,
} from '@flicker/dock-sdk/ui';
import type { TicketLine } from '@flicker/schemas';
import type {
  OfflineCook,
  OfflineCourse,
  OfflineServe,
  OfflineTicket,
  OfflineTold,
} from '../../offline-bodies';
import {
  cooking,
  open,
  type Item,
  type ItemState,
  type Station,
  type Ticket,
  type TicketPage,
} from './model';
import { REASONS } from './reasons';

/**
 * Tickets as the server gave them, with what this device saved or took in by QR since. Pure, so it is
 * tested alone.
 */

export interface OnDevice {
  /** When the page was asked for, by this device's clock. 0: the server gave none. */
  readonly loadedAt: number;
  /** By this device's clock. */
  readonly now: number;
  readonly stations: readonly Station[];
  /** Where Kitchen's settings send an item or a category, by its id. */
  readonly routes: ReadonlyMap<string, string>;
  /** Orders of other docks on this device. */
  readonly news: readonly KitchenRecord[];
  /** Kitchen's own records on this device, oldest first, and those that wait for a manager. */
  readonly records: readonly DeviceRecord[];
  readonly open: readonly OpenRecord[];
  /** Lines the server's kitchen was seen to have, also if they are finished by now. */
  readonly known: ReadonlySet<string>;
  /** Cancellations without a ticket of the server that a cook has seen. */
  readonly seen: ReadonlySet<string>;
}

/** The order is on the server, and the kitchen hears of it a moment later. */
export const GRACE_MS = 20_000;

const FAR: Readonly<Record<Exclude<ItemState, 'cancelled'>, number>> = {
  new: 0,
  preparing: 1,
  ready: 2,
  served: 3,
};
const MINUTE = 60_000;
const NO_MAIN: Station = {
  id: '',
  name: 'Kitchen',
  screen: true,
  slip: false,
  spoken: false,
  main: true,
};

type State = KitchenRecord['state'];
type Line = Pick<TicketLine, 'lineId' | 'name' | 'amount' | 'note' | 'course' | 'hold'> &
  Partial<Pick<TicketLine, 'itemId' | 'categoryId' | 'variantName' | 'choices' | 'parts'>> & {
    readonly stationId?: string | null;
  };
interface Added {
  readonly recordId: string;
  readonly madeAt: string;
  readonly state: State;
  readonly orderId: string;
  readonly label: string | undefined;
  readonly note: string | null;
  readonly lines: readonly Line[];
  readonly typed: boolean;
  readonly unpaid: boolean;
}

const keyOf = (i: { readonly lineId: string; readonly part: number }) => `${i.lineId}/${i.part}`;

/** A combo becomes its parts, numbered as the server does it. */
function partsOf(line: Line) {
  const { amount, parts = [] } = line;
  const quantity = amount.unit === 'piece' ? amount.count : amount.grams;
  const { itemId = null, categoryId = null, name } = line;
  return parts.length === 0
    ? [{ part: 0, itemId, categoryId, name, comboName: null, quantity }]
    : parts.map((p, i) => ({
        part: i + 1,
        itemId: p.itemId,
        categoryId: p.categoryId,
        name: p.name,
        comboName: line.name,
        quantity: quantity * p.count,
      }));
}

const HELD = 'The server waits for a manager to accept this order.';
const REFUSED = 'The server did not take this order. Ask whoever took it.';
const UNPAID = 'Taken at the counter. It may not be paid yet.';

/** The tickets while they are being changed, one record after the other. */
class Changing {
  tickets: Ticket[];
  constructor(
    tickets: readonly Ticket[],
    readonly device: OnDevice,
  ) {
    this.tickets = [...tickets];
  }

  stationOf(line: Line, part: { itemId: string | null; categoryId: string | null }): Station {
    const { stations, routes } = this.device;
    const wanted = [
      line.stationId,
      routes.get(part.itemId ?? ''),
      routes.get(part.categoryId ?? ''),
    ];
    const found = wanted.flatMap((id) => stations.find((s) => s.id === id) ?? [])[0];
    return found ?? stations.find((s) => s.main) ?? NO_MAIN;
  }

  /** What a station's target makes of the time cooking could begin. */
  dueAt(stationId: string, startAt: string | null): string | null {
    const minutes = this.device.stations.find((s) => s.id === stationId)?.targetMinutes;
    if (startAt === null || minutes === undefined) return null;
    return new Date(Date.parse(startAt) + minutes * MINUTE).toISOString();
  }

  add(added: Added): void {
    const { recordId, orderId, madeAt, state, note } = added;
    const have = new Set(this.tickets.flatMap((t) => t.items.map((i) => i.lineId)));
    const fresh = added.lines.filter(
      (l) => !have.has(l.lineId) && !this.device.known.has(l.lineId),
    );
    const before = this.tickets.find((t) => t.orderId === orderId);
    const byStation = new Map<Station, Item[]>();
    for (const line of fresh) {
      for (const p of partsOf(line)) {
        const station = this.stationOf(line, p);
        const startAt = line.hold ? null : madeAt;
        const item: Item = {
          itemId: keyOf({ lineId: line.lineId, part: p.part }),
          lineId: line.lineId,
          part: p.part,
          number: 0,
          name: p.name,
          variantName: line.variantName ?? null,
          comboName: p.comboName,
          choices: line.choices ?? [],
          note: line.note,
          unit: line.amount.unit,
          quantity: p.quantity,
          course: line.course,
          held: line.hold,
          state: 'new',
          cancelledFrom: null,
          menuItemId: p.itemId,
          startAt,
          dueAt: this.dueAt(station.id, startAt),
          problem: null,
          local: true,
        };
        byStation.set(station, [...(byStation.get(station) ?? []), item]);
      }
    }
    for (const [station, items] of byStation) {
      this.tickets.push({
        ticketId: `${recordId}/${station.id}`,
        batchId: recordId,
        number: 0,
        mark: before ? 'added' : 'new',
        orderId,
        label: added.label ?? before?.label ?? 'Added to an order',
        typedHere: added.typed,
        practice: before?.practice ?? false,
        stationId: station.id,
        stationName: station.name,
        note,
        reason: null,
        sentAt: madeAt,
        toTell: station.spoken,
        doneAt: null,
        items,
        local: true,
        ...(state === 'sent' ? {} : { unsent: true as const }),
        notes: [
          ...(added.unpaid ? [UNPAID] : []),
          ...(state === 'held' ? [HELD] : state === 'refused' ? [REFUSED] : []),
        ],
      });
    }
  }

  /** Changes items wherever they are shown. `change` gives undefined for one it leaves. */
  each(
    isMeant: (item: Item, ticket: Ticket) => boolean,
    change: (item: Item, ticket: Ticket) => Item | undefined,
    unsent: boolean,
  ): void {
    this.tickets = this.tickets.map((ticket) => {
      let touched = false;
      const items = ticket.items.map((item) => {
        const next = isMeant(item, ticket) ? change(item, ticket) : undefined;
        if (next) touched = true;
        return next ?? item;
      });
      if (!touched) return ticket;
      return { ...ticket, items, ...(unsent ? { unsent: true as const } : {}) };
    });
  }

  /** `from` where the screen showed it. A step back is only taken from there. */
  move(
    orderId: string,
    items: readonly { lineId: string; part: number; from: keyof typeof FAR }[],
    to: keyof typeof FAR,
    { onlyLocal, unsent }: { onlyLocal: boolean; unsent: boolean },
  ): void {
    const meant = new Map(items.map((i) => [keyOf(i), i.from]));
    this.each(
      (i, t) => t.orderId === orderId && meant.has(keyOf(i)) && (!onlyLocal || i.local === true),
      (item, ticket) => {
        const from = meant.get(keyOf(item)) ?? 'new';
        if (item.state === 'cancelled' || item.state === to) return undefined;
        const forward = FAR[to] > FAR[from];
        if (forward ? FAR[item.state] >= FAR[to] : item.state !== from) return undefined;
        const next = { ...item, state: to, held: false };
        return cooking(next)
          ? { ...next, dueAt: item.dueAt ?? this.dueAt(ticket.stationId, item.startAt) }
          : { ...next, dueAt: null, problem: null };
      },
      unsent,
    );
  }

  cancel(
    { recordId, orderId, state }: KitchenRecord,
    { lineIds, reason }: { readonly lineIds: readonly string[]; readonly reason: string },
  ): void {
    const waiting = state === 'waiting';
    const stopped = new Map<string, { ticket: Ticket; items: Item[] }>();
    this.each(
      (i, t) => t.orderId === orderId && t.mark !== 'cancelled' && lineIds.includes(i.lineId),
      (item, ticket) => {
        if (item.state === 'cancelled') return undefined;
        const next: Item = {
          ...item,
          state: 'cancelled',
          cancelledFrom: item.state,
          held: false,
          dueAt: null,
          problem: null,
        };
        if (item.state !== 'served') {
          const { stationId } = ticket;
          const others = stopped.get(stationId)?.items ?? [];
          stopped.set(stationId, { ticket, items: [...others, next] });
        }
        return next;
      },
      waiting,
    );
    for (const [stationId, { ticket, items }] of stopped) {
      const ticketId = `${recordId}/${stationId}`;
      if (this.device.seen.has(ticketId)) continue;
      const spoken = this.device.stations.find((s) => s.id === stationId)?.spoken ?? false;
      this.tickets.push({
        ...ticket,
        ticketId,
        batchId: recordId,
        mark: 'cancelled',
        reason,
        note: null,
        toTell: spoken,
        items,
        local: true,
        ...(waiting ? { unsent: true as const } : {}),
        notes: [],
      });
    }
  }

  note(isMeant: (ticket: Ticket) => boolean, note: string): void {
    this.tickets = this.tickets.map((t) =>
      isMeant(t) && !t.notes?.includes(note) ? { ...t, notes: [...(t.notes ?? []), note] } : t,
    );
  }
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;

/** Applies one of Kitchen's own records. It may come from an older or newer app. */
function applyOwn(all: Changing, record: DeviceRecord, state: State): void {
  const { body, kind, sentAt = 0 } = record;
  const waiting = state === 'waiting';
  // The page that was asked for after the server took it has it already.
  const isNews = waiting || (state === 'sent' && sentAt >= all.device.loadedAt);
  const notSaved = state === 'held' || state === 'refused';
  const how = { onlyLocal: !isNews, unsent: waiting };
  if (kind === 'kitchen.items.cook') {
    const { orderId, items, to } = body as OfflineCook;
    all.move(orderId, items, to, how);
  } else if (kind === 'kitchen.items.serve') {
    const { orderId, items } = body as OfflineServe;
    all.move(orderId, items, 'served', how);
  } else if (kind === 'kitchen.course.start') {
    const { orderId, course } = body as OfflineCourse;
    all.each(
      (i, t) =>
        t.orderId === orderId && i.course === course && i.held && (isNews || i.local === true),
      (item, ticket) => ({
        ...item,
        held: false,
        startAt: record.madeAt,
        dueAt: all.dueAt(ticket.stationId, record.madeAt),
      }),
      waiting,
    );
  } else if (kind === 'kitchen.order.told') {
    const { orderId, ticketIds, lineIds } = body as OfflineTold;
    all.tickets = all.tickets.map((t) =>
      t.orderId === orderId &&
      (isNews || t.local) &&
      (ticketIds.includes(t.ticketId) ||
        ((t.mark === 'new' || t.mark === 'added') &&
          t.items.every((i) => lineIds.includes(i.lineId))))
        ? { ...t, toTell: false }
        : t,
    );
  }
  if (notSaved) {
    const { orderId, items = [] } = body as Partial<OfflineServe>;
    const meant = new Set(items.map(keyOf));
    const why = state === 'held' ? reasonText(record.outcome?.reason, REASONS) : 'Tap it again.';
    all.note(
      (t) =>
        !t.local &&
        t.orderId === orderId &&
        t.items.some((i) => items.length === 0 || meant.has(keyOf(i))),
      `A tap on this device was not saved. ${why}`,
    );
  }
}

/** Every ticket, of any station, with what this device has. */
export function withDevice(tickets: readonly Ticket[], device: OnDevice): Ticket[] {
  const { news, records, loadedAt, now } = device;
  const held = new Set(device.open.filter((o) => o.status === 'held').map((o) => o.id));
  const stateOf = (r: DeviceRecord): State | undefined => {
    if (r.state === 'waiting') return 'waiting';
    if (r.state === 'stuck') return 'refused';
    if (r.state === 'seen' || r.outcome?.status === 'dismissed') return undefined;
    return held.has(r.id) ? 'held' : 'sent';
  };
  const own = records.flatMap((record) => {
    const state = isObject(record.body) ? stateOf(record) : undefined;
    return state ? [{ record, state }] : [];
  });
  /** Whether the page cannot be expected to have it. */
  const ahead = (n: KitchenRecord) =>
    n.state !== 'sent' || (n.sentAt ?? 0) >= loadedAt || now - (n.sentAt ?? 0) < GRACE_MS;

  const paid = new Set(news.filter((n) => n.paid === true).map((n) => n.orderId));
  /** The kitchen works on it, so whoever took it has passed it on. */
  const cooked = new Set(
    own.flatMap(({ record }) => (record.body as { orderId?: unknown }).orderId ?? []),
  );
  const added = [
    ...news.flatMap((n): Added[] => {
      if (!n.lines || !ahead(n)) return [];
      const unpaid = n.paid === false && !paid.has(n.orderId);
      // Whoever took it sends it to the kitchen by collecting the money, or by passing it on.
      if (unpaid && !n.received && !cooked.has(n.orderId)) return [];
      const { recordId, madeAt, state, orderId, label, note = null, lines } = n;
      return [{ recordId, madeAt, state, orderId, label, note, lines, unpaid, typed: false }];
    }),
    ...own.flatMap(({ record, state }): Added[] => {
      if (record.kind !== 'kitchen.ticket.add') return [];
      if (state === 'sent' && (record.sentAt ?? 0) < loadedAt) return [];
      const { to, note, lines } = record.body as OfflineTicket;
      if (!isObject(to) || !Array.isArray(lines)) return [];
      const orderId = 'orderId' in to ? to.orderId : record.id;
      const { id: recordId, madeAt } = record;
      const { label } = to;
      return [{ recordId, madeAt, state, orderId, label, note, lines, unpaid: false, typed: true }];
    }),
  ].sort((a, b) => Date.parse(a.madeAt) - Date.parse(b.madeAt));

  const all = new Changing(tickets, device);
  const attempt = (step: () => void) => {
    try {
      step();
    } catch {
      // A record of another version of the app: it is still sent, and only not shown here.
    }
  };
  for (const a of added) attempt(() => all.add(a));
  for (const { record, state } of own) attempt(() => applyOwn(all, record, state));
  for (const n of news) {
    if (n.state === 'held' || n.state === 'refused' || !ahead(n)) continue;
    if (n.cancelled) all.cancel(n, n.cancelled);
    if (n.over) {
      all.each(
        (i, t) => t.orderId === n.orderId && t.mark !== 'cancelled' && open(i),
        (i) => ({ ...i, state: 'served', held: false, dueAt: null, problem: null }),
        n.state === 'waiting',
      );
    }
  }
  const before = new Set(tickets);
  // What is finished leaves, as on the server. A ticket nothing happened to is the server's to end.
  return all.tickets.filter((t) => before.has(t) || t.mark === 'cancelled' || t.items.some(open));
}

const oldestFirst = (a: Ticket, b: Ticket) => Date.parse(a.sentAt) - Date.parse(b.sentAt);

/** The board of one station, or without one of all that have a screen. */
export function boardWith(page: TicketPage, station: string, device: OnDevice): TicketPage {
  const all = withDevice(page.tickets, device);
  const stations = page.stations ?? device.stations;
  const isHere = (id: string) =>
    station === ''
      ? id === '' || (device.stations.find((s) => s.id === id)?.screen ?? true)
      : id === station;
  const tickets = all.filter((t) => !t.local || isHere(t.stationId));
  const count = (list: readonly Ticket[], id: string) =>
    list.filter((t) => t.stationId === id).length;
  return {
    ...page,
    tickets: all.some((t) => t.local) ? tickets.sort(oldestFirst) : tickets,
    total: page.total + tickets.length - page.tickets.length,
    stations: stations.map((s) => ({
      ...s,
      openTickets: (s.openTickets ?? 0) + count(all, s.id) - count(page.tickets, s.id),
    })),
  };
}

/** What still has to be said aloud. */
export function untoldWith(page: TicketPage, device: OnDevice): TicketPage {
  const tickets = withDevice(page.tickets, device).filter((t) => t.toTell);
  const total = page.total + tickets.length - page.tickets.length;
  return { ...page, tickets: tickets.sort(oldestFirst), total };
}

/** What a device saves for a tap. Items are named by their line: see `offline-bodies.ts`. */
export const named = (items: readonly Item[], text: (i: Item) => string): OfflineServe['items'] =>
  items.map((i) => ({
    lineId: i.lineId,
    part: i.part,
    from: i.state as Exclude<ItemState, 'cancelled'>,
    what: text(i).slice(0, 300),
  }));
