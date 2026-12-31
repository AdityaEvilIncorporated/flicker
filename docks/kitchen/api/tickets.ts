import { randomUUID } from 'node:crypto';
import type { TenantSession, Tx } from '@flicker/db';
import type { Amount, ItemState, TicketLine } from '@flicker/schemas';
import { sendEvents } from '@flicker/station/events';
import { tellScreens } from '@flicker/station/live';
import { and, eq, inArray, isNull, max, ne, sql } from 'drizzle-orm';
import * as t from '../db/schema';
import { kitchenManifest } from '../manifest';
import type { OpenState, TicketMark } from '../db/schema';
import { printTickets, type AddedWith } from './print';
import { lockKitchen, loadStations, saveMainStation, type Station, type Work } from './store';

/** A line as the kitchen takes it, from another dock or typed by staff. */
export type NewLine = Omit<TicketLine, 'choices' | 'parts'> &
  Partial<Pick<TicketLine, 'choices' | 'parts'>> & {
    /** Chosen by whoever typed it. Left out, Kitchen's own routing decides. */
    readonly stationId?: string | null;
    /** Left out, it was added with this ticket. */
    readonly added?: AddedWith | undefined;
  };

export interface NewTicket {
  readonly ticketId: string;
  readonly orderId: string;
  readonly label: string;
  readonly typed: boolean;
  /** Made to try things out: no number, and left out of the day's figures. */
  readonly practice?: boolean;
  /** Whose kitchen printer. Left out, that of whoever makes the change, or the only one. */
  readonly outletId?: string | null;
  readonly note: string | null;
  readonly lines: readonly NewLine[];
}

type Item = typeof t.items.$inferSelect;
type NewItem = typeof t.items.$inferInsert;

/** One statement can hold 65,535 values, and an item is about 20. */
const ROWS_AT_ONCE = 500;

/** The day in India, as Postgres writes a date. */
const indiaDay = (at: Date) => at.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });

const ofOrders = ({ tenantId }: TenantSession, orderIds: readonly string[]) =>
  and(eq(t.items.tenantId, tenantId), inArray(t.items.orderId, [...orderIds]));

/** The orders of which everything still wanted is ready, and something waits to be taken out. */
async function readyOrders(work: Work, orderIds: readonly string[]): Promise<Set<string>> {
  const rows = await work.tx
    .select({ id: t.items.orderId })
    .from(t.items)
    .where(and(ofOrders(work.session, orderIds), ne(t.items.state, 'cancelled')))
    .groupBy(t.items.orderId)
    .having(
      sql`bool_and(${t.items.state} IN ('ready', 'served')) AND bool_or(${t.items.state} = 'ready')`,
    );
  return new Set(rows.map((r) => r.id));
}

/** Takes what is finished off the board, and puts back what no longer is. */
async function settleTickets({ tx, session, now }: Work, ticketIds: readonly string[]) {
  if (ticketIds.length === 0) return;
  await tx.execute(sql`
    UPDATE dk_kitchen_tickets AS k
       SET done_at = CASE WHEN w.open THEN NULL ELSE coalesce(k.done_at, ${now.toISOString()}::timestamptz) END
      FROM (SELECT ticket_id, bool_or(state NOT IN ('served', 'cancelled')) AS open
              FROM dk_kitchen_items
             WHERE tenant_id = ${session.tenantId}
               AND ticket_id = ANY (${sql.param([...new Set(ticketIds)])}::uuid[])
             GROUP BY ticket_id) AS w
     WHERE k.tenant_id = ${session.tenantId} AND k.id = w.ticket_id`);
}

/**
 * A cook took back what was called served. The message carries the moment of the tap: that of the
 * record from offline that made it, or now. So when a manager decided, it is a change of its own.
 */
