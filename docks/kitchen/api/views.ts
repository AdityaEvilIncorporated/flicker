import type { TenantSession, Tx } from '@flicker/db';
import { toPage, type PageInput } from '@flicker/dock-sdk';
import type { CallAnswer, ItemState, kitchenCalls } from '@flicker/schemas';
import { AppError } from '@flicker/station';
import {
  and,
  asc,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  notExists,
  or,
  sql,
  type SQL,
} from 'drizzle-orm';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';
import * as t from '../db/schema';
import { loadStations } from './store';

const MINUTE = 60_000;
const iso = (at: Date | null) => at?.toISOString() ?? null;
type TicketRow = typeof t.tickets.$inferSelect;

/** Tickets as screens and slips show them. Late is worked out here, from the station's target now. */
async function describe(tx: Tx, session: TenantSession, rows: readonly TicketRow[], now: Date) {
  if (rows.length === 0) return [];
  const { tenantId } = session;
  const found = await tx
    .select({ item: t.items, number: t.tickets.number })
    .from(t.items)
    .innerJoin(
      t.tickets,
      and(eq(t.tickets.tenantId, t.items.tenantId), eq(t.tickets.id, t.items.ticketId)),
    )
    .where(
      and(
        eq(t.items.tenantId, tenantId),
        sql`${t.items.id} = ANY (${sql.param([...new Set(rows.flatMap((r) => r.itemIds))])}::uuid[])`,
      ),
    );
  const items = new Map(found.map((f) => [f.item.id, f]));
  const orders = await tx
    .select()
    .from(t.orders)
    .where(
      and(
        eq(t.orders.tenantId, tenantId),
        inArray(t.orders.id, [...new Set(rows.map((r) => r.orderId))]),
      ),
    );
  // Also stations that were removed since, for old tickets.
  const stations = await tx
    .select({ id: t.stations.id, name: t.stations.name, target: t.stations.targetMinutes })
    .from(t.stations)
    .where(
      and(
        eq(t.stations.tenantId, tenantId),
        inArray(t.stations.id, [...new Set(rows.map((r) => r.stationId))]),
      ),
    );

  return rows.map((row) => {
    const order = orders.find((o) => o.id === row.orderId);
    const station = stations.find((s) => s.id === row.stationId);
    if (order === undefined || station === undefined) throw new Error('A ticket lost its order');
    return {
      ticketId: row.id,
      /** The parts of one message to several stations share these two. */
      batchId: row.batchId,
      number: row.number,
      mark: row.mark,
      orderId: row.orderId,
      label: order.label,
      /** Lines of other orders are cancelled where the order was taken. */
      typedHere: order.typed,
      /** Made to try things out. Its number is 0. */
      practice: order.practice,
      stationId: row.stationId,
      stationName: station.name,
      note: row.note,
      reason: row.reason,
      sentAt: row.createdAt.toISOString(),
      toTell: row.toTell && row.toldAt === null,
      /** Why it is said aloud although the station has slips. */
      slipProblem: row.slipProblem,
      toldAt: iso(row.toldAt),
      doneAt: iso(row.doneAt),
      items: row.itemIds.map((itemId) => {
        const entry = items.get(itemId);
        if (entry === undefined) throw new Error('A ticket lost an item');
        const i = entry.item;
        const dueAt =
          i.startAt === null
            ? null
            : new Date(i.startAt.getTime() + (station.target + i.extraMinutes) * MINUTE);
        const cooking = i.state === 'new' || i.state === 'preparing';
        return {
          itemId: i.id,
          lineId: i.lineId,
          /** 0, or the place of the part in its combo from 1. */
          part: i.part,
          /** The ticket it first came on, which a cancellation points back to. */
          number: entry.number,
          name: i.name,
          variantName: i.variantName,
          comboName: i.comboName,
          choices: i.choices,
          note: i.note,
          unit: i.unit,
          quantity: i.quantity,
          course: i.course,
          held: i.held,
          state: i.state,
          cancelledFrom: i.cancelledFrom,
          menuItemId: i.menuItemId,
          startAt: iso(i.startAt),
          readyAt: iso(i.readyAt),
          dueAt: cooking ? iso(dueAt) : null,
          late: cooking && dueAt !== null && dueAt < now,
          problem: i.problemAt === null ? null : { at: iso(i.problemAt), note: i.problemNote },
        };
      }),
    };
  });
}
export type TicketView = Awaited<ReturnType<typeof describe>>[number];

