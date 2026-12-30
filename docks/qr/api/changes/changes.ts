import type { TenantSession, Tx } from '@flicker/db';
import {
  kitchenCalls,
  MAX_LINES,
  menuCalls,
  ordersCalls,
  toTicketLine,
  type ChosenItem,
  type OrderLine,
} from '@flicker/schemas';
import { AppError } from '@flicker/station';
import type { CallDock } from '@flicker/station/events';
import { and, eq, inArray } from 'drizzle-orm';
import {
  dkQrOrderChanges,
  dkQrOrderLines,
  dkQrOrders,
  type QrChangeKind,
  type QrAskedLine,
  type QrChangeLine,
  type QrHistoryActorKind,
} from '../../db/schema';
import {
  appendHistory,
  DockConflictError,
  ItemsRefusedError,
  loadOrderLines,
  MenuUnavailableError,
  pricedToOrderLine,
  sameJson,
  type OrderLineRow,
  type OrderRow,
} from '../common';
import { isSittingEnded } from '../places';
import {
  askNext,
  findWaitingChange,
  isPending,
  setDecided,
  tellQuestion,
  toOrderLine,
  type ChangeRow,
} from './store';

/** The stages in which nothing more can go on an order. */
export const FINISHED: ReadonlySet<string> = new Set(['served', 'collected', 'cancelled']);

/** A line id belongs to one order for good, and a removed line does not come back under its id. */
async function assertLineIdsFree(
  tx: Tx,
  session: TenantSession,
  order: OrderRow,
  kind: QrChangeKind,
  lineIds: readonly string[],
): Promise<void> {
  const l = dkQrOrderLines;
  const known = await tx
    .select({ orderId: l.orderId, cancelledAt: l.cancelledAt })
    .from(l)
    .where(and(eq(l.tenantId, session.tenantId), inArray(l.id, [...lineIds])));
  for (const line of known) {
    if (kind === 'add' || line.orderId !== order.id || line.cancelledAt !== null) {
      throw new DockConflictError('id_used', 'This line id is already used');
    }
  }
}

/** What was picked in this dock is always from the menu. */
const ownLines = (change: ChangeRow) => change.lines as QrChangeLine[];

async function price(callDock: CallDock, order: OrderRow, lines: readonly QrChangeLine[]) {
  return priceChosen(
    callDock,
    order,
    lines.map((line) => ({
      lineId: line.lineId,
      itemId: line.itemId,
      variantId: line.variantId,
      choices: line.chosenChoices.map((c) => ({ ...c })),
      amount: line.amount,
      note: line.note,
    })),
    lines.map(({ lineId, linePaise, taxClass }) => ({ lineId, linePaise, taxClass })),
  );
}

async function priceChosen(
  callDock: CallDock,
  order: OrderRow,
  items: ChosenItem[],
  agreed: { lineId: string; linePaise: number; taxClass: string }[],
) {
  const answer = await callDock('menu', menuCalls).priceItems({
    channel: order.channel,
    items,
    agreed,
  });
  if (answer.ok) return answer.value;
  if (answer.refusal.reason === 'items_refused') {
    throw new ItemsRefusedError(answer.refusal.problems);
  }
  throw new MenuUnavailableError();
}

/** Whether dishes may still go on an accepted order: not once it is served, paid or over. */
async function assertTakesMore(
  tx: Tx,
  session: TenantSession,
  callDock: CallDock,
  order: OrderRow,
): Promise<void> {
  const held =
    order.storage === 'orders_dock'
      ? await callDock('orders', ordersCalls).readOrder({ orderId: order.id })
      : undefined;
  if (held !== undefined && !held.ok) {
    throw new DockConflictError('orders_unavailable', 'The Orders dock did not answer');
  }
  const stage = held?.value.stage ?? order.stage;
  if (FINISHED.has(stage) || (held?.value.markedPaid ?? order.markedPaid)) {
    throw new DockConflictError('order_closed', 'This order is finished');
  }
  if (
    order.sittingId !== null &&
    (await isSittingEnded(tx, session, callDock, order.sittingId, order.placeOwner))
  ) {
    throw new DockConflictError('table_closed', 'This table session has ended');
  }
}