async function recall(
  { tx, session, now, changeId }: Work,
  orderIds: readonly string[],
  decidedAt?: Date,
): Promise<void> {
  if (orderIds.length === 0) return;
  const at = sql`${(decidedAt ?? now).toISOString()}::timestamptz`;
  await tx
    .update(t.orders)
    .set({ recalledAt: sql`greatest(${t.orders.recalledAt}, ${at})` })
    .where(and(eq(t.orders.tenantId, session.tenantId), inArray(t.orders.id, [...orderIds])));
  await sendEvents(tx, session, kitchenManifest, {
    type: 'kitchen.order.recalled',
    recordIds: orderIds,
    changeId: decidedAt === undefined ? changeId : randomUUID(),
  });
}

/**
 * Makes a change to items and tells everyone, once for each order. `change` answers the items it
 * touched as they are now, or none if there was nothing to do.
 */
async function changing(
  work: Work,
  orderIds: readonly string[],
  change: () => Promise<readonly Pick<Item, 'orderId' | 'ticketId'>[]>,
): Promise<void> {
  const { tx, session, changeId } = work;
  const wasReady = await readyOrders(work, orderIds);
  const touched = await change();
  if (touched.length === 0) return;
  await settleTickets(
    work,
    touched.map((i) => i.ticketId),
  );
  const changed = [...new Set(touched.map((i) => i.orderId))];
  const isReady = await readyOrders(work, changed);
  await sendEvents(tx, session, kitchenManifest, {
    type: 'kitchen.order.items_changed',
    recordIds: changed,
    changeId,
  });
  await sendEvents(tx, session, kitchenManifest, {
    type: 'kitchen.order.ready',
    recordIds: changed.filter((id) => isReady.has(id) && !wasReady.has(id)),
    changeId,
  });
  for (const id of changed) tellScreens(session, kitchenManifest, id);
}

/** Gives each station its part of one message, in the ways that station listens. */
async function sendTickets(
  work: Work,
  stations: readonly Station[],
  message: {
    readonly batchId: string;
    readonly orderId: string;
    readonly mark: TicketMark;
    readonly note?: string | null;
    readonly reason?: string;
  },
  parts: readonly { readonly id: string; readonly stationId: string }[],
): Promise<Map<string, string>> {
  const { tx, session, now, staffId } = work;
  const { tenantId } = session;
  const { mark } = message;
  const day = indiaDay(now);
  const [order] = await tx
    .select({ practice: t.orders.practice })
    .from(t.orders)
    .where(and(eq(t.orders.tenantId, tenantId), eq(t.orders.id, message.orderId)));
  const [last] = await tx
    .select({ number: max(t.tickets.number) })
    .from(t.tickets)
    .where(and(eq(t.tickets.tenantId, tenantId), eq(t.tickets.day, day)));
  const number = order?.practice === true ? 0 : (last?.number ?? 0) + 1;

  const made = [...new Set(parts.map((p) => p.stationId))].map((stationId) => {
    const station = stations.find((s) => s.id === stationId);
    if (station === undefined) throw new Error('An item is at a station that is not in use');
    const onBoard = mark === 'new' || mark === 'added' || (mark === 'cancelled' && station.screen);
    return {
      station,
      row: {
        tenantId,
        id: randomUUID(),
        batchId: message.batchId,
        orderId: message.orderId,
        stationId,
        mark,
        day,
        number,
        itemIds: parts.filter((p) => p.stationId === stationId).map((p) => p.id),
        note: message.note ?? null,
        reason: message.reason ?? null,
        staffId,
        createdAt: now,
        toTell: station.spoken,
        doneAt: onBoard ? null : now,
      },
    };
  });
  if (made.length === 0) return new Map();
  await tx.insert(t.tickets).values(made.map((m) => m.row));
  const slips = made.filter((m) => m.station.slip);
  if (slips.length > 0) {
    await tx.insert(t.slips).values(
      slips.map((m) => ({
        tenantId,
        id: randomUUID(),
        ticketId: m.row.id,
        copy: false,
        createdAt: now,
      })),
    );
  }
  return new Map(made.map((m) => [m.row.stationId, m.row.id]));
}

