import { businessDate } from '@flicker/money';
import { AppError } from '@flicker/station';
import { getCustomers, standingConsents } from '@flicker/station/customers';
import { and, desc, eq, isNull, sql } from 'drizzle-orm';
import * as t from '../db/schema';
import { MESSAGE_PAISE } from '../automatic';
import { giftWords } from '../gift';
import { isFor, LIMIT_DAYS, OFFER_DAYS, REGULAR } from '../rules';
import type { OfferInput } from './input';
import { newestRules, refuse, type Act, type Giving, type PersonAct, type Rules } from './store';

/** An offer that a manager sends to many guests. Who gets it is settled at once, and it goes later. */

type Look = Pick<Act, 'tx' | 'session' | 'at'>;
/** What the shared number may still send for this restaurant. */
export interface Room {
  readonly connected: boolean;
  /** WhatsApp approved the words of an offer. */
  readonly approved: boolean;
  readonly left: number;
}
interface Reachable {
  readonly guestId: string;
  readonly visits: number;
  readonly lastAt: Date | null;
}
/** Customers asked for at a time, and rows saved at a time. */
const STEP = 500;
const SHOWN = 20;

function* inSteps<T>(all: readonly T[]): Generator<T[]> {
  for (let from = 0; from < all.length; from += STEP) yield all.slice(from, from + STEP);
}

/**
 * Who could get an offer now: they agreed, and had fewer messages than one guest may get. When
 * messages go by themselves, only those who opened the chat. All others would wait for staff.
 */
async function reachable({ tx, session, at }: Look, rules: Rules): Promise<Reachable[]> {
  const { tenantId } = session;
  const now = sql`${at.toISOString()}::timestamptz`;
  const { rows } = await tx.execute<{
    id: string;
    customer_id: string;
    chat: string | null;
    visits: number;
    last_at: string | null;
  }>(sql`
    SELECT g.id, g.customer_id, g.chat_consent_id AS chat, coalesce(v.visits, 0)::int AS visits,
           to_json(v.last_at) #>> '{}' AS last_at
      FROM dk_follow_ups_guests g
      LEFT JOIN (
        SELECT v.guest_id, max(v.visited_at) AS last_at,
               count(DISTINCT v.day) FILTER (
                 WHERE v.visited_at > ${now} - make_interval(days => ${REGULAR.days}::int)) AS visits
          FROM dk_follow_ups_visits v
         WHERE v.tenant_id = ${tenantId} AND v.ended_at IS NULL
         GROUP BY v.guest_id
      ) v ON v.guest_id = g.id
     WHERE g.tenant_id = ${tenantId}
       ${rules.way === 'automatic' ? sql`AND g.chat_consent_id IS NOT NULL` : sql``}
       AND (SELECT count(*) FROM dk_follow_ups_messages m
             WHERE m.tenant_id = ${tenantId} AND m.guest_id = g.id
               AND m.state IN ('open', 'sent', 'failed')
               AND m.begun_at > ${now} - make_interval(days => ${LIMIT_DAYS}::int)
           ) < ${rules.mostMessages}
     ORDER BY g.id`);
  const found: Reachable[] = [];
  for (const some of inSteps(rows)) {
    const people = await getCustomers(
      tx,
      tenantId,
      some.map((r) => r.customer_id),
    );
    const agreed = new Set(people.filter((p) => p.messages.agreed).map((p) => p.id));
    const chats =
      rules.way === 'automatic'
        ? await standingConsents(
            tx,
            tenantId,
            some.flatMap((r) => r.chat ?? []),
          )
        : undefined;
    for (const r of some) {
      if (!agreed.has(r.customer_id)) continue;
      if (chats !== undefined && !chats.has(r.chat ?? '')) continue;
      const lastAt = r.last_at === null ? null : new Date(r.last_at);
      found.push({ guestId: r.id, visits: r.visits, lastAt });
    }
  }
  return found;
}

/** What a manager sees before choosing: how many guests each choice reaches, and what it costs. */
export async function planOffers(look: Look & Giving, room: Room) {
  const rules = await newestRules(look);
  const guests = await reachable(look, rules);
  return {
    way: rules.way,
    /** Rewards is on. Without it nobody could use the code. */
    canGive: (await look.rewards.canGive({})).ok,
    ...room,
    /** Of one message. Staff send theirs for nothing. */
    messagePaise: rules.way === 'automatic' ? MESSAGE_PAISE : 0,
    counts: t.AUDIENCES.map((audience) => ({
      audience,
      guests: guests.filter((g) => isFor(audience, g, look.at)).length,
    })),
  };
}
export type OfferPlan = Awaited<ReturnType<typeof planOffers>>;

