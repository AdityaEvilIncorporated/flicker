import { businessDate } from '@flicker/money';
import type { BillingCalls } from '@flicker/schemas';
import { AppError } from '@flicker/station';
import { and, eq, sql } from 'drizzle-orm';
import * as t from '../db/schema';
import { earnedByVisits, isInHours, mostPoints, offOf } from '../rules';
import { checkGift, findGift, giftsFor } from './gifts';
import type { OfferInput, PickInput } from './input';
import {
  countVisits,
  findMember,
  groupIdOf,
  joinAndLock,
  lock,
  lockMember,
  newestRules,
  openLots,
  openUses,
  pointsIn,
  refuse,
  type Act,
  type Member,
  type OrdersOnly,
  type PersonAct,
} from './store';

/** What the restaurant offers, and what of it fits one bill. */

/** More than a restaurant can keep apart. The list always shows all of them. */
const MOST_OFFERS = 200;
/** From choosing an offer to making the bill. */
const PICK_MS = 2 * 60 * 60_000;
/** A device clock is never asked, but two of our own servers may differ. */
const SLACK_MS = 60_000;

type Terms = typeof t.offerTerms.$inferSelect;
export interface Offer {
  readonly kind: t.OfferKind;
  readonly code: string | null;
  readonly terms: Terms;
}
type Ask = Pick<Act, 'tx' | 'session'>;

/** Every offer with its newest terms, the newest offer first. */
export async function listOffers({ tx, session }: Ask): Promise<Offer[]> {
  const [o, terms] = [t.offers, t.offerTerms];
  const mine = eq(o.tenantId, session.tenantId);
  const offers = await tx
    .select()
    .from(o)
    .where(mine)
    .orderBy(sql`${o.createdAt} DESC, ${o.id}`);
  const newest = await tx
    .selectDistinctOn([terms.offerId])
    .from(terms)
    .where(eq(terms.tenantId, session.tenantId))
    .orderBy(terms.offerId, sql`${terms.createdAt} DESC, ${terms.id} DESC`);
  const byOffer = new Map(newest.map((n) => [n.offerId, n]));
  return offers.flatMap(({ id, kind, code }) => {
    const found = byOffer.get(id);
    return found === undefined ? [] : [{ kind, code, terms: found }];
  });
}

/** How often each offer is on a bill that counts, by everybody and by one guest. */
export async function countUses(
  { tx, session }: Ask,
  memberId: string | null = null,
  without: string | null = null,
): Promise<Map<string, { all: number; guest: number }>> {
  const { rows } = await tx.execute<{ id: string; all: number; guest: number }>(sql`
    SELECT u.offer_id AS id, count(*)::int AS "all",
           (count(*) FILTER (WHERE u.member_id = ${memberId}::uuid))::int AS guest
      FROM dk_rewards_uses u
     WHERE u.tenant_id = ${session.tenantId} AND u.offer_id IS NOT NULL
       AND (${without}::uuid IS NULL OR u.group_id IS DISTINCT FROM ${without}::uuid)
       AND NOT EXISTS (SELECT 1 FROM dk_rewards_use_ends e
             WHERE e.tenant_id = u.tenant_id AND e.use_id = u.id)
     GROUP BY u.offer_id`);
  return new Map(rows.map((r) => [r.id, { all: r.all, guest: r.guest }]));
}

const daysOf = (bits: number): number[] =>
  Array.from({ length: 7 }, (_, i) => i).filter((i) => ((bits >> i) & 1) === 1);

export const shownOffer = ({ kind, code, terms: o }: Offer, used: number) => ({
  offerId: o.offerId,
  kind,
  code,
  active: o.active,
  name: o.name,
  discount: { type: o.discountKind, value: o.discountValue },
  mostPaise: o.mostPaise,
  minSpendPaise: o.minSpendPaise,
  firstDay: o.firstDay,
  lastDay: o.lastDay,
  totalLimit: o.totalLimit,
  guestLimit: o.guestLimit,
  everyVisits: o.everyVisits,
  hours:
    o.days === null || o.fromMinute === null || o.toMinute === null
      ? null
      : { days: daysOf(o.days), fromMinute: o.fromMinute, toMinute: o.toMinute },
  used,
});
export type ShownOffer = ReturnType<typeof shownOffer>;

