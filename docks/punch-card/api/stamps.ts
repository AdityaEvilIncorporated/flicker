import { randomUUID } from 'node:crypto';
import { businessDate } from '@flicker/money';
import type { OrdersCalls } from '@flicker/schemas';
import { AppError } from '@flicker/station';
import { and, eq, inArray, isNotNull, or, sql } from 'drizzle-orm';
import * as t from '../db/schema';
import type { StampInput } from '../offline-bodies';
import { addDays } from './days';
import type { TakeBackInput } from './input';
import {
  countStamps,
  findRewards,
  isOpen,
  lastTreats,
  lockCard,
  looseStamps,
  newestRules,
  refuse,
  treatDue,
  type Act,
  type Card,
  type Rules,
} from './store';

const NOT_ACCEPTED = ['draft', 'waiting'];

/** What a stamp is for: one order, or everything that a party at a table orders in one visit. */
interface Meal {
  readonly sittingId: string | null;
  readonly orderIds: readonly string[];
  readonly spentPaise: number;
}

/**
 * The meal of this order, if the order may give a stamp. Practice orders never do. Until the billing
 * dock is there, a party's visit stands for its bill.
 */
async function readMeal(orders: OrdersCalls, orderId: string): Promise<Meal> {
  const answer = await orders.readOrder({ orderId });
  if (!answer.ok) {
    refuse(answer.refusal.reason === 'not_found' ? 'order_missing' : 'orders_unavailable');
  }
  const { practice, stage, totalPaise, place } = answer.value;
  if (practice === true) refuse('practice_order');
  if (stage === 'cancelled') refuse('order_cancelled');
  if (NOT_ACCEPTED.includes(stage)) refuse('order_not_accepted');
  if (place === null) return { sittingId: null, orderIds: [orderId], spentPaise: totalPaise };
  const { sittingId } = place;
  const all = await orders.listSittingOrders({ sittingId });
  if (!all.ok) refuse('orders_unavailable');
  const counts = all.value.orders.filter(
    (o) => o.practice !== true && o.stage !== 'cancelled' && !NOT_ACCEPTED.includes(o.stage),
  );
  return {
    sittingId,
    orderIds: all.value.orders.map((o) => o.orderId),
    spentPaise: counts.reduce((sum, o) => sum + o.totalPaise, 0),
  };
}

/**
 * One stamp, for one meal at a table, one other order, or one bill number. `accepted` is a manager who has seen what does not fit in a
 * record made without internet. Nobody can accept a second stamp for the same thing, or one for a
 * practice order.
 */
