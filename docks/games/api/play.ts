import { createHash } from 'node:crypto';
import { businessDate } from '@flicker/money';
import { AppError } from '@flicker/station';
import { newPublicCode } from '@flicker/station/public';
import { and, eq, inArray, sql } from 'drizzle-orm';
import * as t from '../db/schema';
import { addDays, drawnPrize, inARow, isLeft, stillHolds } from '../rules';
import { runningGames, spendIsEnough, type Running, type Terms } from './games';
import type { BillRef, EndVisitInput, VisitInput } from './input';
import {
  billThatCounts,
  earlierVisit,
  endWin,
  findMember,
  findWins,
  groupIdOf,
  joinAndLock,
  lock,
  lockMember,
  netPaise,
  openVisits,
  refuse,
  Refused,
  type Act,
  type Ask,
  type Bill,
  type Card,
  type Member,
  type Others,
  type PersonAct,
  type Visit,
} from './store';

/** What a paid bill brings: a scratch card, a visit of a guest, and a friend who was brought. */

/** Older bills bring nothing, so that nobody can play for all of last year at once. */
const BILL_DAYS = 2;

/** A bill that may be played for, whether or not it was already. */
export type Playable = Pick<Bill, 'groupId' | 'referenceMark' | 'day' | 'spentPaise'>;

/** Refuses a bill that is not there, void, given back, not paid or too old. */
export async function playable(act: Act, others: Others, ref: BillRef): Promise<Playable> {
  const { billing, payments } = others;
  const today = businessDate(act.at);
  if ('reference' in ref) {
    // With Billing on, a typed number could play for a bill that is played for by itself.
    const making = await billing.isMakingBills({});
    if (making.ok) refuse('bill_needed');
    if (making.refusal.reason !== 'not_available') refuse('bills_unavailable');
    const referenceMark = createHash('sha256')
      .update(`${act.session.tenantId} ${ref.reference}`)
      .digest('hex')
      .slice(0, 16);
    return { groupId: null, referenceMark, day: today, spentPaise: ref.spentPaise };
  }
  const bill = await billThatCounts(billing, ref.billId);
  if (bill === undefined) refuse('bill_missing');
  if (bill.isVoid) refuse('bill_void');
  const spentPaise = netPaise(bill);
  if (spentPaise === 0) refuse('bill_nothing');
  const taking = await payments.isTakingPayments({});
  // Without Payments, staff give out a card once they have the money.
  if (taking.ok) {
    const paid = await payments.readPaid({ billId: bill.billId });
    if (!paid.ok || !paid.value.isPaid) refuse('bill_not_paid');
  }
  if (bill.day < addDays(today, -BILL_DAYS)) refuse('bill_old');
  return {
    groupId: groupIdOf(bill.billId, bill.replaces),
    referenceMark: null,
    day: bill.day,
    spentPaise,
  };
}

export async function findBill({ tx, session }: Ask, about: Playable): Promise<Bill | undefined> {
  const b = t.bills;
  const [row] = await tx
    .select()
    .from(b)
    .where(
      and(
        eq(b.tenantId, session.tenantId),
        about.groupId !== null
          ? eq(b.groupId, about.groupId)
          : and(eq(b.day, about.day), eq(b.referenceMark, about.referenceMark ?? '')),
      ),
    );
  return row;
}

/** Locks the bill, checks it while nobody else can play for it, and keeps it. */
async function openBill(act: Act, others: Others, ref: BillRef): Promise<Bill> {
  const first = await playable(act, others, ref);
  await lock(act, `bill:${first.groupId ?? `${first.day}:${first.referenceMark}`}`);
  // It may have been corrected or voided while this waited.
  const about = 'billId' in ref ? await playable(act, others, ref) : first;
  const before = await findBill(act, about);
  if (before !== undefined) return before;
  const [added] = await act.tx
    .insert(t.bills)
    .values({
      ...{ tenantId: act.session.tenantId, id: crypto.randomUUID(), ...about },
      ...{ staffId: act.staffId, deviceId: act.deviceId },
    })
    .returning();
  if (added === undefined) throw new AppError('CONFLICT');
  return added;
}