const open = isNull(t.tickets.doneAt);
/** Told once it no longer matters is no help, so what is finished drops out by itself. */
const untold = and(
  eq(t.tickets.toTell, true),
  isNull(t.tickets.toldAt),
  or(open, inArray(t.tickets.mark, ['cancelled', 'held', 'released'])),
);

/** Oldest first, so that what waits longest is at the top. */
async function page(
  tx: Tx,
  session: TenantSession,
  where: SQL | undefined,
  { after, limit }: PageInput,
  now: Date,
) {
  const matches = and(eq(t.tickets.tenantId, session.tenantId), where);
  let later: SQL | undefined;
  if (after !== undefined) {
    // Also when it was finished meanwhile: only its place in the list matters.
    const [last] = await tx
      .select({ at: sql<string>`${t.tickets.createdAt}::text` })
      .from(t.tickets)
      .where(and(eq(t.tickets.tenantId, session.tenantId), eq(t.tickets.id, after)));
    if (last === undefined) throw new AppError('NOT_FOUND');
    later = sql`(${t.tickets.createdAt}, ${t.tickets.id}) > (${last.at}::timestamptz, ${after}::uuid)`;
  }
  const found = await tx
    .select()
    .from(t.tickets)
    .where(and(matches, later))
    .orderBy(asc(t.tickets.createdAt), asc(t.tickets.id))
    .limit(limit + 1);
  const { rows, next } = toPage(found, limit);
  return {
    now: now.toISOString(),
    tickets: await describe(tx, session, rows, now),
    total: await tx.$count(t.tickets, matches),
    next,
  };
}

/**
 * What the kitchen has to do: open tickets, and cancellations nobody has seen yet. Without a station
 * it is all of those with a screen. `stations` says how much waits at each, so none is forgotten.
 */
export async function readBoard(
  tx: Tx,
  session: TenantSession,
  input: PageInput & { station?: string | undefined },
  now: Date,
) {
  const stations = await loadStations(tx, session);
  if (input.station !== undefined && !stations.some((s) => s.id === input.station)) {
    throw new AppError('NOT_FOUND');
  }
  const shown =
    input.station !== undefined
      ? [input.station]
      : stations.filter((s) => s.screen).map((s) => s.id);
  const counts = await tx
    .select({ id: t.tickets.stationId, count: sql<number>`count(*)::int` })
    .from(t.tickets)
    .where(and(eq(t.tickets.tenantId, session.tenantId), open))
    .groupBy(t.tickets.stationId);
  const here = shown.length === 0 ? sql`false` : inArray(t.tickets.stationId, shown);
  return {
    ...(await page(tx, session, and(open, here), input, now)),
    stations: stations.map((s) => ({
      ...s,
      openTickets: counts.find((c) => c.id === s.id)?.count ?? 0,
    })),
  };
}

/**
 * The same board for a locked screen, which anyone near it can read. Each field is named here, so that
 * one added to the board later is not shown there by accident.
 */
export async function readLockedBoard(...args: Parameters<typeof readBoard>) {
  const { now, total, next, tickets, stations } = await readBoard(...args);
  return {
    now,
    total,
    next,
    stations: stations.map(({ id, name, screen, main, openTickets }) => ({
      id,
      name,
      screen,
      main,
      openTickets,
    })),
    tickets: tickets.map((k) => ({
      ticketId: k.ticketId,
      number: k.number,
      practice: k.practice,
      mark: k.mark,
      orderId: k.orderId,
      label: k.label,
      stationId: k.stationId,
      stationName: k.stationName,
      note: k.note,
      reason: k.reason,
      sentAt: k.sentAt,
      items: k.items.map((i) => ({
        itemId: i.itemId,
        lineId: i.lineId,
        part: i.part,
        number: i.number,
        name: i.name,
        variantName: i.variantName,
        comboName: i.comboName,
        choices: i.choices.map(({ name }) => ({ name })),
        note: i.note,
        unit: i.unit,
        quantity: i.quantity,
        course: i.course,
        held: i.held,
        state: i.state,
        dueAt: i.dueAt,
        problem: i.problem && { at: i.problem.at, note: i.problem.note },
      })),
    })),
  };
}