export async function giveStamp(
  act: Act,
  stampId: string,
  input: StampInput,
  { orders, accepted }: { readonly orders: OrdersCalls; readonly accepted: boolean },
): Promise<{ cardId: string; repeat: boolean; earned: string[] }> {
  const { tx, session, at, staffId, deviceId } = act;
  const { tenantId } = session;
  const { orderId, reference } = input;
  const s = t.stamps;
  const card = await lockCard(act, input.card);

  const [earlier] = await tx
    .select()
    .from(s)
    .where(and(eq(s.tenantId, tenantId), eq(s.id, stampId)));
  if (earlier !== undefined) {
    const same =
      earlier.cardId === card.id &&
      earlier.orderId === orderId &&
      earlier.reference === reference &&
      (orderId !== null || earlier.spentPaise === input.spentPaise);
    if (!same) refuse('id_used');
    return { cardId: card.id, repeat: true, earned: [] };
  }

  const rules = await newestRules(tx, session);
  if (rules === undefined) refuse('card_not_set');
  if (!rules.active && !accepted) refuse('card_off');
  const meal = orderId === null ? undefined : await readMeal(orders, orderId);
  const spentPaise = meal?.spentPaise ?? input.spentPaise;
  if (meal === undefined && !accepted) {
    // With Orders on, a typed number could bring a second stamp for an order that gave one.
    const taking = await orders.isTakingOrders({});
    if (taking.ok) refuse('order_needed');
    if (taking.refusal.reason !== 'not_available') refuse('orders_unavailable');
  }
  if (rules.minSpendPaise !== null && !accepted) {
    const { minSpendPaise } = rules;
    if (spentPaise === null) refuse('spend_needed', { minSpendPaise });
    if (spentPaise < minSpendPaise) refuse('spend_too_low', { minSpendPaise });
  }

  const day = businessDate(at);
  // At a table also by the orders, because a party that joined another has a new sitting.
  const sameThing =
    meal === undefined
      ? and(eq(s.day, day), eq(s.reference, reference ?? ''))
      : or(
          inArray(s.orderId, [...meal.orderIds]),
          meal.sittingId === null ? undefined : eq(s.sittingId, meal.sittingId),
        );
  const readBefore = async () => {
    const rows = await tx
      .select({ orderId: s.orderId, turn: s.turn, takenBack: t.takenBack.id })
      .from(s)
      .leftJoin(
        t.takenBack,
        and(eq(t.takenBack.tenantId, s.tenantId), eq(t.takenBack.stampId, s.id)),
      )
      .where(and(eq(s.tenantId, tenantId), sameThing));
    return { rows, counting: rows.find((r) => r.takenBack === null) };
  };
  const refuseSecond = (counting: { readonly orderId: string | null } | undefined): never =>
    refuse(
      counting === undefined || counting.orderId === orderId
        ? 'already_stamped'
        : 'meal_already_stamped',
    );
  // One that was taken back leaves room for the next. The turns before may have gaps, because deleting
  // a customer empties the bill numbers of theirs. Of two at the same moment, both get the same turn
  // here, and the database lets one of them in.
  const { rows: before, counting } = await readBefore();
  if (counting !== undefined) refuseSecond(counting);
  const added = await tx
    .insert(s)
    .values({
      tenantId,
      id: stampId,
      cardId: card.id,
      customerId: card.customerId,
      orderId,
      reference,
      spentPaise,
      day,
      sittingId: meal?.sittingId ?? null,
      turn: Math.max(0, ...before.map((r) => r.turn)) + 1,
      madeOffline: act.offline,
      staffId,
      deviceId,
      givenAt: at,
    })
    .onConflictDoNothing()
    .returning({ id: s.id });
  if (added.length === 0) {
    const [sameId] = await tx
      .select({ id: s.id })
      .from(s)
      .where(and(eq(s.tenantId, tenantId), eq(s.id, stampId)));
    if (sameId !== undefined) refuse('id_used');
    refuseSecond((await readBefore()).counting);
  }
  await act.log({
    action: 'stamps.given',
    recordId: stampId,
    details: { card: card.id, ...(orderId !== null ? { order: orderId } : {}) },
  });
  return { cardId: card.id, repeat: false, earned: await fillCard(act, card, rules) };
}

/** A full card becomes a reward. More than one only when the restaurant has just asked for fewer stamps. */
async function fillCard(act: Act, card: Card, rules: Rules): Promise<string[]> {
  const { tx, session, now, staffId, deviceId } = act;
  const { stampsNeeded, rewardDays } = rules;
  let onCard = (await countStamps(tx, session, [card.id])).get(card.id) ?? 0;
  if (onCard < stampsNeeded) return [];
  const loose = await looseStamps(tx, session, card.id);
  // More than count: the oldest of them made up for stamps that were taken back from a used reward.
  loose.splice(0, loose.length - onCard);
  const earned: string[] = [];
  while (onCard >= stampsNeeded) {
    const id = randomUUID();
    await tx.insert(t.rewards).values({
      tenantId: session.tenantId,
      id,
      cardId: card.id,
      kind: 'full_card',
      words: rules.reward,
      stampsUsed: stampsNeeded,
      stampIds: loose.splice(0, stampsNeeded),
      lastDay: rewardDays === null ? null : addDays(businessDate(now), rewardDays),
      staffId,
      deviceId,
      earnedAt: now,
    });
    earned.push(id);
    onCard -= stampsNeeded;
  }
  return earned;
}