/** The games that run, kept so that no other bill can take the same last prize. */
async function lockGame(act: Act, kind: t.Kind): Promise<Running | undefined> {
  await lock(act, `game:${kind}`);
  return (await runningGames(act, act.at)).get(kind);
}

async function addWin(
  act: Act,
  terms: Terms,
  prize: t.Prize,
  by:
    | { readonly cardId: string }
    | { readonly memberId: string; readonly visitId: string; readonly throughDay?: string },
): Promise<void> {
  const { tx, session, at } = act;
  await tx.insert(t.wins).values({
    ...{ tenantId: session.tenantId, id: crypto.randomUUID() },
    ...{ gameId: terms.gameId, termsId: terms.id, kind: terms.kind },
    ...{ prizeId: prize.id, name: prize.name, costPaise: prize.costPaise },
    ...{ lastDay: addDays(businessDate(at), terms.prizeDays), wonAt: at },
    ...by,
  });
}

// Scratch cards

export async function cardOfBill({ tx, session }: Ask, billId: string): Promise<Card | undefined> {
  const c = t.cards;
  const [row] = await tx
    .select()
    .from(c)
    .where(and(eq(c.tenantId, session.tenantId), eq(c.billId, billId)));
  return row;
}

/** The one card of a bill. Asked again, it is the same card: nobody draws twice. */
export async function playCard(
  act: PersonAct,
  others: Others,
  { id, bill: ref }: { readonly id: string; readonly bill: BillRef },
  draw: () => number,
): Promise<{ readonly card: Card; readonly repeat: boolean }> {
  const { tx, session, at, staffId, deviceId } = act;
  const bill = await openBill(act, others, ref);
  const before = await cardOfBill(act, bill.id);
  if (before !== undefined) return { card: before, repeat: true };
  const game = await lockGame(act, 'scratch');
  if (game === undefined) refuse('game_over');
  const { terms, taken } = game;
  if (!spendIsEnough(terms, bill.spentPaise)) refuse('spend_too_low');
  const drawn = draw();
  const [card] = await tx
    .insert(t.cards)
    .values({
      ...{ tenantId: session.tenantId, id, billId: bill.id, termsId: terms.id },
      ...{ code: newPublicCode(), drawn, staffId, deviceId, playedAt: at },
    })
    .onConflictDoNothing()
    .returning();
  if (card === undefined) refuse('id_used');
  const prize = drawnPrize(terms.prizes, drawn);
  // A prize that is all won, or does not fit in the budget, wins nothing. The card says what is left.
  if (prize !== undefined && isLeft(prize, terms.budgetPaise, taken)) {
    await addWin(act, terms, prize, { cardId: card.id });
  }
  // Without the result: staff who read the log could pick the winning ones.
  await act.log({ action: 'games.card_given', recordId: card.id });
  return { card, repeat: false };
}

// Guests

/** The days on which this guest came, as far as they count for a streak. */
export const streakDays = (
  terms: Terms,
  visits: readonly { readonly day: string; readonly spentPaise: number }[],
): string[] =>
  visits
    .filter((v) => v.day >= terms.firstDay && spendIsEnough(terms, v.spentPaise))
    .map((v) => v.day);

/** Up to when visits brought a prize already, whether or not it was collected. */
export async function usedThrough(act: Ask, memberId: string): Promise<string | null> {
  const { rows } = await act.tx.execute<{ day: string | null }>(sql`
    SELECT max(w.through_day)::text AS day
      FROM dk_games_wins w
      LEFT JOIN dk_games_win_ends e ON e.tenant_id = w.tenant_id AND e.win_id = w.id
     WHERE w.tenant_id = ${act.session.tenantId} AND w.member_id = ${memberId}
       AND w.kind = 'streak' AND (e.why IS NULL OR e.why = 'given')`);
  return rows[0]?.day ?? null;
}