/** Adds an offer, or new terms to one that is there. Its kind and its code never change. */
export async function setOffer(
  act: PersonAct,
  offerId: string,
  input: OfferInput,
): Promise<{ repeat: boolean }> {
  const { tx, session, staffId } = act;
  const { tenantId } = session;
  const { id, kind, code, discount, hours, ...rest } = input;
  await lock(act, 'offers');
  const [o, terms] = [t.offers, t.offerTerms];
  const [earlier] = await tx
    .select({ offerId: terms.offerId })
    .from(terms)
    .where(and(eq(terms.tenantId, tenantId), eq(terms.id, id)));
  if (earlier !== undefined) {
    if (earlier.offerId !== offerId) refuse('id_used');
    return { repeat: true };
  }
  const all = await tx.select().from(o).where(eq(o.tenantId, tenantId));
  const there = all.find((one) => one.id === offerId);
  if (there === undefined) {
    if (all.length >= MOST_OFFERS) refuse('too_many_offers');
    if (code !== null && all.some((one) => one.code === code)) refuse('code_taken');
    if (code !== null && (await findGift(act, { code })) !== undefined) refuse('code_taken');
    await tx.insert(o).values({ tenantId, id: offerId, kind, code, staffId });
  } else if (there.kind !== kind || there.code !== code) {
    refuse('offer_kind');
  }
  await tx.insert(terms).values({
    tenantId,
    id,
    offerId,
    ...rest,
    discountKind: discount.type,
    discountValue: discount.value,
    days: hours === null ? null : hours.days.reduce((bits, d) => bits | (1 << d), 0),
    fromMinute: hours?.fromMinute ?? null,
    toMinute: hours?.toMinute ?? null,
    staffId,
  });
  await act.log({
    action: there === undefined ? 'offers.added' : 'offers.changed',
    recordId: offerId,
    details: { kind, active: rest.active ? 1 : 0, off: discount.type, value: discount.value },
  });
  return { repeat: false };
}

/** What a bill that is being made has, as far as an offer asks for it. */
interface Bill {
  readonly at: Date;
  readonly subtotalPaise: number;
  readonly member: Member | null;
  /** When its food was ordered. A happy hour counts if all of it was ordered in time. */
  readonly orderedAt: readonly Date[];
  /** Of a correction: what the bills before it used is free again. */
  readonly groupId: string | null;
}

/** Why this offer does not fit, or undefined when it does. */
function whyNot(
  { terms: o }: Offer,
  bill: Bill,
  used: { readonly all: number; readonly guest: number },
  visits: number,
): readonly [string, Readonly<Record<string, unknown>>?] | undefined {
  const today = businessDate(bill.at);
  if (!o.active) return ['offer_off'];
  if (o.firstDay !== null && today < o.firstDay) return ['offer_not_yet', { day: o.firstDay }];
  if (o.lastDay !== null && today > o.lastDay) return ['offer_ended', { day: o.lastDay }];
  if (!bill.orderedAt.every((at) => isInHours(o, at))) return ['not_in_hours'];
  if (o.minSpendPaise !== null && bill.subtotalPaise < o.minSpendPaise) {
    return ['spend_too_low', { minSpendPaise: o.minSpendPaise }];
  }
  if (o.totalLimit !== null && used.all >= o.totalLimit) return ['offer_used_up'];
  if (o.guestLimit === null && o.everyVisits === null) return undefined;
  if (bill.member === null) return ['guest_needed'];
  if (o.guestLimit !== null && used.guest >= o.guestLimit) return ['offer_used'];
  if (o.everyVisits !== null && earnedByVisits(visits, o.everyVisits, used.guest) === 0) {
    return ['too_few_visits', { visits: o.everyVisits }];
  }
  return undefined;
}

async function counts(act: Ask, { member, groupId }: Bill) {
  const used = await countUses(act, member?.id ?? null, groupId);
  const visits =
    member === null ? 0 : ((await countVisits(act, [member.id], groupId)).get(member.id) ?? 0);
  return { usedOf: (id: string) => used.get(id) ?? { all: 0, guest: 0 }, visits };
}

/** When each order was begun, for the hours. An order that cannot be read counts as now. */
export async function orderTimes(
  orders: OrdersOnly,
  orderIds: readonly string[],
  at: Date,
): Promise<Date[]> {
  const times: Date[] = [];
  for (const orderId of orderIds) {
    const answer = await orders.readOrder({ orderId });
    times.push(answer.ok ? new Date(answer.value.begunAt ?? answer.value.placedAt) : at);
  }
  return times.length === 0 ? [at] : times;
}

export async function groupOf(billing: BillingCalls, billId: string | null) {
  if (billId === null) return null;
  const answer = await billing.readBill({ billId });
  return answer.ok ? groupIdOf(billId, answer.value.replaces) : billId;
}

