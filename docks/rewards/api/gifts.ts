import { randomInt } from 'node:crypto';
import { businessDate } from '@flicker/money';
import type { CallInput, rewardsCalls } from '@flicker/schemas';
import { and, asc, eq, gte, isNull, sql } from 'drizzle-orm';
import * as t from '../db/schema';
import { offOf } from '../rules';
import { lock, refuse, type Act, type Member } from './store';

/** A gift belongs to one guest, and its code takes it off one bill. */

export type Gift = typeof t.gifts.$inferSelect;
type Ask = Pick<Act, 'tx' | 'session'>;

/** Without vowels, so that it is no word, and without letters that look like digits. */
const LETTERS = 'BCDFGHJKMNPQRTVWXYZ2346789';
const newCode = () =>
  Array.from({ length: 6 }, () => LETTERS[randomInt(LETTERS.length)] ?? '').join('');
const TRIES = 20;

/** Lock the member first. */
export async function addGift(
  act: Act,
  member: Member,
  { discount, ...input }: Omit<CallInput<typeof rewardsCalls.giveGift>, 'changeId' | 'customerId'>,
): Promise<Gift> {
  const { tx, session, staffId, deviceId, at } = act;
  const { tenantId } = session;
  // A new coupon of the restaurant waits for the same lock, so that no code means two things.
  await lock(act, 'offers');
  for (let i = 0; i < TRIES; i += 1) {
    const code = newCode();
    if (
      (await tx.$count(t.offers, and(eq(t.offers.tenantId, tenantId), eq(t.offers.code, code)))) > 0
    ) {
      continue;
    }
    const [gift] = await tx
      .insert(t.gifts)
      .values({
        ...{ tenantId, id: crypto.randomUUID(), memberId: member.id, code, ...input },
        ...{ discountKind: discount.type, discountValue: discount.value },
        ...{ staffId, deviceId, givenAt: at },
      })
      .onConflictDoNothing()
      .returning();
    if (gift !== undefined) return gift;
  }
  throw new Error('No free code was found for a gift');
}

/** The guest was never told. */
export async function endGift({ tx, session }: Ask, code: string, at: Date): Promise<void> {
  const g = t.gifts;
  await tx
    .update(g)
    .set({ endedAt: at })
    .where(and(eq(g.tenantId, session.tenantId), eq(g.code, code), isNull(g.endedAt)));
}

export async function findGift(
  { tx, session }: Ask,
  by: { readonly code: string } | { readonly giftId: string },
): Promise<Gift | undefined> {
  const g = t.gifts;
  const [row] = await tx
    .select()
    .from(g)
    .where(
      and(
        eq(g.tenantId, session.tenantId),
        'code' in by ? eq(g.code, by.code) : eq(g.id, by.giftId),
      ),
    );
  return row;
}

/** With whole names: alone in a query, a column is written without its table. */
const isUsed = (groupId: string | null) => sql<boolean>`EXISTS (
  SELECT 1 FROM dk_rewards_uses u
   WHERE u.tenant_id = dk_rewards_gifts.tenant_id AND u.gift_id = dk_rewards_gifts.id
     AND (${groupId}::uuid IS NULL OR u.group_id IS DISTINCT FROM ${groupId}::uuid)
     AND NOT EXISTS (SELECT 1 FROM dk_rewards_use_ends e
           WHERE e.tenant_id = u.tenant_id AND e.use_id = u.id))`;

interface GiftBill {
  readonly at: Date;
  readonly subtotalPaise: number;
  /** Of a correction: what the bills before it used is free again. */
  readonly groupId: string | null;
}

/** Refuses a gift that does not fit this bill. */
export async function checkGift({ tx, session }: Ask, gift: Gift, bill: GiftBill): Promise<void> {
  const g = t.gifts;
  const [now] = await tx
    .select({ used: isUsed(bill.groupId), ended: g.endedAt })
    .from(g)
    .where(and(eq(g.tenantId, session.tenantId), eq(g.id, gift.id)));
  if (now?.used !== false) refuse('gift_used');
  if (now.ended !== null) refuse('offer_ended');
  if (businessDate(bill.at) > gift.lastDay) refuse('offer_ended', { day: gift.lastDay });
  if (gift.minSpendPaise !== null && bill.subtotalPaise < gift.minSpendPaise) {
    refuse('spend_too_low', { minSpendPaise: gift.minSpendPaise });
  }
}

/** What this guest can take off the bill without knowing the code: staff have them in front. */
export async function giftsFor(
  { tx, session }: Ask,
  member: Member,
  { at, subtotalPaise, groupId }: GiftBill,
) {
  const g = t.gifts;
  const gifts = await tx
    .select()
    .from(g)
    .where(
      and(
        ...[eq(g.tenantId, session.tenantId), eq(g.memberId, member.id)],
        isNull(g.endedAt),
        gte(g.lastDay, businessDate(at)),
        sql`coalesce(${g.minSpendPaise}, 0) <= ${subtotalPaise}`,
        sql`NOT ${isUsed(groupId)}`,
      ),
    )
    .orderBy(asc(g.lastDay), asc(g.id));
  return gifts.map((gift) => ({
    giftId: gift.id,
    name: gift.name,
    lastDay: gift.lastDay,
    amountPaise: offOf(gift, subtotalPaise).amountPaise,
  }));
}

/** Whether anybody could still bring one. */
export async function hasGifts({ tx, session }: Ask, at: Date): Promise<boolean> {
  const g = t.gifts;
  const [one] = await tx
    .select({ id: g.id })
    .from(g)
    .where(
      and(eq(g.tenantId, session.tenantId), isNull(g.endedAt), gte(g.lastDay, businessDate(at))),
    )
    .limit(1);
  return one !== undefined;
}