/** What the kitchen has of these lines, cancelled ones and those it never got included. */
async function knownLines({ tx, session }: Work, lineIds: readonly string[]) {
  const { tenantId } = session;
  const wanted = [...lineIds];
  const made = await tx
    .selectDistinct({ lineId: t.items.lineId, orderId: t.items.orderId })
    .from(t.items)
    .where(and(eq(t.items.tenantId, tenantId), inArray(t.items.lineId, wanted)));
  const stopped = await tx
    .select({ lineId: t.stoppedLines.id, orderId: t.stoppedLines.orderId })
    .from(t.stoppedLines)
    .where(and(eq(t.stoppedLines.tenantId, tenantId), inArray(t.stoppedLines.id, wanted)));
  return { made: new Set(made.map((l) => l.lineId)), all: [...made, ...stopped] };
}

const inUnits = (amount: Amount, times = 1) =>
  amount.unit === 'piece'
    ? { unit: 'piece' as const, quantity: amount.count * times }
    : { unit: 'gram' as const, quantity: amount.grams * times };

interface Making extends Pick<NewLine, 'itemId' | 'categoryId' | 'name' | 'variantName'> {
  readonly line: NewLine;
  readonly part: number;
  readonly comboName: string | null;
  readonly choices: NonNullable<NewLine['choices']>;
  readonly unit: Amount['unit'];
  readonly quantity: number;
}

/** A combo becomes its parts, each for its own station. Its note and choices go with every part. */
function toMake(line: NewLine): Making[] {
  const parts = line.parts ?? [];
  const shared = { line, choices: line.choices ?? [], variantName: line.variantName };
  if (parts.length === 0) {
    const { itemId, categoryId, name } = line;
    return [
      { ...shared, part: 0, itemId, categoryId, name, comboName: null, ...inUnits(line.amount) },
    ];
  }
  return parts.map(({ itemId, categoryId, name, count }, index) => ({
    ...shared,
    part: index + 1,
    itemId,
    categoryId,
    name,
    comboName: line.name,
    ...inUnits(line.amount, count),
  }));
}