const asColumns = (line: QrChangeLine) => ({
  itemId: line.itemId,
  categoryId: line.categoryId,
  variantId: line.variantId,
  name: line.name,
  variantName: line.variantName,
  chosenChoices: [...line.chosenChoices],
  pricedChoices: line.choices,
  parts: line.parts,
  amount: line.amount,
  unitPaise: line.unitPaise,
  linePaise: line.linePaise,
  taxClass: line.taxClass,
  note: line.note,
});

/** What the diner would see as different. A dish that Menu only renamed is not. */
const asSeen = (l: QrChangeLine | OrderLineRow) => [
  l.itemId,
  l.variantId,
  [...l.chosenChoices].map((c) => `${c.choiceId}:${c.count}`).sort(),
  l.amount.unit === 'piece' ? l.amount.count : `${l.amount.grams}g`,
  l.linePaise,
  l.taxClass,
  l.note,
];

export interface Proposal {
  readonly changeId: string;
  readonly kind: QrChangeKind;
  readonly items: ChosenItem[];
  readonly note: string | null | undefined;
  readonly reason: string | null;
  readonly by: { readonly kind: 'staff' | 'owner'; readonly staffId: string | null };
}

/**
 * Keeps what staff want to change, priced by Menu. Nothing on the order changes: the diner has to say
 * yes first. Lock the order before.
 */
export async function proposeChange(
  tx: Tx,
  session: TenantSession,
  callDock: CallDock,
  order: OrderRow,
  { changeId, kind, items, note, reason, by }: Proposal,
): Promise<ChangeRow> {
  if ((await findWaitingChange(tx, session, order.id)) !== undefined) {
    throw new DockConflictError('change_waiting', 'The guests have not answered yet');
  }
  await assertLineIdsFree(
    tx,
    session,
    order,
    kind,
    items.map((i) => i.lineId),
  );
  const now = (await loadOrderLines(tx, session, order.id)).filter((l) => l.cancelledAt === null);
  if (kind === 'add') {
    await assertTakesMore(tx, session, callDock, order);
    if (now.length + items.length > MAX_LINES) {
      throw new DockConflictError('order_full', 'This order is full');
    }
  }

  const priced = await priceChosen(callDock, order, items, []);
  const chosen = new Map(items.map((i) => [i.lineId, i]));
  const lines = priced.lines.map((line): QrChangeLine => ({
    ...line,
    variantId: chosen.get(line.lineId)?.variantId ?? null,
    chosenChoices: chosen.get(line.lineId)?.choices ?? [],
  }));
  if (kind === 'edit') {
    const before = new Map(now.map((l) => [l.id, l]));
    const same =
      (note === undefined || note === order.note) &&
      lines.length === now.length &&
      lines.every((l) => {
        const old = before.get(l.lineId);
        return old !== undefined && sameJson(asSeen(old), asSeen(l));
      });
    if (same) throw new DockConflictError('nothing_changed', 'Nothing is different');
  }

  const [saved] = await tx
    .insert(dkQrOrderChanges)
    .values({
      tenantId: session.tenantId,
      id: changeId,
      orderId: order.id,
      kind,
      lines,
      // The note of the order as it would be, so that a yes covers all the diner saw.
      note: kind === 'edit' ? (note === undefined ? order.note : note) : null,
      reason,
      totalPaise: priced.totalPaise,
      proposedByKind: by.kind,
      proposedByStaffId: by.staffId,
      // Two in one moment still have an order.
      proposedAt: new Date(),
    })
    .returning();
  if (saved === undefined) throw new AppError('DATABASE_ERROR');
  const revised = await bumpRevision(tx, session, order);
  await appendHistory(tx, session, {
    orderId: order.id,
    action: 'change_proposed',
    actorKind: by.kind,
    actorId: by.staffId,
    reason,
    order: revised,
  });
  await tellQuestion(tx, session, order, changeId, 'asked');
  return saved;
}