/** What a waiter still has to say aloud. */
export const readToTell = (tx: Tx, session: TenantSession, input: PageInput, now: Date) =>
  page(tx, session, untold, input, now);

/** Finished tickets, the latest first, with today's figures. */
export async function readDone(
  tx: Tx,
  session: TenantSession,
  { after, limit }: PageInput,
  now: Date,
) {
  const mine = eq(t.tickets.tenantId, session.tenantId);
  const done = and(mine, isNotNull(t.tickets.doneAt), inArray(t.tickets.mark, ['new', 'added']));
  let earlier: SQL | undefined;
  if (after !== undefined) {
    const [last] = await tx
      .select({ at: sql<string | null>`${t.tickets.doneAt}::text` })
      .from(t.tickets)
      .where(and(mine, eq(t.tickets.id, after)));
    // Put back on the board meanwhile: the screen starts from the top again.
    if (last === undefined || last.at === null) throw new AppError('NOT_FOUND');
    earlier = sql`(${t.tickets.doneAt}, ${t.tickets.id}) < (${last.at}::timestamptz, ${after}::uuid)`;
  }
  const found = await tx
    .select()
    .from(t.tickets)
    .where(and(done, earlier))
    .orderBy(desc(t.tickets.doneAt), desc(t.tickets.id))
    .limit(limit + 1);
  const { rows, next } = toPage(found, limit);
  const real = (orderId: AnyPgColumn) =>
    notExists(
      tx
        .select({ id: t.orders.id })
        .from(t.orders)
        .where(
          and(
            eq(t.orders.tenantId, session.tenantId),
            eq(t.orders.id, orderId),
            eq(t.orders.practice, true),
          ),
        ),
    );
  const today = sql`date_trunc('day', ${now.toISOString()}::timestamptz, 'Asia/Kolkata')`;
  const [cooked] = await tx
    .select({
      seconds: sql<number | null>`
        round(avg(extract(epoch FROM ${t.items.readyAt} - ${t.items.startAt})))::int`,
    })
    .from(t.items)
    .where(
      and(
        eq(t.items.tenantId, session.tenantId),
        sql`${t.items.readyAt} >= ${today}`,
        sql`${t.items.readyAt} > ${t.items.startAt}`,
        real(t.items.orderId),
      ),
    );
  return {
    tickets: await describe(tx, session, rows, now),
    total: await tx.$count(t.tickets, done),
    next,
    today: {
      done: await tx.$count(
        t.tickets,
        and(done, sql`${t.tickets.doneAt} >= ${today}`, real(t.tickets.orderId)),
      ),
      averageSeconds: cooked?.seconds ?? null,
    },
  };
}

/** Everything the kitchen was sent about one order, in the order it was sent. */
export async function readOrder(tx: Tx, session: TenantSession, orderId: string, now: Date) {
  const mine = and(eq(t.tickets.tenantId, session.tenantId), eq(t.tickets.orderId, orderId));
  const rows = await tx
    .select()
    .from(t.tickets)
    .where(mine)
    .orderBy(asc(t.tickets.createdAt), asc(t.tickets.number), asc(t.tickets.id));
  if (rows.length === 0) throw new AppError('NOT_FOUND');
  return { orderId, tickets: await describe(tx, session, rows, now) };
}

