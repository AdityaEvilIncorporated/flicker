import { data, type TenantSession, type Tx } from '@flicker/db';
import {
  isOpenOrder,
  type GuestQuestion,
  type OrderLine,
  type OrderLineView,
  type OrderPlace,
  type OrderView,
  type QrCalls,
} from '@flicker/schemas';
import { and, asc, eq, getTableColumns, inArray, isNull, max, type SQL } from 'drizzle-orm';
import * as t from '../db/schema';
import type { PaidMethod } from '../offline-bodies';
import { FINISHED, formatNumber, isPaid, paidPaise } from './rules';

/** Why nothing was saved. Throwing undoes the transaction. */
export type Refusal = { readonly reason: string } & Readonly<Record<string, unknown>>;
export class Refused extends Error {
  readonly refusal: Refusal;
  constructor(refusal: Refusal) {
    super('The change was refused');
    this.name = 'Refused';
    this.refusal = refusal;
  }
}
export function refuse(reason: string, details: Readonly<Record<string, unknown>> = {}): never {
  throw new Refused({ reason, ...details });
}

type Row = typeof t.orders.$inferSelect;

export interface Order {
  readonly row: Row;
  /** When somebody last said that it was served or collected, while it is. */
  readonly handedOverAt: Date | null;
  /** Of the device that took it. */
  readonly outletId: string | null;
  readonly place: OrderPlace | null;
  readonly lines: readonly OrderLineView[];
  /** The lines it began with. */
  readonly firstLines: readonly OrderLineView[];
  readonly totalPaise: number;
  readonly marks: readonly {
    readonly id: string;
    readonly amountPaise: number;
    readonly method: PaidMethod | null;
  }[];
}

function toLine(row: typeof t.lines.$inferSelect): OrderLine {
  return {
    lineId: row.id,
    itemId: row.itemId,
    categoryId: row.categoryId,
    name: row.name,
    variantName: row.variantName,
    choices: row.choices,
    parts: row.parts,
    amount:
      row.unit === 'piece'
        ? { unit: 'piece', count: row.quantity }
        : { unit: 'gram', grams: row.quantity },
    unitPaise: row.unitPaise,
    linePaise: row.linePaise,
    taxClass: row.taxClass,
    note: row.note,
    course: row.course,
    hold: row.hold,
  };
}

function toPlace(row: Row): OrderPlace | null {
  const { placeKind, placeId, placeName, sittingId } = row;
  if (placeKind === null || placeId === null || placeName === null || sittingId === null) {
    return null;
  }
  return { kind: placeKind, placeId, name: placeName, sittingId };
}