export async function bumpRevision(
  tx: Tx,
  session: TenantSession,
  order: OrderRow,
  set: Partial<Pick<OrderRow, 'totalPaise' | 'note' | 'editedAt'>> = {},
): Promise<OrderRow> {
  const [row] = await tx
    .update(dkQrOrders)
    .set({ ...set, revision: order.revision + 1, updatedAt: new Date() })
    .where(and(eq(dkQrOrders.tenantId, session.tenantId), eq(dkQrOrders.id, order.id)))
    .returning();
  if (row === undefined) throw new AppError('DATABASE_ERROR');
  return row;
}

/** Puts an agreed new list on an order that waits. Removed lines stay as cancelled, for the record. */
async function applyEdit(tx: Tx, session: TenantSession, order: OrderRow, change: ChangeRow) {
  const l = dkQrOrderLines;
  const now = new Date();
  const mine = (lineId: string) => and(eq(l.tenantId, session.tenantId), eq(l.id, lineId));
  const next = new Map(ownLines(change).map((line) => [line.lineId, line]));
  const before = await loadOrderLines(tx, session, order.id);
  for (const line of before) {
    if (line.cancelledAt !== null || next.has(line.id)) continue;
    await tx
      .update(l)
      .set({
        cancelledAt: now,
        cancelledReason: change.reason ?? 'edited_by_staff',
        updatedAt: now,
      })
      .where(mine(line.id));
  }
  const known = new Set(before.map((line) => line.id));
  for (const line of ownLines(change)) {
    if (known.has(line.lineId)) {
      await tx
        .update(l)
        .set({ ...asColumns(line), updatedAt: now })
        .where(mine(line.lineId));
    } else {
      await tx.insert(l).values({
        tenantId: session.tenantId,
        id: line.lineId,
        orderId: order.id,
        ...asColumns(line),
      });
    }
  }
  return bumpRevision(tx, session, order, {
    totalPaise: change.totalPaise,
    note: change.note,
    editedAt: now,
  });
}

/** Dishes that staff picked in Orders, as Orders gave them: it knows their price, course and tax. */
async function applyAsked(callDock: CallDock, order: OrderRow, change: ChangeRow) {
  const lines = change.lines as QrAskedLine[];
  const items = lines.flatMap(({ lineId, itemId, variantId, chosenChoices, amount, note }) =>
    itemId === null
      ? []
      : [
          {
            lineId,
            itemId,
            variantId,
            choices: chosenChoices.map((c) => ({ ...c })),
            amount,
            note,
          },
        ],
  );
  if (items.length > 0) {
    const menu = callDock('menu', menuCalls);
    const answer = await menu.priceItems({ channel: order.channel, items, agreed: [] });
    // The guests said yes to the price that they saw, so only what cannot be made is refused.
    if (!answer.ok && answer.refusal.reason === 'items_refused') {
      const gone = answer.refusal.problems.filter((p) => p.problem === 'sold_out');
      if (gone.length > 0) throw new ItemsRefusedError(gone);
    }
  }
  await giveToOrders(callDock, order, change, lines.map(toOrderLine));
}

async function giveToOrders(
  callDock: CallDock,
  order: OrderRow,
  change: ChangeRow,
  lines: OrderLine[],
) {
  const added = await callDock('orders', ordersCalls).addLines({
    changeId: change.id,
    orderId: order.id,
    lines,
  });
  if (added.ok) return;
  const { reason } = added.refusal;
  throw new DockConflictError(
    reason === 'not_available' ? 'orders_unavailable' : reason,
    'The Orders dock could not add this',
  );
}

