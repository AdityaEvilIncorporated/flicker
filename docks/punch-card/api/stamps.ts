import { createHash, randomUUID } from 'node:crypto';
import { businessDate } from '@flicker/money';
import type {
  BillingCalls,
  BillSummary,
  OrdersCalls,
  OrderView,
  TablesCalls,
} from '@flicker/schemas';
import { AppError } from '@flicker/station';
import { sendEvent } from '@flicker/station/events';
import {
  and,
  arrayOverlaps,
  eq,
  inArray,
  isNotNull,
  isNull,
  lt,
  or,
  sql,
  type SQL,
} from 'drizzle-orm';
import * as t from '../db/schema';
import { punchCardManifest } from '../manifest';
import type { StampInput } from '../offline-bodies';
import { addDays } from './days';
import type { TakeBackInput } from './input';
import {
  countStamps,
  findRewards,
  isOpen,
  isUnused,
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

/** What a stamp is for, and what else it stands for, so that none of it gives a second one. */
interface Thing {
  readonly billId: string | null;
  readonly orderId: string | null;
  readonly sittingId: string | null;
  readonly orderIds: readonly string[];
  /** Null when staff typed no amount. */
  readonly spentPaise: number | null;
  /** The stamps for the same thing. */
  readonly same: SQL | undefined;
}

export interface Others {
  readonly orders: OrdersCalls;
  readonly billing: BillingCalls;
  readonly tables: TablesCalls;
}

const s = t.stamps;
/** Given for one of these orders, alone or with others. */
const forOrders = (ids: readonly string[]): SQL | undefined =>
  ids.length === 0
    ? undefined
    : or(inArray(s.orderId, [...ids]), arrayOverlaps(s.orderIds, [...ids]));

function thingOfBill(bill: BillSummary): Thing {
  if (bill.isVoid) refuse('bill_void');
  return {
    billId: bill.billId,
    orderId: null,
    sittingId: null,
    orderIds: bill.orderIds,
    spentPaise: bill.payablePaise - bill.refundedPaise,
    // One given for a bill that this one corrects counts, and one given before there was a bill. Two
    // bills of one meal are two bills.
    same: or(
      inArray(s.billId, [bill.billId, ...bill.replaces]),
      and(isNull(s.billId), forOrders(bill.orderIds)),
    ),
  };
}

/**
 * The bill of this order, or while it has none its meal: one order, or everything that a party at a
 * table orders in one visit, also from before it joined another. Practice orders never give a stamp.
 */
async function thingOfOrder(
  { tx, session }: Act,
  { orders, billing, tables }: Others,
  orderId: string,
): Promise<Thing> {
  const answer = await orders.readOrder({ orderId });
  if (!answer.ok) {
    refuse(answer.refusal.reason === 'not_found' ? 'order_missing' : 'orders_unavailable');
  }
  const { practice, stage, totalPaise, place } = answer.value;
  if (practice === true) refuse('practice_order');
  if (stage === 'cancelled') refuse('order_cancelled');
  if (NOT_ACCEPTED.includes(stage)) refuse('order_not_accepted');

  const billed = await billing.listOrderBills({ orderId });
  if (!billed.ok && billed.refusal.reason !== 'not_available') refuse('bills_unavailable');
  const things = billed.ok ? billed.value.bills.map(thingOfBill) : [];
  for (const thing of things) {
    if ((await stampsFor({ tx, session }, thing)).counting === undefined) return thing;
  }
  const [first] = things;
  if (first !== undefined) return first;

  const sittingIds: string[] = [];
  let [orderIds, spentPaise] = [[orderId], totalPaise];
  if (place !== null) {
    sittingIds.push(place.sittingId);
    if (place.kind === 'table') {
      const by = { kind: 'sitting', sittingId: place.sittingId } as const;
      const party = await tables.readSitting({ by });
      const now = party.ok ? party.value.sitting : null;
      if (now) sittingIds.push(now.sittingId, ...now.mergedSittingIds);
    }
    const all: OrderView[] = [];
    for (const sittingId of new Set(sittingIds)) {
      const found = await orders.listSittingOrders({ sittingId });
      if (!found.ok) refuse('orders_unavailable');
      all.push(...found.value.orders);
    }
    orderIds = [...new Set(all.map((o) => o.orderId))];
    spentPaise = all
      .filter(
        (o) => o.practice !== true && o.stage !== 'cancelled' && !NOT_ACCEPTED.includes(o.stage),
      )
      .reduce((sum, o) => sum + o.totalPaise, 0);
  }
  return {
    billId: null,
    orderId,
    sittingId: place?.sittingId ?? null,
    orderIds,
    spentPaise,
    same: or(
      forOrders(orderIds),
      sittingIds.length === 0 ? undefined : inArray(s.sittingId, sittingIds),
    ),
  };
}

const markOf = (tenantId: string, reference: string): string =>
  createHash('sha256').update(`${tenantId} ${reference}`).digest('hex').slice(0, 8);

async function stampsFor({ tx, session }: Pick<Act, 'tx' | 'session'>, { same }: Thing) {
  const rows = await tx
    .select({ billId: s.billId, orderId: s.orderId, turn: s.turn, takenBack: t.takenBack.id })
    .from(s)
    .leftJoin(t.takenBack, and(eq(t.takenBack.tenantId, s.tenantId), eq(t.takenBack.stampId, s.id)))
    .where(and(eq(s.tenantId, session.tenantId), same));
  return { rows, counting: rows.find((r) => r.takenBack === null) };
}

/**
 * One stamp, for one bill, one meal, one other order, or one typed number. `accepted` is a manager who
 * has seen what does not fit in a record made without internet. Nobody can accept a second stamp for
 * the same thing, or one for a practice order.
 */
export async function giveStamp(
  act: Act,
  stampId: string,
  input: StampInput,
  { accepted, ...others }: Others & { readonly accepted: boolean },
): Promise<{ cardId: string; repeat: boolean; earned: string[] }> {
  const { tx, session, at, staffId, deviceId } = act;
  const { tenantId } = session;
  const { billId, orderId, reference } = input;
  // One at a time in a restaurant. A bill, its orders and a meal can stand for the same thing, and no
  // index sees that.
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtextextended(${`punch-card:${tenantId}:stamps`}, 0))`,
  );
  const card = await lockCard(act, input.card);

  const [earlier] = await tx
    .select()
    .from(s)
    .where(and(eq(s.tenantId, tenantId), eq(s.id, stampId)));
  if (earlier !== undefined) {
    // An order's stamp may have been saved for its bill.
    const forOrder =
      orderId !== null && (earlier.orderId === orderId || earlier.orderIds.includes(orderId));
    const same =
      earlier.cardId === card.id &&
      (orderId !== null
        ? forOrder
        : earlier.billId === billId &&
          earlier.reference === reference &&
          (reference === null || earlier.spentPaise === input.spentPaise));
    if (!same) refuse('id_used');
    return { cardId: card.id, repeat: true, earned: [] };
  }

  const rules = await newestRules(tx, session);
  if (rules === undefined) refuse('card_not_set');
  if (!rules.active && !accepted) refuse('card_off');

  const day = businessDate(at);
  let thing: Thing;
  if (billId !== null) {
    const answer = await others.billing.readBill({ billId });
    if (!answer.ok) {
      refuse(answer.refusal.reason === 'not_found' ? 'bill_missing' : 'bills_unavailable');
    }
    thing = thingOfBill(answer.value);
  } else if (orderId !== null) {
    thing = await thingOfOrder(act, others, orderId);
  } else {
    if (!accepted) {
      // With Orders or Billing on, a typed number could bring a second stamp for what gave one.
      const taking = await others.orders.isTakingOrders({});
      if (taking.ok) refuse('order_needed');
      if (taking.refusal.reason !== 'not_available') refuse('orders_unavailable');
      const making = await others.billing.isMakingBills({});
      if (making.ok) refuse('bill_needed');
      if (making.refusal.reason !== 'not_available') refuse('bills_unavailable');
    }
    thing = {
      billId: null,
      orderId: null,
      sittingId: null,
      orderIds: [],
      spentPaise: input.spentPaise,
      same: and(eq(s.day, day), eq(s.referenceMark, markOf(tenantId, reference ?? ''))),
    };
  }
  const { spentPaise } = thing;
  if (rules.minSpendPaise !== null && !accepted) {
    const { minSpendPaise } = rules;
    if (spentPaise === null) refuse('spend_needed', { minSpendPaise });
    if (spentPaise < minSpendPaise) refuse('spend_too_low', { minSpendPaise });
  }

  // One that was taken back leaves room for the next.
  const { rows: before, counting } = await stampsFor(act, thing);
  if (counting !== undefined) {
    const own =
      counting.orderId === thing.orderId &&
      (counting.billId === thing.billId || counting.billId === null);
    refuse(own ? 'already_stamped' : 'meal_already_stamped');
  }
  const added = await tx
    .insert(s)
    .values({
      tenantId,
      id: stampId,
      cardId: card.id,
      customerId: card.customerId,
      billId: thing.billId,
      orderId: thing.orderId,
      orderIds: [...thing.orderIds],
      reference,
      referenceMark: reference === null ? null : markOf(tenantId, reference),
      spentPaise,
      day,
      sittingId: thing.sittingId,
      turn: Math.max(0, ...before.map((r) => r.turn)) + 1,
      madeOffline: act.offline,
      staffId,
      deviceId,
      givenAt: at,
    })
    .onConflictDoNothing()
    .returning({ id: s.id });
  if (added.length === 0) refuse('id_used');
  await tellStamp(act, stampId, stampId);
  await act.log({
    action: 'stamps.given',
    recordId: stampId,
    details: {
      card: card.id,
      ...(thing.billId !== null ? { bill: thing.billId } : {}),
      ...(orderId !== null ? { order: orderId } : {}),
    },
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

/**
 * The reward of a card that is full already: the restaurant asks for fewer stamps now, or stamps came
 * back to it. Otherwise the guest would get it only with the next stamp.
 */
export async function claimReward(
  act: Act,
  cardId: string,
): Promise<{ cardId: string; repeat: boolean }> {
  const card = await lockCard(act, { cardId });
  const rules = await newestRules(act.tx, act.session);
  if (rules === undefined) refuse('card_not_set');
  const earned = await fillCard(act, card, rules);
  return { cardId, repeat: earned.length === 0 };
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

/** Other docks may follow up on it. They ask whose it is. */
const tellStamp = ({ tx, session }: Act, stampId: string, changeId: string) =>
  sendEvent(tx, session, punchCardManifest, {
    type: 'punch-card.stamp.changed',
    recordId: stampId,
    changeId,
  });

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
  await tellStamp(act, recordId, id);
  // The reward it filled has expired unused: that one goes, with all its stamps, and nothing else does.
  const today = businessDate(at);
  const [expired] = await findRewards(
    tx,
    session,
    at,
    and(
      eq(t.rewards.cardId, card.id),
      lt(t.rewards.lastDay, today),
      sql`${recordId}::uuid = ANY(${t.rewards.stampIds})`,
      isUnused,
    ),
    1,
  );
  if (expired !== undefined) {
    await add({ id: randomUUID(), rewardId: expired.id, stampsBack: 0 });
    return { cardId: card.id, repeat: false };
  }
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