/** Adds what the kitchen does not have yet. Whatever it has already, or was told to stop, is left. */
export async function takeTicket(work: Work, ticket: NewTicket): Promise<'taken' | 'id_used'> {
  const { tx, session, now } = work;
  const { tenantId } = session;
  const { ticketId, orderId, label, typed, lines } = ticket;
  await lockKitchen(tx, session);

  const known = await knownLines(
    work,
    lines.map((l) => l.lineId),
  );
  if (known.all.some((l) => l.orderId !== orderId)) return 'id_used';
  const sameTicket = await tx
    .select({ id: t.tickets.id })
    .from(t.tickets)
    .where(
      and(
        eq(t.tickets.tenantId, tenantId),
        eq(t.tickets.batchId, ticketId),
        inArray(t.tickets.mark, ['new', 'added']),
      ),
    )
    .limit(1);
  if (sameTicket.length > 0) return 'id_used';

  await tx
    .insert(t.orders)
    .values({ tenantId, id: orderId, label, typed, practice: ticket.practice ?? false })
    .onConflictDoNothing({ target: [t.orders.tenantId, t.orders.id] });
  await renameOrder(work, orderId, label);

  const have = new Set(known.all.map((l) => l.lineId));
  const fresh = lines.filter((l) => !have.has(l.lineId));
  if (fresh.length === 0) return 'taken';

  await saveMainStation(tx, session);
  const stations = await loadStations(tx, session);
  const making = fresh.flatMap(toMake);
  const targets = making.flatMap((m) => [m.itemId, m.categoryId]).filter((v) => v !== null);
  const routes =
    targets.length === 0
      ? []
      : await tx
          .select({ id: t.routes.id, stationId: t.routes.stationId })
          .from(t.routes)
          .where(and(eq(t.routes.tenantId, tenantId), inArray(t.routes.id, [...new Set(targets)])));
  const inUse = new Set(stations.map((s) => s.id));
  const routed = new Map(routes.map((r) => [r.id, r.stationId]));
  const stationFor = (m: Making): string => {
    const choices = [m.line.stationId, routed.get(m.itemId ?? ''), routed.get(m.categoryId ?? '')];
    return choices.find((s) => typeof s === 'string' && inUse.has(s)) ?? tenantId;
  };

  await changing(work, [orderId], async () => {
    const [before] = await tx
      .select({ id: t.items.id })
      .from(t.items)
      .where(ofOrders(session, [orderId]))
      .limit(1);
    const parts = making.map((m) => ({ ...m, id: randomUUID(), stationId: stationFor(m) }));
    const mark = before === undefined ? 'new' : 'added';
    const ticketOf = await sendTickets(
      work,
      stations,
      { batchId: ticketId, orderId, mark, note: ticket.note },
      parts,
    );
    const rows = parts.map((p): NewItem => {
      const onTicket = ticketOf.get(p.stationId);
      if (onTicket === undefined) throw new Error('A station got no ticket');
      return {
        tenantId,
        id: p.id,
        orderId,
        lineId: p.line.lineId,
        part: p.part,
        ticketId: onTicket,
        stationId: p.stationId,
        menuItemId: p.itemId,
        name: p.name,
        variantName: p.variantName,
        comboName: p.comboName,
        choices: p.choices,
        note: p.line.note,
        unit: p.unit,
        quantity: p.quantity,
        course: p.line.course,
        held: p.line.hold,
        startAt: p.line.hold ? null : now,
      };
    });
    for (let i = 0; i < rows.length; i += ROWS_AT_ONCE) {
      await tx.insert(t.items).values(rows.slice(i, i + ROWS_AT_ONCE));
    }
    await printTickets(work, [...ticketOf.values()], {
      addedWith: new Map(
        fresh.map((l) => [l.lineId, l.added ?? { with: ticketId, offline: false }]),
      ),
      outletId: ticket.outletId ?? null,
    });
    return rows.slice(0, 1).map((r) => ({ orderId, ticketId: r.ticketId }));
  });
  return 'taken';
}

/** The party moved, or the order got its token. */
export async function renameOrder(work: Work, orderId: string, label: string): Promise<void> {
  const { tx, session, now } = work;
  const renamed = await tx
    .update(t.orders)
    .set({ label, updatedAt: now })
    .where(
      and(
        eq(t.orders.tenantId, session.tenantId),
        eq(t.orders.id, orderId),
        ne(t.orders.label, label),
      ),
    )
    .returning({ id: t.orders.id });
  if (renamed.length > 0) tellScreens(session, kitchenManifest, orderId);
}

/** Stops lines for good. One the kitchen never got is remembered, in case its ticket still comes. */
export async function cancelLines(
  work: Work,
  {
    orderId,
    lineIds,
    reason,
    outletId = null,
  }: {
    orderId: string;
    lineIds: readonly string[];
    reason: string;
    outletId?: string | null;
  },
): Promise<'cancelled' | 'id_used'> {
  const { tx, session, now, changeId } = work;
  const { tenantId } = session;
  await lockKitchen(tx, session);
  const known = await knownLines(work, lineIds);
  if (known.all.some((l) => l.orderId !== orderId)) return 'id_used';

  const unknown = lineIds.filter((id) => !known.made.has(id));
  if (unknown.length > 0) {
    await tx
      .insert(t.stoppedLines)
      .values(unknown.map((id) => ({ tenantId, id, orderId, reason, createdAt: now })))
      .onConflictDoNothing({ target: [t.stoppedLines.tenantId, t.stoppedLines.id] });
  }
  if (known.made.size === 0) return 'cancelled';

  await changing(work, [orderId], async () => {
    const stopped = await tx
      .update(t.items)
      .set({
        state: 'cancelled',
        cancelledFrom: sql`${t.items.state}`,
        cancelledAt: now,
        held: false,
        problemAt: null,
        problemNote: null,
      })
      .where(
        and(
          ofOrders(session, [orderId]),
          inArray(t.items.lineId, [...lineIds]),
          ne(t.items.state, 'cancelled'),
        ),
      )
      .returning();
    // Nothing is left to stop once it was served.
    const toStop = stopped.filter((i) => i.cancelledFrom !== 'served');
    if (toStop.length > 0) {
      const sent = await sendTickets(
        work,
        await loadStations(tx, session),
        { batchId: changeId, orderId, mark: 'cancelled', reason },
        toStop,
      );
      await printTickets(work, [...sent.values()], { outletId });
    }
    return stopped;
  });
  return 'cancelled';
}

