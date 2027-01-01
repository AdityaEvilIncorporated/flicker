import type { TenantSession, Tx } from '@flicker/db';
import { businessDate } from '@flicker/money';
import { AppError } from '@flicker/station';
import type { Activity } from '@flicker/station/activity';
import { getCustomers, holdCustomer, type CustomerRef } from '@flicker/station/customers';
import { and, desc, eq, inArray, sql, type SQL } from 'drizzle-orm';
import * as t from '../db/schema';
import type { CardRef } from '../offline-bodies';
import { birthdayNow } from './days';

/** Leaves the transaction, so that a refused change keeps nothing. */
export class Refused extends Error {
  constructor(readonly refusal: Readonly<Record<string, unknown>> & { readonly reason: string }) {
    super('The change was refused');
  }
}
export function refuse(reason: string, details: Readonly<Record<string, unknown>> = {}): never {
  throw new Refused({ reason, ...details });
}

/** One change, by whoever makes it, in one transaction. */
export interface Act {
  readonly tx: Tx;
  readonly session: TenantSession;
  /** When it was done. Without internet, by the device's clock. */
  readonly at: Date;
  /** When it is saved. */
  readonly now: Date;
  readonly offline: boolean;
  /** Null for an owner who signed in by email. The activity log then says who. */
  readonly staffId: string | null;
  readonly deviceId: string | null;
  readonly log: (activity: Omit<Activity, 'approvedBy'>, approvedBy?: string) => Promise<void>;
}

export type Rules = typeof t.rules.$inferSelect;
export type Card = typeof t.cards.$inferSelect;
export type Stamp = typeof t.stamps.$inferSelect;

/** What counts now. Undefined until the restaurant has set its card. */
export async function newestRules(tx: Tx, session: TenantSession): Promise<Rules | undefined> {
  const [row] = await tx
    .select()
    .from(t.rules)
    .where(eq(t.rules.tenantId, session.tenantId))
    .orderBy(desc(t.rules.createdAt), desc(t.rules.id))
    .limit(1);
  return row;
}

const cardWhere = (ref: CardRef | { readonly customerId: string }): SQL =>
  'cardId' in ref
    ? eq(t.cards.id, ref.cardId)
    : 'code' in ref
      ? eq(t.cards.code, ref.code)
      : eq(t.cards.customerId, ref.customerId);

export async function findCard(
  tx: Tx,
  { tenantId }: TenantSession,
  ref: CardRef | { readonly customerId: string },
): Promise<Card | undefined> {
  const [card] = await tx
    .select()
    .from(t.cards)
    .where(and(eq(t.cards.tenantId, tenantId), cardWhere(ref)));
  return card;
}

/**
 * The card, kept from every other change until this one is saved. The customer is held first, in the
 * order in which deleting them takes the same locks. The card of a deleted customer is not found.
 */
export async function lockCard({ tx, session }: Act, ref: CardRef): Promise<Card> {
  const { tenantId } = session;
  const card = await findCard(tx, session, ref);
  if (card === undefined) throw new AppError('NOT_FOUND');
  await holdCustomer(tx, tenantId, card.customerId);
  const [locked] = await tx
    .select()
    .from(t.cards)
    .where(and(eq(t.cards.tenantId, tenantId), eq(t.cards.id, card.id)))
    .for('update');
  if (locked === undefined) throw new AppError('NOT_FOUND');
  return locked;
}

/**
 * A stamp `s` that was not taken back, nor lost with a reward that was taken back by hand. Such a
 * reward gives no stamps back (`stamps_back` 0), so its stamps count for nothing from then on, and
 * taking one of them back as well changes nothing.
 */
const STILL_COUNTS = sql`(
  NOT EXISTS (SELECT 1 FROM dk_punch_card_taken_back b
    WHERE b.tenant_id = s.tenant_id AND b.stamp_id = s.id)
  AND NOT EXISTS (SELECT 1 FROM dk_punch_card_taken_back b
    JOIN dk_punch_card_rewards r ON r.tenant_id = b.tenant_id AND r.id = b.reward_id
    WHERE b.tenant_id = s.tenant_id AND b.card_id = s.card_id AND b.stamps_back = 0
      AND s.id = ANY(r.stamp_ids)))`;

/**
 * How many stamps count on each card now: those that still count, less what the rewards cost that were
 * not taken back. Below zero when a stamp was taken back after its reward was used: the next ones make
 * up for it.
 */