export async function giveBirthdayTreat(
  act: Act,
  cardId: string,
  rewardId: string,
): Promise<{ repeat: boolean }> {
  const { tx, session, at, staffId, deviceId } = act;
  const { tenantId } = session;
  const card = await lockCard(act, { cardId });
  const [earlier] = await tx
    .select()
    .from(t.rewards)
    .where(and(eq(t.rewards.tenantId, tenantId), eq(t.rewards.id, rewardId)));
  if (earlier !== undefined) {
    if (earlier.cardId !== cardId || earlier.kind !== 'birthday') refuse('id_used');
    return { repeat: true };
  }
  const rules = await newestRules(tx, session);
  if (rules === undefined) refuse('card_not_set');
  if (!rules.active || rules.birthdayReward === null) refuse('card_off');
  if (card.birthday === null) refuse('no_birthday');
  if (treatDue(rules, card, undefined, at) === undefined) refuse('not_birthday');
  const last = (await lastTreats(tx, session, [cardId])).get(cardId);
  const treat = treatDue(rules, card, last, at);
  if (treat === undefined) refuse('already_given');
  const added = await tx
    .insert(t.rewards)
    .values({
      tenantId,
      id: rewardId,
      cardId,
      kind: 'birthday',
      words: treat.words,
      stampsUsed: 0,
      birthdayYear: treat.year,
      lastDay: treat.lastDay,
      staffId,
      deviceId,
      earnedAt: at,
    })
    .onConflictDoNothing()
    .returning({ id: t.rewards.id });
  if (added.length === 0) refuse('already_given');
  await act.log({
    action: 'rewards.birthday_given',
    recordId: rewardId,
    details: { card: cardId },
  });
  return { repeat: false };
}

/** The card of this stamp or reward, locked. */
async function lockCardOf(act: Act, table: typeof t.stamps | typeof t.rewards, id: string) {
  const [found] = await act.tx
    .select({ cardId: table.cardId })
    .from(table)
    .where(and(eq(table.tenantId, act.session.tenantId), eq(table.id, id)));
  if (found === undefined) throw new AppError('NOT_FOUND');
  return lockCard(act, found);
}

/**
 * Gives out a reward, once. Whoever does it says that the card belongs to the person in front of them,
 * and is written down with it.
 */
export async function useReward(
  act: Act,
  rewardId: string,
  useId: string,
): Promise<{ cardId: string; repeat: boolean }> {
  const { tx, session, at, staffId, deviceId } = act;
  const { tenantId } = session;
  const card = await lockCardOf(act, t.rewards, rewardId);
  const [earlier] = await tx
    .select()
    .from(t.uses)
    .where(and(eq(t.uses.tenantId, tenantId), eq(t.uses.id, useId)));
  if (earlier !== undefined) {
    if (earlier.rewardId !== rewardId) refuse('id_used');
    return { cardId: card.id, repeat: true };
  }
  const [reward] = await findRewards(tx, session, at, eq(t.rewards.id, rewardId));
  if (reward === undefined) throw new AppError('NOT_FOUND');
  if (reward.state === 'used') refuse('already_used', { usedAt: reward.usedAt });
  if (reward.state === 'expired') refuse('expired', { lastDay: reward.lastDay });
  if (reward.state === 'taken_back') refuse('taken_back');
  const added = await tx
    .insert(t.uses)
    .values({
      tenantId,
      id: useId,
      cardId: card.id,
      rewardId,
      confirmedBy: 'staff',
      staffId,
      deviceId,
      usedAt: at,
    })
    .onConflictDoNothing()
    .returning({ id: t.uses.id });
  if (added.length === 0) refuse('already_used');
  await act.log({
    action: 'rewards.used',
    recordId: rewardId,
    details: { card: card.id, confirmed: 'staff' },
  });
  return { cardId: card.id, repeat: false };
}

/** Gives back who approved it, or undefined for someone who may do it alone. Otherwise refuses. */
export type Approve = (approvalId: string | null, recordId: string) => Promise<string | undefined>;