/** Slips that nobody prints: those that Printing did not take. The oldest first. */
export async function readSlips(
  tx: Tx,
  session: TenantSession,
  { after, limit }: PageInput,
  now: Date,
) {
  const mine = eq(t.slips.tenantId, session.tenantId);
  const waiting = and(mine, isNull(t.slips.printedAt), isNull(t.slips.handedAt));
  let later: SQL | undefined;
  if (after !== undefined) {
    const [last] = await tx
      .select({ at: sql<string>`${t.slips.createdAt}::text` })
      .from(t.slips)
      .where(and(mine, eq(t.slips.id, after)));
    if (last === undefined) throw new AppError('NOT_FOUND');
    later = sql`(${t.slips.createdAt}, ${t.slips.id}) > (${last.at}::timestamptz, ${after}::uuid)`;
  }
  const found = await tx
    .select()
    .from(t.slips)
    .where(and(waiting, later))
    .orderBy(asc(t.slips.createdAt), asc(t.slips.id))
    .limit(limit + 1);
  const { rows, next } = toPage(found, limit);
  const tickets =
    rows.length === 0
      ? []
      : await tx
          .select()
          .from(t.tickets)
          .where(
            and(
              eq(t.tickets.tenantId, session.tenantId),
              inArray(t.tickets.id, [...new Set(rows.map((r) => r.ticketId))]),
            ),
          );
  const shown = new Map(
    (await describe(tx, session, tickets, now)).map((view) => [view.ticketId, view]),
  );
  return {
    slips: rows.map((r) => ({ slipId: r.id, copy: r.copy, ticket: shown.get(r.ticketId) })),
    total: await tx.$count(t.slips, waiting),
    next,
  };
}

const FROM_SLOWEST: readonly ItemState[] = ['new', 'preparing', 'ready', 'served', 'cancelled'];

/** For other docks: one state for each line. A combo is as far as its slowest part. */
export async function readItemStates(
  tx: Tx,
  { tenantId }: TenantSession,
  orderIds: readonly string[],
): Promise<CallAnswer<typeof kitchenCalls.readItemStates>> {
  const wanted = [...orderIds];
  const parts = await tx
    .select({
      orderId: t.items.orderId,
      lineId: t.items.lineId,
      state: t.items.state,
      held: t.items.held,
    })
    .from(t.items)
    .where(and(eq(t.items.tenantId, tenantId), inArray(t.items.orderId, wanted)))
    .orderBy(asc(t.items.lineId), asc(t.items.part));
  const stopped = await tx
    .select({ orderId: t.stoppedLines.orderId, lineId: t.stoppedLines.id })
    .from(t.stoppedLines)
    .where(and(eq(t.stoppedLines.tenantId, tenantId), inArray(t.stoppedLines.orderId, wanted)));

  const lines = new Map<string, (typeof parts)[number]>();
  for (const part of parts) {
    const line = lines.get(part.lineId);
    if (line === undefined) lines.set(part.lineId, { ...part });
    else {
      line.held ||= part.held;
      if (FROM_SLOWEST.indexOf(part.state) < FROM_SLOWEST.indexOf(line.state)) {
        line.state = part.state;
      }
    }
  }
  const never = stopped.map((l) => ({ ...l, state: 'cancelled' as const, held: false }));
  return { ok: true, value: { items: [...lines.values(), ...never] } };
}

/** Open tickets for the question before the dock is switched off, newest first. */
export async function readOpenItems(tx: Tx, { tenantId }: TenantSession) {
  const mine = and(
    eq(t.tickets.tenantId, tenantId),
    open,
    inArray(t.tickets.mark, ['new', 'added']),
  );
  const rows = await tx
    .select({
      id: t.tickets.id,
      number: t.tickets.number,
      label: t.orders.label,
      practice: t.orders.practice,
    })
    .from(t.tickets)
    .innerJoin(
      t.orders,
      and(eq(t.orders.tenantId, t.tickets.tenantId), eq(t.orders.id, t.tickets.orderId)),
    )
    .where(mine)
    .orderBy(desc(t.tickets.createdAt), desc(t.tickets.id))
    .limit(50);
  return {
    items: rows.map((r) => ({
      kind: 'ticket',
      id: r.id,
      label: r.practice ? 'Practice ticket' : `${r.label}, ticket ${r.number}`,
    })),
    total: await tx.$count(t.tickets, mine),
  };
}