/** Gives the prize of a streak, if this guest has just completed one. Lock the guest first. */
async function settleStreak(act: Act, member: Member): Promise<void> {
  const game = await lockGame(act, 'streak');
  if (game === undefined) return;
  const { terms } = game;
  const [prize] = terms.prizes;
  if (terms.every === null || terms.times === null || prize === undefined) return;
  const visits = await openVisits(act, { memberId: member.id });
  const days = streakDays(terms, visits);
  const { count } = inARow(days, terms.every, await usedThrough(act, member.id));
  if (count < terms.times) return;
  const throughDay = days.reduce((a, b) => (a > b ? a : b));
  const visit = visits.findLast((v) => v.day === throughDay);
  if (visit === undefined) return;
  await addWin(act, terms, prize, { memberId: member.id, visitId: visit.id, throughDay });
}

/** Takes back a streak's prize that is not handed over, if a visit it was for does not count now. */
async function checkStreaks(act: Act, memberId: string, why: t.WinEnd): Promise<void> {
  const open = (await findWins(act, eq(t.wins.memberId, memberId))).filter(
    (w) => w.kind === 'streak' && w.ended === null,
  );
  if (open.length === 0) return;
  const days = (await openVisits(act, { memberId })).map((v) => v.day);
  const rows = await act.tx
    .select({ id: t.terms.id, every: t.terms.every, times: t.terms.times })
    .from(t.terms)
    .where(
      and(
        eq(t.terms.tenantId, act.session.tenantId),
        inArray(
          t.terms.id,
          open.map((w) => w.termsId),
        ),
      ),
    );
  for (const win of open) {
    const { every = null, times = null } = rows.find((r) => r.id === win.termsId) ?? {};
    if (every === null || times === null || win.throughDay === null) continue;
    if (!stillHolds(days, { every, times }, win.throughDay)) await endWin(act, win.id, why);
  }
}

/** How many friends of this guest came in this game and still count. */
export async function friendsOf(act: Ask, memberId: string, gameId: string): Promise<number> {
  const { rows } = await act.tx.execute<{ n: number }>(sql`
    SELECT count(*)::int AS n FROM dk_games_referrals r
     WHERE r.tenant_id = ${act.session.tenantId} AND r.member_id = ${memberId}
       AND r.game_id = ${gameId}
       AND NOT EXISTS (SELECT 1 FROM dk_games_visit_ends x
                        WHERE x.tenant_id = r.tenant_id AND x.visit_id = r.visit_id)`);
  return rows[0]?.n ?? 0;
}

/** A prize for both, for a friend's first bill. Lock both guests first. */
async function bringFriend(act: Act, host: Member, friend: Member, visit: Visit, spent: number) {
  const game = await lockGame(act, 'referral');
  if (game === undefined) refuse('game_over');
  const { terms } = game;
  if (!spendIsEnough(terms, spent)) refuse('spend_too_low');
  if ((await openVisits(act, { memberId: friend.id })).some((v) => v.id !== visit.id)) {
    refuse('not_new');
  }
  if ((await friendsOf(act, host.id, terms.gameId)) >= (terms.mostFriends ?? 0)) {
    refuse('enough_friends');
  }
  await act.tx.insert(t.referrals).values({
    ...{ tenantId: act.session.tenantId, id: crypto.randomUUID(), gameId: terms.gameId },
    ...{ memberId: host.id, friendId: friend.id, visitId: visit.id },
  });
  for (const prize of terms.prizes) {
    const memberId = prize.who === 'friend' ? friend.id : host.id;
    await addWin(act, terms, prize, { memberId, visitId: visit.id });
  }
}

export interface Noted {
  readonly memberId: string;
  readonly repeat: boolean;
}