export async function countStamps(
  tx: Tx,
  { tenantId }: TenantSession,
  cardIds: readonly string[],
): Promise<Map<string, number>> {
  if (cardIds.length === 0) return new Map();
  const ids = sql`${`{${cardIds.join(',')}}`}::uuid[]`;
  const { rows } = await tx.execute<{ id: string; count: number }>(sql`
    SELECT c.id, (
        (SELECT count(*) FROM dk_punch_card_stamps s
          WHERE s.tenant_id = c.tenant_id AND s.card_id = c.id AND ${STILL_COUNTS})
      - (SELECT coalesce(sum(r.stamps_used), 0) FROM dk_punch_card_rewards r
          WHERE r.tenant_id = c.tenant_id AND r.card_id = c.id
            AND NOT EXISTS (SELECT 1 FROM dk_punch_card_taken_back b
              WHERE b.tenant_id = r.tenant_id AND b.reward_id = r.id)))::int AS count
      FROM dk_punch_card_cards c
     WHERE c.tenant_id = ${tenantId} AND c.id = ANY(${ids})`);
  return new Map(rows.map((r) => [r.id, r.count]));
}

/** The stamps that count and are in no reward, the oldest first. */
export async function looseStamps(
  tx: Tx,
  { tenantId }: TenantSession,
  cardId: string,
): Promise<string[]> {
  const { rows } = await tx.execute<{ id: string }>(sql`
    SELECT s.id FROM dk_punch_card_stamps s
     WHERE s.tenant_id = ${tenantId} AND s.card_id = ${cardId} AND ${STILL_COUNTS}
       AND NOT EXISTS (SELECT 1 FROM dk_punch_card_rewards r
         WHERE r.tenant_id = s.tenant_id AND r.card_id = s.card_id AND s.id = ANY(r.stamp_ids)
           AND NOT EXISTS (SELECT 1 FROM dk_punch_card_taken_back b
             WHERE b.tenant_id = r.tenant_id AND b.reward_id = r.id))
     ORDER BY s.created_at, s.id`);
  return rows.map((r) => r.id);
}

export type RewardState = 'open' | 'used' | 'expired' | 'taken_back';
export interface Reward {
  readonly id: string;
  readonly cardId: string;
  readonly kind: t.RewardKind;
  readonly words: string;
  readonly stampsUsed: number;
  readonly earnedAt: string;
  /** The last day in India it can be used. Null: for ever. */
  readonly lastDay: string | null;
  readonly state: RewardState;
  readonly usedAt: string | null;
  /** Who gave it out. Null also when an owner did who signed in by email. */
  readonly usedByStaffId: string | null;
  readonly takenBack: { readonly at: string; readonly reason: t.Reason } | null;
}

/** The newest first, each with what became of it. */
export async function findRewards(
  tx: Tx,
  { tenantId }: TenantSession,
  now: Date,
  where: SQL | undefined,
  limit?: number,
): Promise<Reward[]> {
  const [r, u, b] = [t.rewards, t.uses, t.takenBack];
  const found = tx
    .select({ reward: r, use: u, back: b })
    .from(r)
    .leftJoin(u, and(eq(u.tenantId, r.tenantId), eq(u.rewardId, r.id)))
    .leftJoin(b, and(eq(b.tenantId, r.tenantId), eq(b.rewardId, r.id)))
    .where(and(eq(r.tenantId, tenantId), where))
    .orderBy(desc(r.createdAt), desc(r.id));
  const rows = await (limit === undefined ? found : found.limit(limit));
  const today = businessDate(now);
  return rows.map(({ reward, use, back }) => ({
    id: reward.id,
    cardId: reward.cardId,
    kind: reward.kind,
    words: reward.words,
    stampsUsed: reward.stampsUsed,
    earnedAt: reward.earnedAt.toISOString(),
    lastDay: reward.lastDay,
    state:
      back !== null
        ? 'taken_back'
        : use !== null
          ? 'used'
          : reward.lastDay !== null && reward.lastDay < today
            ? 'expired'
            : 'open',
    usedAt: use?.usedAt.toISOString() ?? null,
    usedByStaffId: use?.staffId ?? null,
    takenBack: back === null ? null : { at: back.takenBackAt.toISOString(), reason: back.reason },
  }));
}