type CourseAnswer =
  | { readonly lineIds: string[] }
  | { readonly refused: 'not_found' }
  | { readonly refused: 'already_started'; readonly lineIds: string[] };
const lineIdsOf = (items: readonly Item[]) => [...new Set(items.map((i) => i.lineId))];

/** Keeps a course back, or lets the kitchen start it. */
export async function setCourse(
  work: Work,
  { orderId, course, held }: { orderId: string; course: number; held: boolean },
): Promise<CourseAnswer> {
  const { tx, session, now, changeId } = work;
  await lockKitchen(tx, session);
  const found = await tx
    .select()
    .from(t.items)
    .where(and(ofOrders(session, [orderId]), eq(t.items.course, course)));
  const wanted = found.filter((i) => i.state !== 'cancelled');
  if ((held ? wanted : found).length === 0) return { refused: 'not_found' };
  if (held) {
    const started = wanted.filter((i) => i.state !== 'new');
    if (started.length > 0) return { refused: 'already_started', lineIds: lineIdsOf(started) };
  }
  const change = wanted.filter((i) => i.held !== held);
  if (change.length > 0) {
    await changing(work, [orderId], async () => {
      await tx
        .update(t.items)
        .set({ held, startAt: held ? null : now })
        .where(
          and(
            eq(t.items.tenantId, session.tenantId),
            inArray(
              t.items.id,
              change.map((i) => i.id),
            ),
          ),
        );
      // A screen shows it on the ticket itself. Paper and people have to be told.
      const stations = await loadStations(tx, session);
      const others = new Set(stations.filter((s) => s.slip || s.spoken).map((s) => s.id));
      const sent = await sendTickets(
        work,
        stations,
        { batchId: changeId, orderId, mark: held ? 'held' : 'released' },
        change.filter((i) => others.has(i.stationId)),
      );
      await printTickets(work, [...sent.values()]);
      return change;
    });
  }
  return { lineIds: lineIdsOf(held ? wanted : found) };
}

const FAR: Readonly<Record<OpenState, number>> = { new: 0, preparing: 1, ready: 2, served: 3 };

/** Sets a state and its times. Going back clears the times of the steps that are undone. */
async function setState(work: Work, itemIds: readonly string[], to: OpenState) {
  const { tx, session } = work;
  const now = sql`${work.now.toISOString()}::timestamptz`;
  // A device that was without internet may name a time before the ticket arrived here.
  const reached = sql`greatest(${now}, ${t.items.startAt})`;
  const at = (state: OpenState, column: typeof t.items.readyAt) =>
    FAR[to] < FAR[state]
      ? null
      : FAR[to] === FAR[state]
        ? sql`coalesce(${column}, ${reached})`
        : undefined;
  const times = {
    preparingAt: at('preparing', t.items.preparingAt),
    readyAt: at('ready', t.items.readyAt),
    servedAt: at('served', t.items.servedAt),
  };
  await tx
    .update(t.items)
    .set({
      state: to,
      held: false,
      startAt: sql`coalesce(${t.items.startAt}, ${now})`,
      ...Object.fromEntries(Object.entries(times).filter(([, v]) => v !== undefined)),
      ...(FAR[to] >= FAR.ready ? { problemAt: null, problemNote: null } : {}),
    })
    .where(and(eq(t.items.tenantId, session.tenantId), inArray(t.items.id, [...itemIds])));
}