/** Notes whose bill this is. It may complete a streak, or be a friend's first one. */
export async function noteGuest(act: PersonAct, others: Others, input: VisitInput): Promise<Noted> {
  const { tx, session, at, staffId, deviceId } = act;
  const { id, customerId, invitedBy } = input;
  const bill = await openBill(act, others, input.bill);
  const host = invitedBy === null ? undefined : await findMember(act, { inviteCode: invitedBy });
  if (invitedBy !== null && host === undefined) refuse('invite_unknown');
  if (host?.customerId === customerId) refuse('own_invite');
  // Two guests are locked in the order of their customers' ids, so that two bills never wait for each other.
  let member: Member;
  if (host !== undefined && host.customerId < customerId) {
    if ((await lockMember(act, { memberId: host.id })) === undefined) refuse('invite_unknown');
    member = await joinAndLock(act, customerId);
  } else {
    member = await joinAndLock(act, customerId);
    if (host && !(await lockMember(act, { memberId: host.id }))) refuse('invite_unknown');
  }
  const [now] = await openVisits(act, { billId: bill.id });
  if (now !== undefined) {
    if (now.memberId !== member.id) refuse('other_guest');
    if (now.id !== id && invitedBy !== null) refuse('already_noted');
    return { memberId: member.id, repeat: true };
  }
  if ((await earlierVisit(act, id)) !== undefined) refuse('id_used');
  const v = t.visits;
  const turns = await tx.$count(v, and(eq(v.tenantId, session.tenantId), eq(v.billId, bill.id)));
  const [visit] = await tx
    .insert(v)
    .values({
      ...{ tenantId: session.tenantId, id, billId: bill.id, memberId: member.id },
      ...{ turn: turns + 1, staffId, deviceId, visitedAt: at },
    })
    .onConflictDoNothing()
    .returning();
  if (visit === undefined) refuse('id_used');
  // Both games in one order, here and everywhere: two bills never wait for each other's game.
  if (host !== undefined) await bringFriend(act, host, member, visit, bill.spentPaise);
  await settleStreak(act, member);
  await act.log({
    action: 'games.guest_noted',
    recordId: visit.id,
    details: { guest: member.id, ...(host === undefined ? {} : { broughtBy: host.id }) },
  });
  return { memberId: member.id, repeat: false };
}

/** The visit does not count. What it brought goes, unless it was handed over. */
async function endVisit(
  act: Act,
  visit: Visit,
  reason: t.EndReason,
  { id = crypto.randomUUID(), approvedBy }: { id?: string; approvedBy?: string | undefined } = {},
): Promise<void> {
  const { tx, session, at, staffId, deviceId } = act;
  await tx.insert(t.visitEnds).values({
    ...{ tenantId: session.tenantId, id, visitId: visit.id, reason },
    ...{ staffId, deviceId, approvedBy: approvedBy ?? null, endedAt: at },
  });
  const why = reason === 'bill_void' ? 'bill_void' : 'guest_removed';
  for (const win of await findWins(act, eq(t.wins.visitId, visit.id))) {
    // Another visit of the same week may still hold up a streak.
    if (win.kind === 'referral' && win.ended === null) await endWin(act, win.id, why);
  }
  await checkStreaks(act, visit.memberId, why);
}

/** Noted for the wrong guest. What came of it goes, and the bill can be noted again. */
export async function removeVisit(
  act: PersonAct,
  visitId: string,
  { id, reason, approvalId }: EndVisitInput,
  approve: (approvalId: string | null, recordId: string) => Promise<string | undefined>,
): Promise<Noted> {
  const { tx, session } = act;
  const found = await earlierVisit(act, visitId);
  if (found === undefined) throw new AppError('NOT_FOUND');
  const [bill] = await tx
    .select()
    .from(t.bills)
    .where(and(eq(t.bills.tenantId, session.tenantId), eq(t.bills.id, found.billId)));
  if (bill === undefined) throw new AppError('NOT_FOUND');
  await lock(act, `bill:${bill.groupId ?? `${bill.day}:${bill.referenceMark}`}`);
  const member = await lockMember(act, { memberId: found.memberId });
  if (member === undefined) throw new AppError('NOT_FOUND');
  const e = t.visitEnds;
  const [earlier] = await tx
    .select()
    .from(e)
    .where(and(eq(e.tenantId, session.tenantId), eq(e.visitId, visitId)));
  if (earlier !== undefined) {
    if (earlier.id === id) return { memberId: member.id, repeat: true };
    refuse('already_removed');
  }
  const approvedBy = await approve(approvalId, visitId);
  await endVisit(act, found, reason, { id, approvedBy });
  await act.log(
    { action: 'games.guest_removed', recordId: visitId, details: { guest: member.id, reason } },
    approvedBy,
  );
  return { memberId: member.id, repeat: false };
}