/** The points a guest can use on a bill, with those that the corrected bill used. */
async function pointsFree(act: Act, { member, groupId }: Bill): Promise<number> {
  if (member === null) return 0;
  const has = pointsIn((await openLots(act, [member.id], act.at)).get(member.id) ?? []);
  if (groupId === null) return has;
  const uses = await openUses(act, { groupIds: [groupId] });
  const [p, ids] = [t.picks, uses.filter((u) => u.memberId === member.id).map((u) => u.id)];
  let back = 0;
  for (const id of ids) {
    const [pick] = await act.tx
      .select({ points: p.points })
      .from(p)
      .where(and(eq(p.tenantId, act.session.tenantId), eq(p.id, id)));
    back += pick?.points ?? 0;
  }
  return has + back;
}

/** What can be taken off this bill now. A coupon is not named: the guest has to have its code. */
export async function choicesFor(act: Act, bill: Bill) {
  const { usedOf, visits } = await counts(act, bill);
  const offers = (await listOffers(act))
    .filter((o) => o.kind !== 'coupon')
    .filter((o) => whyNot(o, bill, usedOf(o.terms.offerId), visits) === undefined)
    .map(({ kind, terms }) => ({
      offerId: terms.offerId,
      kind,
      name: terms.name,
      amountPaise: offOf(terms, bill.subtotalPaise).amountPaise,
    }))
    .sort((a, b) => b.amountPaise - a.amountPaise);
  const rules = await newestRules(act);
  const has = Math.max(await pointsFree(act, bill), 0);
  const most = rules === undefined ? 0 : mostPoints(rules, bill.subtotalPaise, has);
  return {
    gifts: bill.member === null ? [] : await giftsFor(act, bill.member, bill),
    offers,
    points:
      rules === undefined || bill.member === null
        ? null
        : {
            has,
            /** 0 when too few, or the bill is too small. */
            most: most < rules.leastPoints ? 0 : most,
            least: rules.leastPoints,
            pointPaise: rules.pointPaise,
          },
  };
}
export type Choices = Awaited<ReturnType<typeof choicesFor>>;

/** The same orders are the same list, whatever order they came in. */
const listOf = (orderIds: readonly string[]): string[] =>
  [...new Set(orderIds.map((orderId) => orderId.toLowerCase()))].sort();
const isSameList = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && a.every((one, i) => one === b[i]);

type PickRow = typeof t.picks.$inferSelect;
export const shownPick = (p: PickRow) => ({
  pickId: p.id,
  name: p.name,
  type: p.discountKind,
  value: p.discountValue,
  amountPaise: p.amountPaise,
  subtotalPaise: p.subtotalPaise,
});
export type ShownPick = ReturnType<typeof shownPick>;

/** Keeps what staff chose, so that the bill can name it by one id that says nothing about the guest. */
export async function makePick(
  act: Act,
  input: PickInput,
  about: Pick<Bill, 'orderedAt' | 'groupId'>,
): Promise<{ pick: PickRow; repeat: boolean }> {
  const { tx, session, at, staffId, deviceId } = act;
  const { tenantId } = session;
  const { id, customerId, subtotalPaise, what } = input;
  const orderIds = listOf(input.orderIds);
  const [earlier] = await tx
    .select()
    .from(t.picks)
    .where(and(eq(t.picks.tenantId, tenantId), eq(t.picks.id, id)));
  if (earlier !== undefined) {
    if (earlier.subtotalPaise !== subtotalPaise || !isSameList(earlier.orderIds, orderIds)) {
      refuse('id_used');
    }
    return { pick: earlier, repeat: true };
  }
  const gift = 'points' in what || 'offerId' in what ? undefined : await findGift(act, what);
  if ('giftId' in what && gift === undefined) throw new AppError('NOT_FOUND');
  // A code says whose it is, so staff need not look for the guest.
  const member =
    customerId !== null
      ? await joinAndLock(act, customerId)
      : gift === undefined
        ? null
        : ((await lockMember(act, { memberId: gift.memberId })) ?? null);
  const bill: Bill = { at, subtotalPaise, member, ...about };
  const values = {
    tenantId,
    id,
    memberId: member?.id ?? null,
    subtotalPaise,
    orderIds,
    pickedAt: at,
  };
  const by = { staffId, deviceId };

  if (gift !== undefined) {
    if (member === null) refuse('code_unknown');
    if (member.id !== gift.memberId) refuse('gift_of_other');
    await checkGift(act, gift, bill);
    const off = offOf(gift, subtotalPaise);
    const [pick] = await tx
      .insert(t.picks)
      .values({
        ...{ ...values, ...by, giftId: gift.id, name: gift.name },
        ...{ discountKind: off.type, discountValue: off.value, amountPaise: off.amountPaise },
      })
      .returning();
    if (pick === undefined) throw new Error('The new pick is not there');
    return { pick, repeat: false };
  }

  if ('points' in what) {
    const rules = await newestRules(act);
    if (rules === undefined) refuse('points_not_set');
    const has = Math.max(await pointsFree(act, bill), 0);
    if (what.points > has) refuse('too_few_points', { points: has });
    if (what.points < rules.leastPoints) refuse('more_points', { least: rules.leastPoints });
    if (what.points > mostPoints(rules, subtotalPaise, has)) refuse('too_many_points');
    const amountPaise = what.points * rules.pointPaise;
    const [pick] = await tx
      .insert(t.picks)
      .values({
        ...values,
        ...by,
        points: what.points,
        name: what.points === 1 ? '1 point' : `${what.points} points`,
        discountKind: 'amount',
        discountValue: amountPaise,
        amountPaise,
      })
      .returning();
    if (pick === undefined) throw new Error('The new pick is not there');
    return { pick, repeat: false };
  }

  const offer = (await listOffers(act)).find((o) =>
    // A coupon only by its code: its id is no secret.
    'code' in what
      ? o.code === what.code
      : 'offerId' in what && o.kind !== 'coupon' && o.terms.offerId === what.offerId,
  );
  if (offer === undefined) {
    if ('code' in what) refuse('code_unknown');
    throw new AppError('NOT_FOUND');
  }
  const { terms } = offer;
  const { usedOf, visits } = await counts(act, bill);
  const no = whyNot(offer, bill, usedOf(terms.offerId), visits);
  if (no !== undefined) refuse(...no);
  const off = offOf(terms, subtotalPaise);
  const [pick] = await tx
    .insert(t.picks)
    .values({
      ...values,
      ...by,
      offerId: terms.offerId,
      termsId: terms.id,
      name: terms.name,
      discountKind: off.type,
      discountValue: off.value,
      amountPaise: off.amountPaise,
    })
    .returning();
  if (pick === undefined) throw new Error('The new pick is not there');
  return { pick, repeat: false };
}