async function findItems({ tx, session }: Work, itemIds: readonly string[]) {
  const found = await tx
    .select()
    .from(t.items)
    .where(and(eq(t.items.tenantId, session.tenantId), inArray(t.items.id, [...itemIds])));
  return found.length === itemIds.length ? found : undefined;
}

export type MoveAnswer =
  /** The orders of which something was served until now. */
  | { readonly recalled: string[] }
  | 'not_found'
  | { readonly refused: 'held' | 'station_gone'; readonly itemIds: string[] }
  | {
      readonly refused: 'moved_by_someone';
      readonly items: { readonly itemId: string; readonly state: ItemState }[];
    };

/** A cook's tap, for one item or a whole ticket. All of it is done, or nothing. */
export async function moveItems(
  work: Work,
  to: OpenState,
  asked: readonly { readonly itemId: string; readonly from: OpenState }[],
): Promise<MoveAnswer> {
  const found = await findItems(
    work,
    asked.map((a) => a.itemId),
  );
  if (found === undefined) return 'not_found';
  const from = new Map(asked.map((a) => [a.itemId, a.from]));
  // Two cooks who tap the same thing agree with each other.
  const stale = found.filter((i) => i.state !== to && i.state !== from.get(i.id));
  if (stale.length > 0) {
    return {
      refused: 'moved_by_someone',
      items: stale.map((i) => ({ itemId: i.id, state: i.state })),
    };
  }
  const change = found.filter((i) => i.state !== to);
  const held = change.filter((i) => i.held);
  if (held.length > 0) return { refused: 'held', itemIds: held.map((i) => i.id) };
  if (change.length === 0) return { recalled: [] };
  // Back on the board of a station that was removed since, nobody would see it.
  const recalled = change.filter((i) => i.state === 'served');
  if (recalled.length > 0) {
    const inUse = new Set((await loadStations(work.tx, work.session)).map((s) => s.id));
    const gone = recalled.filter((i) => !inUse.has(i.stationId));
    if (gone.length > 0) return { refused: 'station_gone', itemIds: gone.map((i) => i.id) };
  }
  const orderIds = [...new Set(recalled.map((i) => i.orderId))];
  // It changes the order as well, as messages from Orders do.
  if (orderIds.length > 0) await lockKitchen(work.tx, work.session);
  await changing(work, [...new Set(change.map((i) => i.orderId))], async () => {
    await setState(
      work,
      change.map((i) => i.id),
      to,
    );
    await recall(work, orderIds);
    return change;
  });
  return { recalled: orderIds };
}

/** An item as a device names it, which may have it from another device and not from the server. */
export interface NamedItem {
  readonly lineId: string;
  readonly part: number;
  readonly from: OpenState;
}

/** Which of these lines the kitchen has, or was told to stop before it got them. */
export async function hasLines(work: Work, lineIds: readonly string[]): Promise<boolean> {
  const known = new Set((await knownLines(work, lineIds)).all.map((l) => l.lineId));
  return lineIds.every((id) => known.has(id));
}

/**
 * What a cook tapped without internet, arriving late. Cooking only goes forward here: what is
 * further by now stays. A step back is only done from where the cook saw it, unless a manager says so.
 */
export async function moveFromDevice(
  work: Work,
  {
    orderId,
    to,
    items,
    ended,
  }: {
    orderId: string;
    to: OpenState;
    items: readonly NamedItem[];
    /** Lines that were handed over or cancelled, maybe before the kitchen ever got them. */
    ended: ReadonlySet<string>;
  },
  /** When a manager said yes to it. */
  acceptedAt: Date | undefined,
): Promise<
  { readonly refused: string } | { readonly cancelled: boolean; readonly recalled: boolean }