/**
 * A bill changed. When it is void or given back whole, what was played for it does not count, but
 * for prizes that were handed over. True when something may have changed here.
 */
export async function lookAgain(
  act: Act,
  billing: Others['billing'],
  billId: string,
): Promise<boolean> {
  const found = await billThatCounts(billing, billId);
  if (found === undefined) return false;
  const groupId = groupIdOf(found.billId, found.replaces);
  await lock(act, `bill:${groupId}`);
  const bill = (await billThatCounts(billing, billId)) ?? found;
  if (!bill.isVoid && !(bill.refundedPaise > 0 && netPaise(bill) === 0)) return false;
  const [played] = await act.tx
    .select()
    .from(t.bills)
    .where(and(eq(t.bills.tenantId, act.session.tenantId), eq(t.bills.groupId, groupId)));
  if (played === undefined) return false;
  const card = await cardOfBill(act, played.id);
  if (card !== undefined) {
    for (const win of await findWins(act, eq(t.wins.cardId, card.id))) {
      if (win.ended === null) await endWin(act, win.id, 'bill_void');
    }
  }
  for (const visit of await openVisits(act, { billId: played.id })) {
    // Undefined when the guest was deleted. The prize of a friend who was brought goes all the same.
    await lockMember(act, { memberId: visit.memberId });
    await endVisit(act, visit, 'bill_void');
  }
  return true;
}

// Handing over

/** Undefined too when Billing is not there any more: the guest still gets what they won. */
async function billIfThere({ billing }: Others, billId: string) {
  try {
    return await billThatCounts(billing, billId);
  } catch (err) {
    if (err instanceof Refused) return undefined;
    throw err;
  }
}

/** The prize is handed over, once. */
export async function giveWin(
  act: PersonAct,
  others: Others,
  winId: string,
  id: string,
): Promise<{ readonly repeat: boolean }> {
  const { tx, session } = act;
  const [win] = await findWins(act, eq(t.wins.id, winId));
  if (win === undefined) throw new AppError('NOT_FOUND');
  const e = t.winEnds;
  const [earlier] = await tx
    .select()
    .from(e)
    .where(and(eq(e.tenantId, session.tenantId), eq(e.winId, winId)));
  if (earlier !== undefined) {
    if (earlier.id === id && earlier.why === 'given') return { repeat: true };
    refuse(earlier.why === 'given' ? 'already_given' : 'prize_gone');
  }
  if (win.lastDay < businessDate(act.at)) refuse('prize_ended');
  // The news that its bill was voided may still be on its way.
  const { rows } = await tx.execute<{ group_id: string | null }>(sql`
    SELECT b.group_id FROM dk_games_bills b
     WHERE b.tenant_id = ${session.tenantId}
       AND (b.id = (SELECT c.bill_id FROM dk_games_cards c
                     WHERE c.tenant_id = b.tenant_id AND c.id = ${win.cardId})
         OR b.id = (SELECT v.bill_id FROM dk_games_visits v
                     WHERE v.tenant_id = b.tenant_id AND v.id = ${win.visitId}))`);
  const groupId = rows[0]?.group_id ?? null;
  const bill = groupId === null ? undefined : await billIfThere(others, groupId);
  if (bill !== undefined && netPaise(bill) === 0 && (bill.isVoid || bill.refundedPaise > 0)) {
    refuse('prize_gone');
  }
  if (!(await endWin(act, winId, 'given', id))) refuse('already_given');
  await act.log({
    action: 'games.prize_given',
    recordId: winId,
    amountPaise: win.costPaise,
    details: { game: win.kind },
  });
  return { repeat: false };
}
