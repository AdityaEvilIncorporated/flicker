import {
  menuCalls,
  ordersCalls,
  type CallAnswer,
  type MenuCalls,
  type OrderLineView,
  type OrderView,
} from '@flicker/schemas';
import { defineEventConsumer, type EventHandlerContext } from '@flicker/station/events';
import { tellScreens } from '@flicker/station/live';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import * as t from '../db/schema';
import { stockManifest } from '../manifest';
import { usedBy } from '../rules';
import { partsOf, recipeOfVariant, recipesFor, type Part, type Recipe } from './recipes';
import { addMoves, lockStock, type Act, type NewMove } from './store';

const o = t.orderLines;

/**
 * Brings the stock up to date with one order. It reads the order as it is now and never trusts what
 * the message was about, so messages may come late, twice or in any order. With `mayBegin` false the
 * stock is read-only: nothing more is taken out, but what is cancelled still comes back.
 */
export async function followOrder(
  act: Omit<Act, 'log'>,
  menu: Pick<MenuCalls, 'readMenu'>,
  order: OrderView,
  mayBegin = true,
): Promise<void> {
  // Nobody has said yes to it yet, or it was only to try things out.
  if (order.stage === 'draft' || order.stage === 'waiting' || order.practice === true) return;
  await lockStock(act);
  const { tx, session, at } = act;
  const { tenantId } = session;
  const isCancelled = (line: OrderLineView) =>
    line.cancelled !== null || order.stage === 'cancelled';

  const ids = order.lines.map((one) => one.lineId);
  const known = await tx
    .select({ id: o.id, orderId: o.orderId, putBackAt: o.putBackAt })
    .from(o)
    .where(and(eq(o.tenantId, tenantId), inArray(o.id, ids)));
  if (known.some((one) => one.orderId !== order.orderId)) {
    throw new Error('A line of this order belongs to another order');
  }
  const seen = new Map(known.map((one) => [one.id, one]));
  const moves: NewMove[] = [];

  const fresh = mayBegin ? order.lines.filter((one) => !seen.has(one.lineId)) : [];
  if (fresh.length > 0) {
    await tx.insert(o).values(
      fresh.map((line) => ({
        ...{ tenantId, id: line.lineId, orderId: order.orderId, seenAt: at },
        // Cancelled before anybody heard of it: nothing was taken out, and nothing comes back.
        putBackAt: isCancelled(line) ? at : null,
      })),
    );
    const sold = fresh.filter((line) => !isCancelled(line));
    moves.push(...(await usedByLines(act, menu, order, sold)));
  }

  const back = order.lines.filter(
    (line) => isCancelled(line) && seen.get(line.lineId)?.putBackAt === null,
  );
  if (back.length > 0) {
    const backIds = back.map((one) => one.lineId);
    await tx
      .update(o)
      .set({ putBackAt: at })
      .where(and(eq(o.tenantId, tenantId), inArray(o.id, backIds), isNull(o.putBackAt)));
    const m = t.moves;
    // What was really taken out then, whatever the recipe says now.
    const used = await tx
      .select({ itemId: m.itemId, amount: m.amount, orderLineId: m.orderLineId })
      .from(m)
      .where(and(eq(m.tenantId, tenantId), eq(m.kind, 'used'), inArray(m.orderLineId, backIds)));
    moves.push(...used.map((one) => ({ ...one, kind: 'put_back' as const, amount: -one.amount })));
  }

  if (moves.length === 0) return;
  await addMoves(act, moves);
  tellScreens(session, stockManifest, order.orderId);
}

async function usedByLines(
  act: Omit<Act, 'log'>,
  menu: Pick<MenuCalls, 'readMenu'>,
  order: OrderView,
  lines: readonly OrderLineView[],
): Promise<NewMove[]> {
  const dishIds = lines.flatMap((line) => [
    ...(line.itemId === null ? [] : [line.itemId]),
    ...line.parts.map((part) => part.itemId),
  ]);
  const recipes = await recipesFor(act, [...new Set(dishIds)]);
  if (recipes.length === 0) return [];
  const parts = Map.groupBy(
    await partsOf(
      act,
      recipes.map((one) => one.id),
    ),
    (one) => one.recipeId,
  );

  async function recipeOf(dishId: string, variantName: string | null): Promise<Recipe | undefined> {
    const mine = recipes.filter((one) => one.menuItemId === dishId);
    const found = mine.find((one) => one.variantName === variantName);
    if (found !== undefined || variantName === null) return found;
    const variants = mine.filter((one) => one.variantName !== null);
    if (variants.length === 0) return undefined;
    return recipeOfVariant(act, menu, order.channel, variants, dishId, variantName);
  }

  const moves: NewMove[] = [];
  for (const line of lines) {
    const taken = new Map<string, number>();
    const take = (all: readonly Part[] | undefined, times: number) => {
      for (const { itemId, amount } of all ?? []) {
        const used = usedBy(amount, line.amount) * times;
        taken.set(itemId, (taken.get(itemId) ?? 0) + used);
      }
    };
    if (line.itemId !== null) {
      const recipe = await recipeOf(line.itemId, line.variantName);
      if (recipe) take(parts.get(recipe.id), 1);
    }
    for (const part of line.parts) {
      const recipe = await recipeOf(part.itemId, null);
      if (recipe) take(parts.get(recipe.id), part.count);
    }
    // What a device added without internet with a new order is as old as that order.
    const isLate = line.added?.offline === true && line.added.with === order.orderId;
    const placed = new Date(order.placedAt);
    const at = isLate && placed < act.at ? placed : act.at;
    for (const [itemId, amount] of taken) {
      if (amount === 0) continue;
      moves.push({ itemId, kind: 'used', amount: -amount, orderLineId: line.lineId, at });
    }
  }
  return moves;
}

export function createStockConsumer(now: () => Date = () => new Date()) {
  const follow = async ({
    tx,
    session,
    event,
    callDock,
    mayBegin,
  }: EventHandlerContext): Promise<void> => {
    const answer: CallAnswer<typeof ordersCalls.readOrder> = await callDock(
      'orders',
      ordersCalls,
    ).readOrder({ orderId: event.recordId });
    // Thrown, so that it is tried again. An order must not go missing without a trace.
    if (!answer.ok) throw new Error(`Orders did not show the order: ${answer.refusal.reason}`);
    const act = {
      ...{ tx, session, changeId: event.id, at: now() },
      ...{ staffId: null, deviceId: null, offline: false },
    };
    await followOrder(act, callDock('menu', menuCalls), answer.value, mayBegin);
  };
  return defineEventConsumer(stockManifest, {
    'orders.order.accepted': follow,
    'orders.order.lines_added': follow,
    'orders.order.line_cancelled': follow,
    'orders.order.cancelled': follow,
  });
}

/** Pass it to the server beside the dock. */
export const stockConsumer = createStockConsumer();