/** Gives agreed dishes to an accepted order, where it is kept, and to the kitchen. */
async function applyAdd(
  tx: Tx,
  session: TenantSession,
  callDock: CallDock,
  order: OrderRow,
  change: ChangeRow,
) {
  await assertTakesMore(tx, session, callDock, order);
  if (change.askedIn === 'orders') {
    await applyAsked(callDock, order, change);
    return bumpRevision(tx, session, order, { editedAt: new Date() });
  }
  // Sold out or dearer since staff asked: then the yes was to something else.
  const { lines, totalPaise } = await price(callDock, order, ownLines(change));
  if (order.storage === 'orders_dock') {
    await giveToOrders(callDock, order, change, lines.map(pricedToOrderLine));
    return bumpRevision(tx, session, order, { editedAt: new Date() });
  }
  await tx.insert(dkQrOrderLines).values(
    ownLines(change).map((line) => ({
      tenantId: session.tenantId,
      id: line.lineId,
      orderId: order.id,
      ...asColumns(line),
    })),
  );
  const ticket = await callDock('kitchen', kitchenCalls).takeTicket({
    changeId: change.id,
    ticketId: change.id,
    orderId: order.id,
    label: order.placeName,
    note: null,
    lines: lines.map((line) => toTicketLine(pricedToOrderLine(line))),
  });
  if (!ticket.ok && ticket.refusal.reason !== 'not_available') {
    throw new DockConflictError(ticket.refusal.reason, 'The kitchen could not take this');
  }
  return bumpRevision(tx, session, order, {
    totalPaise: order.totalPaise + totalPaise,
    editedAt: new Date(),
  });
}

export type Decision = 'agreed' | 'declined' | 'confirmed_at_table' | 'withdrawn';

const HISTORY = {
  agreed: 'change_agreed',
  declined: 'change_declined',
  confirmed_at_table: 'change_confirmed',
  withdrawn: 'change_withdrawn',
} as const;

/**
 * One answer to one question. The order is locked, so of two people who answer at once the second
 * finds the first one's answer: the same again is fine, another one is refused and says what it was.
 */
export async function decideChange(
  tx: Tx,
  session: TenantSession,
  callDock: CallDock,
  order: OrderRow,
  changeId: string,
  decision: Decision,
  by: { readonly kind: QrHistoryActorKind; readonly id: string | null },
): Promise<{ readonly order: OrderRow; readonly replay: boolean }> {
  const ch = dkQrOrderChanges;
  const [change] = await tx
    .select()
    .from(ch)
    .where(and(eq(ch.tenantId, session.tenantId), eq(ch.id, changeId), eq(ch.orderId, order.id)))
    .for('update');
  if (change === undefined) {
    throw new DockConflictError('not_found', 'There is no such change on this order');
  }
  if (change.status === decision) return { order, replay: true };
  if (!isPending(change)) {
    throw new DockConflictError('already_decided', 'Someone else answered first', {
      decision: change.status,
    });
  }

  let updated: OrderRow;
  if (decision === 'agreed' || decision === 'confirmed_at_table') {
    if (order.status !== (change.kind === 'edit' ? 'waiting' : 'accepted')) {
      throw new DockConflictError('order_changed', 'This order changed; refresh and try again');
    }
    await assertLineIdsFree(
      tx,
      session,
      order,
      change.kind,
      change.lines.map((l) => l.lineId),
    );
    updated =
      change.kind === 'edit'
        ? await applyEdit(tx, session, order, change)
        : await applyAdd(tx, session, callDock, order, change);
  } else {
    updated = await bumpRevision(tx, session, order);
  }
  await setDecided(tx, session, change.id, decision, by);
  await askNext(tx, session, order.id);
  await tellQuestion(tx, session, order, change.id, 'answered');
  await appendHistory(tx, session, {
    orderId: order.id,
    action: HISTORY[decision],
    actorKind: by.kind,
    actorId: by.id,
    reason: change.reason,
    order: updated,
    lines: await loadOrderLines(tx, session, order.id),
  });
  return { order: updated, replay: false };
}

/** The guests agreed at the table to prices that had moved since they sent the order. */
export async function recordConfirmedPrices(
  tx: Tx,
  session: TenantSession,
  order: OrderRow,
  change: { readonly id: string; readonly lines: QrChangeLine[]; readonly totalPaise: number },
  by: { readonly kind: 'staff' | 'owner'; readonly staffId: string | null },
): Promise<void> {
  const now = new Date();
  await tx.insert(dkQrOrderChanges).values({
    tenantId: session.tenantId,
    id: change.id,
    orderId: order.id,
    kind: 'edit',
    status: 'confirmed_at_table',
    lines: change.lines,
    note: order.note,
    totalPaise: change.totalPaise,
    proposedByKind: by.kind,
    proposedByStaffId: by.staffId,
    proposedAt: now,
    decidedByKind: by.kind,
    decidedById: by.staffId,
    decidedAt: now,
  });
}