> {
  const { tx, session } = work;
  await lockKitchen(tx, session);
  const lineIds = [...new Set(items.map((i) => i.lineId))];
  const { made, all } = await knownLines(work, lineIds);
  if (all.some((l) => l.orderId !== orderId)) return { refused: 'id_used' };
  const found = await tx
    .select()
    .from(t.items)
    .where(and(ofOrders(session, [orderId]), inArray(t.items.lineId, lineIds)));

  const change: Item[] = [];
  let cancelled = false;
  for (const { lineId, part, from } of items) {
    const item = found.find((i) => i.lineId === lineId && i.part === part);
    if (item === undefined) {
      if (made.has(lineId)) return { refused: 'missing_record' };
      if (all.some((l) => l.lineId === lineId)) cancelled = true;
      else if (!ended.has(lineId)) return { refused: 'missing_record' };
      continue;
    }
    const { state } = item;
    const forward = FAR[to] > FAR[from];
    // Food was made, or carried out, that nobody wants any more.
    if (state === 'cancelled') cancelled ||= forward;
    else if (forward ? FAR[state] < FAR[to] : FAR[state] > FAR[to]) {
      if (!forward && state !== from && acceptedAt === undefined)
        return { refused: 'moved_by_someone' };
      change.push(item);
    }
  }
  const recalled = change.some((i) => i.state === 'served');
  if (recalled) {
    // Back on the board of a station that was removed since, nobody would see it.
    const inUse = new Set((await loadStations(tx, session)).map((s) => s.id));
    if (change.some((i) => !inUse.has(i.stationId))) return { refused: 'station_gone' };
  }
  if (change.length > 0) {
    await changing(work, [orderId], async () => {
      await setState(
        work,
        change.map((i) => i.id),
        to,
      );
      if (recalled) await recall(work, [orderId], acceptedAt);
      return change;
    });
  }
  return { cancelled, recalled };
}

/** Somebody said it aloud in the kitchen. What was told already, or need not be, stays as it is. */
export async function toldFromDevice(
  { tx, session, now, staffId }: Work,
  orderId: string,
  told: { readonly ticketIds: readonly string[]; readonly lineIds: readonly string[] },
): Promise<void> {
  const { tenantId } = session;
  const waiting = await tx
    .select({ id: t.tickets.id, mark: t.tickets.mark, itemIds: t.tickets.itemIds })
    .from(t.tickets)
    .where(
      and(
        eq(t.tickets.tenantId, tenantId),
        eq(t.tickets.orderId, orderId),
        eq(t.tickets.toTell, true),
        isNull(t.tickets.toldAt),
      ),
    );
  const items = await tx
    .select({ id: t.items.id })
    .from(t.items)
    .where(and(ofOrders(session, [orderId]), inArray(t.items.lineId, [...told.lineIds])));
  const said = new Set(items.map((i) => i.id));
  const ids = waiting
    .filter(
      (k) =>
        told.ticketIds.includes(k.id) ||
        // Not a cancellation or a hold of the same lines: that is news of its own.
        ((k.mark === 'new' || k.mark === 'added') && k.itemIds.every((id) => said.has(id))),
    )
    .map((k) => k.id);
  if (ids.length === 0) return;
  await tx
    .update(t.tickets)
    .set({ toldAt: now, toldBy: staffId })
    .where(and(eq(t.tickets.tenantId, tenantId), inArray(t.tickets.id, ids)));
  tellScreens(session, kitchenManifest, orderId);
}

export interface TypedTicket {
  readonly id: string;
  /** A device that had no internet made it, and may have printed it. */
  readonly offline?: boolean;
  readonly to:
    { readonly label: string } | { readonly practice: true } | { readonly orderId: string };
  readonly note: string | null;
  readonly lines: readonly Pick<
    NewLine,
    'lineId' | 'name' | 'amount' | 'note' | 'stationId' | 'course' | 'hold'
  >[];
}