/**
 * A stamp or an unused reward no longer counts. If a stamp had filled a card whose reward is still
 * open, the reward goes too and the other stamps are back on the card. If that reward was used, another
 * open one goes, or else the card owes a stamp. If that reward was taken back, its stamps went with it.
 */
export async function takeBack(
  act: Act,
  what: 'stamp' | 'reward',
  recordId: string,
  { id, reason, approvalId }: TakeBackInput,
  approve: Approve,
): Promise<{ cardId: string; repeat: boolean }> {
  const { tx, session, at, staffId, deviceId } = act;
  const { tenantId } = session;
  const b = t.takenBack;
  const card = await lockCardOf(act, what === 'stamp' ? t.stamps : t.rewards, recordId);
  const column = what === 'stamp' ? b.stampId : b.rewardId;
  const [earlier] = await tx
    .select()
    .from(b)
    .where(and(eq(b.tenantId, tenantId), eq(b.id, id)));
  if (earlier !== undefined) {
    const about = what === 'stamp' ? earlier.stampId : earlier.rewardId;
    if (about !== recordId || earlier.reason !== reason) refuse('id_used');
    return { cardId: card.id, repeat: true };
  }
  const [gone] = await tx
    .select({ id: b.id })
    .from(b)
    .where(and(eq(b.tenantId, tenantId), eq(column, recordId)));
  if (gone !== undefined) refuse('already_taken_back');
  if (what === 'reward') {
    const [reward] = await findRewards(tx, session, at, eq(t.rewards.id, recordId));
    if (reward?.state === 'used') refuse('already_used', { usedAt: reward.usedAt });
  }
  const approvedBy = await approve(approvalId, recordId);

  const add = async (row: {
    id: string;
    stampId?: string;
    rewardId?: string;
    stampsBack: number;
  }) => {
    const added = await tx
      .insert(b)
      .values({
        tenantId,
        cardId: card.id,
        reason,
        staffId,
        deviceId,
        approvedBy: approvedBy ?? null,
        takenBackAt: at,
        ...row,
      })
      .onConflictDoNothing()
      .returning({ id: b.id });
    if (added.length === 0) refuse('id_used');
    await act.log(
      {
        action: row.stampId !== undefined ? 'stamps.taken_back' : 'rewards.taken_back',
        recordId: row.stampId ?? row.rewardId ?? card.id,
        details: { card: card.id, reason },
      },
      approvedBy,
    );
  };
  if (what === 'reward') {
    await add({ id, rewardId: recordId, stampsBack: 0 });
    return { cardId: card.id, repeat: false };
  }
  await add({ id, stampId: recordId, stampsBack: 0 });
  const onCard = (await countStamps(tx, session, [card.id])).get(card.id) ?? 0;
  if (onCard < 0) {
    const mine = and(eq(t.rewards.cardId, card.id), eq(t.rewards.kind, 'full_card'), isOpen(at));
    const filled = and(mine, sql`${recordId}::uuid = ANY(${t.rewards.stampIds})`);
    const [own] = await findRewards(tx, session, at, filled, 1);
    const [goes] = own !== undefined ? [own] : await findRewards(tx, session, at, mine, 1);
    if (goes !== undefined) {
      await add({ id: randomUUID(), rewardId: goes.id, stampsBack: goes.stampsUsed });
    }
  }
  return { cardId: card.id, repeat: false };
}

/** Which of these stamps were taken back, and why. */
export async function whyTakenBack(act: Pick<Act, 'tx' | 'session'>, stampIds: readonly string[]) {
  const b = t.takenBack;
  if (stampIds.length === 0) return new Map<string, { at: string; reason: t.Reason }>();
  const rows = await act.tx
    .select()
    .from(b)
    .where(
      and(
        eq(b.tenantId, act.session.tenantId),
        isNotNull(b.stampId),
        inArray(b.stampId, [...stampIds]),
      ),
    );
  return new Map(
    rows.map((r) => [r.stampId ?? '', { at: r.takenBackAt.toISOString(), reason: r.reason }]),
  );
}
