import type { AnswerContext } from '@flicker/dock-sdk';
import type { qrCalls, CallAnswer, CallInput, GuestQuestion } from '@flicker/schemas';
import { AppError } from '@flicker/station';
import { recordActivity } from '@flicker/station/activity';
import { and, asc, eq, inArray } from 'drizzle-orm';
import { dkQrOrderChanges, dkQrOrders, type QrAskedLine, type QrChangeLine } from '../../db/schema';
import { actorKindOf, actorStaffIdOf, appendHistory, RetryLockError } from '../common';
import { lockOrderForStaff } from '../locks';
import { orderChanged } from '../phones';
import { isSittingEnded } from '../places';
import { bumpRevision } from './changes';
import { tellQuestion } from './store';

/**
 * What Orders asks of this dock about orders that came by QR. Orders waits for the answer, so nothing
 * here may ask it back.
 */

const ch = dkQrOrderChanges;
const LOCK_TRIES = 5;

function toOrderLine(line: QrChangeLine | QrAskedLine): GuestQuestion['lines'][number] {
  const { variantId: _variant, chosenChoices: _choices, ...rest } = line;
  return { course: null, hold: false, ...rest };
}

export async function readQuestions(
  { tx, session }: AnswerContext,
  { orderIds }: CallInput<typeof qrCalls.readQuestions>,
): Promise<CallAnswer<typeof qrCalls.readQuestions>> {
  if (orderIds.length === 0) return { ok: true, value: { orders: [] } };
  const o = dkQrOrders;
  const orders = await tx
    .select({ orderId: o.id })
    .from(o)
    .where(
      and(
        eq(o.tenantId, session.tenantId),
        inArray(o.id, orderIds),
        eq(o.status, 'accepted'),
        eq(o.storage, 'orders_dock'),
      ),
    );
  if (orders.length === 0) return { ok: true, value: { orders: [] } };
  const changes = await tx
    .select()
    .from(ch)
    .where(
      and(
        eq(ch.tenantId, session.tenantId),
        inArray(
          ch.orderId,
          orders.map((x) => x.orderId),
        ),
        eq(ch.kind, 'add'),
      ),
    )
    .orderBy(asc(ch.proposedAt), asc(ch.id));
  const byOrder = Map.groupBy(changes, (c) => c.orderId);
  return {
    ok: true,
    value: {
      orders: orders.map(({ orderId }) => ({
        orderId,
        questions: (byOrder.get(orderId) ?? []).map((c) => ({
          changeId: c.id,
          status: c.status,
          lines: c.lines.map(toOrderLine),
          totalPaise: c.totalPaise,
          askedAt: c.proposedAt.toISOString(),
        })),
      })),
    },
  };
}

/** Orders has the party locked already. It may have joined another since this dock last heard. */
async function lockOrder({ tx, session, callDock }: AnswerContext, orderId: string) {
  for (let tries = 1; ; tries++) {
    try {
      return (await lockOrderForStaff(tx, session, callDock, orderId)).order;
    } catch (err) {
      if (err instanceof AppError && err.code === 'NOT_FOUND') return undefined;
      if (!(err instanceof RetryLockError) || tries === LOCK_TRIES) throw err;
    }
  }
}

export async function askGuests(
  context: AnswerContext,
  { changeId, orderId, lines, picked }: CallInput<typeof qrCalls.askGuests>,
): Promise<CallAnswer<typeof qrCalls.askGuests>> {
  const { tx, session, caller, callDock } = context;
  if (caller.kind !== 'staff') return { ok: false, refusal: { reason: 'not_allowed' } };
  const order = await lockOrder(context, orderId);
  if (order === undefined || order.storage !== 'orders_dock') {
    return { ok: false, refusal: { reason: 'not_found' } };
  }
  if (order.status !== 'accepted') return { ok: false, refusal: { reason: 'order_closed' } };
  if (
    order.sittingId !== null &&
    (await isSittingEnded(tx, session, callDock, order.sittingId, order.placeOwner))
  ) {
    return { ok: false, refusal: { reason: 'table_closed' } };
  }

  const chosen = new Map(picked.map((p) => [p.lineId, p]));
  const totalPaise = lines.reduce((sum, l) => sum + l.linePaise, 0);
  const by = { kind: actorKindOf(caller.principal), id: actorStaffIdOf(caller.principal) };
  const saved = await tx
    .insert(ch)
    .values({
      tenantId: session.tenantId,
      id: changeId,
      orderId,
      kind: 'add',
      askedIn: 'orders',
      lines: lines.map((line): QrAskedLine => ({
        ...line,
        variantId: chosen.get(line.lineId)?.variantId ?? null,
        chosenChoices: chosen.get(line.lineId)?.choices ?? [],
      })),
      totalPaise,
      proposedByKind: by.kind,
      proposedByStaffId: by.id,
      // Two in one moment still have an order.
      proposedAt: new Date(),
    })
    .onConflictDoNothing()
    .returning({ id: ch.id });
  if (saved.length === 0) return { ok: false, refusal: { reason: 'id_used' } };
  await appendHistory(tx, session, {
    orderId,
    action: 'change_proposed',
    actorKind: by.kind,
    actorId: by.id,
    order: await bumpRevision(tx, session, order),
  });
  await recordActivity(tx, caller.principal, {
    action: 'qr.change_proposed',
    recordId: orderId,
    amountPaise: totalPaise,
  });
  await tellQuestion(tx, session, order, changeId, 'asked');
  await orderChanged(tx, session, orderId);
  return { ok: true, value: { orderId } };
}