/** Whole orders, in the order of `rows`. */
export async function withContents(
  tx: Tx,
  { tenantId }: TenantSession,
  rows: readonly Row[],
): Promise<Order[]> {
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.id);
  const found = await tx
    .select({
      line: t.lines,
      reason: t.cancelledLines.reason,
      cancelledAt: t.cancelledLines.cancelledAt,
    })
    .from(t.lines)
    .leftJoin(
      t.cancelledLines,
      and(eq(t.cancelledLines.tenantId, t.lines.tenantId), eq(t.cancelledLines.lineId, t.lines.id)),
    )
    .where(and(eq(t.lines.tenantId, tenantId), inArray(t.lines.orderId, ids)))
    .orderBy(asc(t.lines.position));
  const marks = await tx
    .select(getTableColumns(t.paidMarks))
    .from(t.paidMarks)
    .leftJoin(
      t.undoneMarks,
      and(
        eq(t.undoneMarks.tenantId, t.paidMarks.tenantId),
        eq(t.undoneMarks.markId, t.paidMarks.id),
      ),
    )
    .where(
      and(
        eq(t.paidMarks.tenantId, tenantId),
        inArray(t.paidMarks.orderId, ids),
        isNull(t.undoneMarks.id),
      ),
    )
    .orderBy(asc(t.paidMarks.createdAt), asc(t.paidMarks.id));

  const over = rows.filter((r) => r.stage === 'served' || r.stage === 'collected');
  const handedOver =
    over.length === 0
      ? []
      : await tx
          .select({ orderId: t.stages.orderId, at: max(t.stages.reachedAt) })
          .from(t.stages)
          .where(
            and(
              eq(t.stages.tenantId, tenantId),
              inArray(
                t.stages.orderId,
                over.map((r) => r.id),
              ),
              inArray(t.stages.stage, ['served', 'collected']),
            ),
          )
          .groupBy(t.stages.orderId);
  const handedOverAt = new Map(handedOver.map((h) => [h.orderId, h.at]));

  const linesOf = Map.groupBy(found, (f) => f.line.orderId);
  const marksOf = Map.groupBy(marks, (m) => m.orderId);
  const deviceIds = [...new Set(rows.flatMap((r) => r.deviceId ?? []))];
  const { devices } = data;
  const places =
    deviceIds.length === 0
      ? []
      : await tx
          .select({ id: devices.id, outletId: devices.outletId })
          .from(devices)
          .where(and(eq(devices.tenantId, tenantId), inArray(devices.id, deviceIds)));
  const outletOf = new Map(places.map((d) => [d.id, d.outletId]));
  return rows.map((row) => {
    const all = (linesOf.get(row.id) ?? []).map(({ line, reason, cancelledAt }) => ({
      isFirst: line.addedWith === row.id,
      view: {
        ...toLine(line),
        cancelled:
          reason === null || cancelledAt === null
            ? null
            : { at: cancelledAt.toISOString(), reason },
        added: {
          with: line.addedWith,
          offline: line.madeOffline,
          at: line.addedAt.toISOString(),
        },
      },
    }));
    const lines = all.map((l) => l.view);
    return {
      row,
      handedOverAt: handedOverAt.get(row.id) ?? null,
      outletId: outletOf.get(row.deviceId ?? '') ?? null,
      place: toPlace(row),
      lines,
      firstLines: all.filter((l) => l.isFirst).map((l) => l.view),
      totalPaise: lines.reduce((sum, l) => sum + (l.cancelled === null ? l.linePaise : 0), 0),
      marks: (marksOf.get(row.id) ?? []).map(({ id, amountPaise, method }) => ({
        id,
        amountPaise,
        method,
      })),
    };
  });
}

export async function findOrders(tx: Tx, session: TenantSession, which: SQL): Promise<Order[]> {
  const rows = await tx
    .select()
    .from(t.orders)
    .where(and(eq(t.orders.tenantId, session.tenantId), which))
    .orderBy(asc(t.orders.createdAt), asc(t.orders.id));
  return withContents(tx, session, rows);
}

export async function findOrder(
  tx: Tx,
  session: TenantSession,
  id: string,
): Promise<Order | undefined> {
  return (await findOrders(tx, session, eq(t.orders.id, id)))[0];
}

/** Changes to one order take turns from here on. Lock its sitting first, if that is needed. */
export async function lockOrder(tx: Tx, session: TenantSession, id: string): Promise<Order> {
  const [row] = await tx
    .select()
    .from(t.orders)
    .where(and(eq(t.orders.tenantId, session.tenantId), eq(t.orders.id, id)))
    .for('update');
  if (row === undefined) refuse('not_found');
  // Read after the lock, so that everything saved by whoever had it before is seen.
  const [order] = await withContents(tx, session, [row]);
  if (order === undefined) refuse('not_found');
  return order;
}

/** What other docks see. */
export function toView(order: Order): OrderView {
  const { row } = order;
  return {
    orderId: row.id,
    channel: row.channel,
    place: order.place,
    stage: row.stage,
    token: tokenOf(row),
    markedPaid: isPaid(order),
    note: row.note,
    placedAt: row.placedAt.toISOString(),
    ...(order.handedOverAt === null ? {} : { handedOverAt: order.handedOverAt.toISOString() }),
    begunAt: new Date(
      Math.min(...[row.begunAt ?? row.placedAt, row.createdAt, row.placedAt].map(Number)),
    ).toISOString(),
    practice: row.practice,
    outletId: order.outletId,
    lines: [...order.lines],
    totalPaise: order.totalPaise,
  };
}