/** A ticket that staff typed: a new order, or more for one that was typed here before. */
export async function typeTicket(
  work: Work,
  { id, offline = false, to, note, lines }: TypedTicket,
): Promise<
  { readonly orderId: string } | { readonly refused: 'not_found' | 'not_typed_here' | 'id_used' }
> {
  const { tx, session } = work;
  const orderId = 'orderId' in to ? to.orderId : id;
  const [order] = await tx
    .select()
    .from(t.orders)
    .where(and(eq(t.orders.tenantId, session.tenantId), eq(t.orders.id, orderId)));
  if ('orderId' in to) {
    if (order === undefined) return { refused: 'not_found' };
    if (!order.typed) return { refused: 'not_typed_here' };
  } else if (order !== undefined) return { refused: 'id_used' };
  const practice = 'practice' in to || order?.practice === true;
  const label = 'label' in to ? to.label : practice ? 'Practice' : order?.label;
  if (label === undefined) return { refused: 'not_found' };
  const taken = await takeTicket(work, {
    ticketId: id,
    orderId,
    label,
    typed: true,
    practice,
    note,
    lines: lines.map((l) => ({
      ...l,
      itemId: null,
      categoryId: null,
      variantName: null,
      added: { with: id, offline },
    })),
  });
  return taken === 'id_used' ? { refused: 'id_used' } : { orderId };
}

/**
 * The order was handed over at `at`, so nothing of it is still to be made. Whatever a cook took back
 * after that stays on the board, however often and late the message comes.
 */
export async function serveOrder(work: Work, orderId: string, at: Date | undefined): Promise<void> {
  await lockKitchen(work.tx, work.session);
  const [order] = await work.tx
    .select({ recalledAt: t.orders.recalledAt })
    .from(t.orders)
    .where(and(eq(t.orders.tenantId, work.session.tenantId), eq(t.orders.id, orderId)));
  if (order === undefined) return;
  if (order.recalledAt !== null && (at === undefined || at <= order.recalledAt)) return;
  await changing(work, [orderId], async () => {
    const left = await work.tx
      .select()
      .from(t.items)
      .where(
        and(
          ofOrders(work.session, [orderId]),
          inArray(t.items.state, ['new', 'preparing', 'ready']),
        ),
      );
    if (left.length > 0) {
      await setState(
        work,
        left.map((i) => i.id),
        'served',
      );
    }
    return left;
  });
}

/** Changes something else about items that are still being worked on. */
export async function editItems(
  work: Work,
  itemIds: readonly string[],
  set: Partial<Pick<Item, 'problemAt' | 'problemNote'>> | { addMinutes: number; most: number },
): Promise<'saved' | 'not_found' | { readonly refused: 'finished'; readonly itemIds: string[] }> {
  const found = await findItems(work, itemIds);
  if (found === undefined) return 'not_found';
  const finished = found.filter((i) => i.state === 'served' || i.state === 'cancelled');
  if (finished.length > 0) return { refused: 'finished', itemIds: finished.map((i) => i.id) };
  await changing(work, [...new Set(found.map((i) => i.orderId))], async () => {
    await work.tx
      .update(t.items)
      .set(
        'addMinutes' in set
          ? { extraMinutes: sql`least(${t.items.extraMinutes} + ${set.addMinutes}, ${set.most})` }
          : set,
      )
      .where(and(eq(t.items.tenantId, work.session.tenantId), inArray(t.items.id, [...itemIds])));
    return found;
  });
  return 'saved';
}

/** How many tickets are still open at a station. */
export async function openTicketsAt(tx: Tx, { tenantId }: TenantSession, stationId: string) {
  return tx.$count(
    t.tickets,
    and(
      eq(t.tickets.tenantId, tenantId),
      eq(t.tickets.stationId, stationId),
      isNull(t.tickets.doneAt),
    ),
  );
}