/** Rewards that were neither used nor taken back, also expired ones. */
export const isUnused: SQL = sql`(
  NOT EXISTS (SELECT 1 FROM dk_punch_card_uses u
    WHERE u.tenant_id = ${t.rewards.tenantId} AND u.reward_id = ${t.rewards.id})
  AND NOT EXISTS (SELECT 1 FROM dk_punch_card_taken_back b
    WHERE b.tenant_id = ${t.rewards.tenantId} AND b.reward_id = ${t.rewards.id}))`;

/** Rewards that can be used today, for `findRewards`. */
export const isOpen = (now: Date): SQL =>
  sql`((${t.rewards.lastDay} IS NULL OR ${t.rewards.lastDay} >= ${businessDate(now)}) AND ${isUnused})`;

export const shownRules = (rules: Rules) => ({
  rulesId: rules.id,
  active: rules.active,
  stampsNeeded: rules.stampsNeeded,
  reward: rules.reward,
  minSpendPaise: rules.minSpendPaise,
  rewardDays: rules.rewardDays,
  theme: rules.theme,
  birthday:
    rules.birthdayReward === null || rules.birthdayDays === null
      ? null
      : { reward: rules.birthdayReward, days: rules.birthdayDays },
});

export interface CardView {
  readonly cardId: string;
  readonly customerId: string;
  readonly name: string | null;
  readonly hasPhone: boolean;
  readonly deleted: boolean;
  readonly birthday: string | null;
  readonly code: string;
  /** Null until the restaurant has set its card. */
  readonly stampsNeeded: number | null;
  readonly stamps: number;
  readonly rewards: readonly Reward[];
  /** A birthday treat can be given today, and was not yet. */
  readonly birthdayTreat: boolean;
}

/** Cards as staff see them. Check `customers.use` on the address: these have names. */
export async function viewCards(
  tx: Tx,
  session: TenantSession,
  cards: readonly Card[],
  now: Date,
): Promise<CardView[]> {
  if (cards.length === 0) return [];
  const rules = await newestRules(tx, session);
  const ids = cards.map((c) => c.id);
  const counts = await countStamps(tx, session, ids);
  const people = new Map<string, CustomerRef>(
    (
      await getCustomers(
        tx,
        session.tenantId,
        cards.map((c) => c.customerId),
      )
    ).map((p) => [p.id, p]),
  );
  const open = await findRewards(
    tx,
    session,
    now,
    and(inArray(t.rewards.cardId, ids), isOpen(now)),
  );
  const treated = await lastTreats(tx, session, ids);
  return cards.map((card) => {
    const person = people.get(card.customerId);
    return {
      cardId: card.id,
      customerId: card.customerId,
      name: person?.name ?? null,
      hasPhone: person?.hasPhone ?? false,
      deleted: person?.deleted ?? true,
      birthday: card.birthday,
      code: card.code,
      stampsNeeded: rules?.stampsNeeded ?? null,
      stamps: Math.max(counts.get(card.id) ?? 0, 0),
      rewards: open.filter((r) => r.cardId === card.id),
      birthdayTreat:
        rules !== undefined && treatDue(rules, card, treated.get(card.id), now) !== undefined,
    };
  });
}

/** When each card had its last birthday treat, also one that was taken back. */
export async function lastTreats(
  tx: Tx,
  { tenantId }: TenantSession,
  cardIds: readonly string[],
): Promise<Map<string, Date>> {
  const r = t.rewards;
  const rows = await tx
    .selectDistinctOn([r.cardId], { cardId: r.cardId, earnedAt: r.earnedAt })
    .from(r)
    .where(and(eq(r.tenantId, tenantId), eq(r.kind, 'birthday'), inArray(r.cardId, [...cardIds])))
    .orderBy(r.cardId, desc(r.earnedAt));
  return new Map(rows.map((row) => [row.cardId, row.earnedAt]));
}

/**
 * Real birthdays are at least 334 days apart, whichever of up to 31 days each treat was given on. A
 * birthday that was changed must not bring a second treat sooner.
 */
const DAYS_BETWEEN_TREATS = 330;

/** The treat that can be given now, or undefined. */
export function treatDue(rules: Rules, card: Card, last: Date | undefined, now: Date) {
  const { active, birthdayReward: words, birthdayDays: days } = rules;
  if (!active || words === null || days === null || card.birthday === null) return undefined;
  if (last !== undefined && now.getTime() - last.getTime() < DAYS_BETWEEN_TREATS * 86_400_000) {
    return undefined;
  }
  const birthday = birthdayNow(businessDate(now), card.birthday, days);
  return birthday === undefined ? undefined : { words, ...birthday };
}