export function tokenOf(row: Pick<Row, 'number' | 'numberLetter'>): string | null {
  if (row.number === null || row.numberLetter === null) return null;
  return formatNumber({ letter: row.numberLetter, number: row.number });
}

export const isOpen = (order: Order): boolean =>
  isOpenOrder({ stage: order.row.stage, markedPaid: isPaid(order) });

const kindOf = (row: Row) => {
  if (row.sittingId !== null) return 'table';
  if (row.phoned) return 'phone';
  return row.channel === 'dine_in' ? 'counter' : row.channel;
};

/** What this dock's own screens see. */
export function toStaffView(order: Order) {
  const { row } = order;
  return {
    ...toView(order),
    practice: row.practice,
    kind: kindOf(row),
    tokenDay: row.numberDay,
    /** Made without internet, and the same token was already in use. */
    tokenDoubtful: row.numberDoubtful,
    payFirst: row.payFirst,
    /** More than the total if something was cancelled after paying. */
    markedPaidPaise: paidPaise(order),
    /** How the money came, as far as staff said. */
    paidMethods: [...new Set(order.marks.flatMap((m) => m.method ?? []))],
    customerId: row.customerId,
    pickupAt: row.pickupAt?.toISOString() ?? null,
    remindAt: row.remindAt?.toISOString() ?? null,
    source: row.source,
    madeOffline: row.madeOffline,
    staffId: row.staffId,
    createdAt: row.createdAt.toISOString(),
    closedAt: row.closedAt?.toISOString() ?? null,
  };
}

/** Only for an order that came by QR: what its guests have to say yes to. */
export interface Guests {
  /**
   * Whether a dish that is added now waits for them. Not while QR ordering is off. Once they have paid,
   * such an order takes no more.
   */
  readonly asks: boolean;
  /** Not on the order, the bill or in the kitchen. */
  readonly waiting: readonly GuestQuestion[];
  /** What they said no to last, unless they were asked something since. */
  readonly declined: GuestQuestion | null;
}

/** The same, with what waits for the guests of each. One lookup for all of them. */
export async function toStaffViews(
  orders: readonly Order[],
  qr: Pick<QrCalls, 'readQuestions'>,
  qrIsOn: boolean,
) {
  const live = orders.filter(
    (o) =>
      o.place !== null &&
      o.row.closedAt === null &&
      o.row.stage !== 'draft' &&
      !FINISHED.has(o.row.stage),
  );
  const read =
    live.length === 0 ? undefined : await qr.readQuestions({ orderIds: live.map((o) => o.row.id) });
  const found = new Map(
    read?.ok === true ? read.value.orders.map((o) => [o.orderId, o.questions]) : [],
  );
  return orders.map((order) => {
    const questions = found.get(order.row.id);
    const last = questions?.at(-1);
    const guests: Guests | null =
      questions === undefined
        ? null
        : {
            asks: qrIsOn,
            waiting: questions.filter((q) => q.status === 'waiting'),
            declined: last?.status === 'declined' && !isPaid(order) ? last : null,
          };
    return { ...toStaffView(order), guests };
  });
}
export type StaffView = Awaited<ReturnType<typeof toStaffViews>>[number];

export async function hasEnded(
  tx: Tx,
  { tenantId }: TenantSession,
  sittingId: string,
): Promise<boolean> {
  const rows = await tx
    .select({ id: t.endedSittings.id })
    .from(t.endedSittings)
    .where(and(eq(t.endedSittings.tenantId, tenantId), eq(t.endedSittings.id, sittingId)));
  return rows.length > 0;
}