/** Settles who gets it. Each message is checked again when it goes, so a stop still counts. */
export async function beginOffer(
  act: PersonAct,
  { id, audience, gift, guests: shown }: OfferInput,
  room: Room,
): Promise<{ repeat: boolean }> {
  const { tx, session, at, staffId } = act;
  const { tenantId } = session;
  const o = t.offers;
  const added = await tx
    .insert(o)
    .values({ tenantId, id, audience, gift, staffId, begunAt: at })
    .onConflictDoNothing()
    .returning({ id: o.id });
  if (added.length === 0) return { repeat: true };
  if (!(await act.rewards.canGive({})).ok) refuse('no_gifts');
  const rules = await newestRules(act);
  const wanted = (await reachable(act, rules)).filter((g) => isFor(audience, g, at));
  // Never more than the manager saw and said yes to.
  if (wanted.length > shown) refuse('more_guests');
  if (wanted.length === 0) refuse('no_guests');
  if (rules.way === 'automatic') {
    if (!room.connected) refuse('not_connected');
    if (!room.approved) refuse('not_approved');
    if (wanted.length > room.left) refuse('over_limit');
  }
  for (const some of inSteps(wanted)) {
    await tx.insert(t.offerGuests).values(
      some.map(({ guestId }) => ({
        ...{ tenantId, id: crypto.randomUUID(), offerId: id, guestId },
      })),
    );
  }
  await act.log({
    action: 'follow_ups.offer_begun',
    recordId: id,
    details: { audience, guests: wanted.length },
  });
  return { repeat: false };
}

export async function stopOffer(act: PersonAct, offerId: string): Promise<{ repeat: boolean }> {
  const { tx, session, at } = act;
  const o = t.offers;
  const mine = and(eq(o.tenantId, session.tenantId), eq(o.id, offerId));
  const stopped = await tx
    .update(o)
    .set({ stoppedAt: at })
    .where(and(mine, isNull(o.stoppedAt)))
    .returning({ id: o.id });
  if (stopped.length > 0) {
    await act.log({ action: 'follow_ups.offer_stopped', recordId: offerId });
    return { repeat: false };
  }
  if ((await tx.$count(o, mine)) === 0) throw new AppError('NOT_FOUND');
  return { repeat: true };
}

/** The last offers, and how far each has come. */
export async function listOffers({ tx, session, at }: Look) {
  const o = t.offers;
  const offers = await tx
    .select()
    .from(o)
    .where(eq(o.tenantId, session.tenantId))
    .orderBy(desc(o.begunAt), desc(o.createdAt), desc(o.id))
    .limit(SHOWN);
  const { rows } = await tx.execute<{ id: string; guests: number; sent: number }>(sql`
    SELECT w.offer_id AS id, count(*)::int AS guests,
           count(*) FILTER (WHERE EXISTS (
             SELECT 1 FROM dk_follow_ups_messages m
              WHERE m.tenant_id = w.tenant_id AND m.offer_id = w.offer_id
                AND m.guest_id = w.guest_id AND m.state = 'sent'))::int AS sent
      FROM dk_follow_ups_offer_guests w
     WHERE w.tenant_id = ${session.tenantId}
       AND w.offer_id = ANY(${`{${offers.map((one) => one.id).join(',')}}`}::uuid[])
     GROUP BY w.offer_id`);
  const counts = new Map(rows.map((r) => [r.id, r]));
  const end = at.getTime() - OFFER_DAYS * 86_400_000;
  return offers.map(({ id, audience, gift, begunAt, stoppedAt }) => ({
    ...{ id, audience, words: giftWords(gift), day: businessDate(begunAt) },
    guests: counts.get(id)?.guests ?? 0,
    sent: counts.get(id)?.sent ?? 0,
    state:
      stoppedAt !== null
        ? ('stopped' as const)
        : begunAt.getTime() <= end
          ? ('ended' as const)
          : ('going' as const),
  }));
}
export type ShownOffer = Awaited<ReturnType<typeof listOffers>>[number];