/**
 * The pick, if it may go on a bill now: what was true when it was chosen still is. Lock the guest
 * first. An offer with a limit is locked here, so that two bills cannot both take the last one.
 */
export async function takePick(
  act: Act,
  pickId: string,
  member: Member | null,
  {
    subtotalPaise,
    orderIds,
  }: { readonly subtotalPaise: number; readonly orderIds: readonly string[] },
  groupId: string | null,
): Promise<PickRow> {
  const { tx, session, at } = act;
  const { tenantId } = session;
  const [pick] = await tx
    .select()
    .from(t.picks)
    .where(and(eq(t.picks.tenantId, tenantId), eq(t.picks.id, pickId)));
  const age = pick === undefined ? Infinity : at.getTime() - pick.pickedAt.getTime();
  if (pick === undefined || age > PICK_MS || age < -SLACK_MS) refuse('offer_changed');
  if (pick.subtotalPaise !== subtotalPaise || pick.memberId !== (member?.id ?? null)) {
    refuse('offer_changed');
  }
  if (!isSameList(pick.orderIds, listOf(orderIds))) refuse('offer_changed');
  if (pick.giftId !== null) {
    await lock(act, `gift:${pick.giftId}`);
    const gift = await findGift(act, { giftId: pick.giftId });
    if (gift === undefined) refuse('offer_changed');
    await checkGift(act, gift, { at, subtotalPaise, groupId });
    return pick;
  }
  // Points are counted by whoever takes them off.
  if (pick.offerId === null) return pick;
  await lock(act, `offer:${pick.offerId}`);
  const offer = (await listOffers(act)).find((o) => o.terms.offerId === pick.offerId);
  if (offer === undefined || offer.terms.id !== pick.termsId) refuse('offer_changed');
  // Its hours were looked at for these same orders when it was chosen.
  const bill: Bill = { at, subtotalPaise, member, orderedAt: [], groupId };
  const { usedOf, visits } = await counts(act, bill);
  const no = whyNot(offer, bill, usedOf(pick.offerId), visits);
  if (no !== undefined) refuse(...no);
  return pick;
}

/** The guest of a pick, before anything about it is locked. */
export async function memberOfPick(act: Ask, pickId: string): Promise<Member | null | undefined> {
  const [pick] = await act.tx
    .select({ memberId: t.picks.memberId })
    .from(t.picks)
    .where(and(eq(t.picks.tenantId, act.session.tenantId), eq(t.picks.id, pickId)));
  if (pick === undefined) return undefined;
  return pick.memberId === null ? null : findMember(act, { memberId: pick.memberId });
}
