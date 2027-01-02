import { createHash } from 'node:crypto';
import { businessDate } from '@flicker/money';
import type { BillSummary, PaymentsCalls } from '@flicker/schemas';
import { AppError } from '@flicker/station';
import { sendEvent } from '@flicker/station/events';
import { and, eq } from 'drizzle-orm';
import * as t from '../db/schema';
import { rewardsManifest } from '../manifest';
import type { EndVisitInput } from './input';
import { returnPoints, setEarned, spendPoints } from './points';
import {
  billThatCounts,
  groupIdOf,
  joinAndLock,
  lock,
  lockMember,
  openUses,
  openVisits,
  refuse,
  type Act,
  type Member,
  type Others,
  type PersonAct,
  type Use,
  type Visit,
} from './store';

/** Whose bill it was, and the points that follow from it. */

/** Nothing is left to pay. Without Payments, staff note a guest once they have the money. */
async function isPaid(payments: PaymentsCalls, billId: string): Promise<boolean> {
  const taking = await payments.isTakingPayments({});
  if (!taking.ok) return true;
  const answer = await payments.readPaid({ billId });
  return answer.ok && answer.value.isPaid;
}

/** An offer that was on a bill is free again, with its points. */
export async function endUse(act: Act, use: Use): Promise<void> {
  const { tx, session, at } = act;
  await tx.insert(t.useEnds).values({
    tenantId: session.tenantId,
    id: crypto.randomUUID(),
    useId: use.id,
    endedAt: at,
  });
  await returnPoints(act, use);
}

/** Other docks may follow up on it. They ask whose it is. */
const tellVisit = ({ tx, session }: Act, visitId: string, changeId: string) =>
  sendEvent(tx, session, rewardsManifest, {
    type: 'rewards.visit.changed',
    recordId: visitId,
    changeId,
  });

/** A visit that does not count after all. Lock its guest first. Its points go. */
export async function endVisit(
  act: Act,
  visit: Visit,
  reason: t.EndReason,
  { id = crypto.randomUUID(), approvedBy }: { id?: string; approvedBy?: string | undefined } = {},
): Promise<void> {
  const { tx, session, at, staffId, deviceId } = act;
  await tx.insert(t.visitEnds).values({
    tenantId: session.tenantId,
    id,
    visitId: visit.id,
    reason,
    staffId,
    deviceId,
    approvedBy: approvedBy ?? null,
    endedAt: at,
  });
  await setEarned(act, visit, 0);
  await tellVisit(act, visit.id, id);
}

const netPaise = (bill: BillSummary): number =>
  bill.isVoid ? 0 : bill.payablePaise - bill.refundedPaise;

/**
 * Brings everything that was noted for a bill to what it is now: voided, corrected, refunded or paid.
 * Nothing happens when nobody was noted and no offer is on it. `mayBegin`: whether it may bring its
 * first points.
 */
export async function lookAgain(
  act: Act,
  { billing, payments }: Others,
  billId: string,
  mayBegin = true,
): Promise<{ readonly memberId: string; readonly change: number } | undefined> {
  const found = await billThatCounts(billing, billId);
  if (found === undefined) return undefined;
  const groupId = groupIdOf(found.billId, found.replaces);
  await lock(act, `bill:${groupId}`);
  // It may have been corrected while this waited.
  const bill = (await billThatCounts(billing, billId)) ?? found;
  const [visit] = await openVisits(act, { groupId });
  const member =
    visit === undefined ? undefined : await lockMember(act, { memberId: visit.memberId });
  const allBack = bill.refundedPaise > 0 && netPaise(bill) === 0;
  for (const use of await openUses(act, { groupIds: [groupId] })) {
    if (use.billId !== bill.billId || bill.isVoid || allBack) await endUse(act, use);
  }
  // A deleted guest earns nothing, and has nobody to take points from.
  if (visit === undefined || member === undefined) return undefined;
  if (bill.isVoid) {
    await endVisit(act, visit, 'bill_void');
    return { memberId: member.id, change: 0 };
  }
  const [lot] = await act.tx
    .select({ id: t.lots.id })
    .from(t.lots)
    .where(and(eq(t.lots.tenantId, act.session.tenantId), eq(t.lots.visitId, visit.id)));
  if (lot === undefined && !(mayBegin && (await isPaid(payments, bill.billId)))) {
    return { memberId: member.id, change: 0 };
  }
  return { memberId: member.id, change: await setEarned(act, visit, netPaise(bill)) };
}

async function addVisit(
  act: Act,
  member: Member,
  id: string,
  about:
    { readonly groupId: string } | { readonly referenceMark: string; readonly spentPaise: number },
): Promise<Visit> {
  const { tx, session, at, staffId, deviceId } = act;
  const v = t.visits;
  const day = businessDate(at);
  const before = await tx
    .select({ turn: v.turn })
    .from(v)
    .where(
      and(
        eq(v.tenantId, session.tenantId),
        'groupId' in about
          ? eq(v.groupId, about.groupId)
          : and(eq(v.day, day), eq(v.referenceMark, about.referenceMark)),
      ),
    );
  const [added] = await tx
    .insert(v)
    .values({
      tenantId: session.tenantId,
      id,
      memberId: member.id,
      day,
      turn: Math.max(0, ...before.map((b) => b.turn)) + 1,
      staffId,
      deviceId,
      visitedAt: at,
      ...about,
    })
    .onConflictDoNothing()
    .returning();
  if (added === undefined) refuse('id_used');
  await tellVisit(act, added.id, added.id);
  return added;
}

/** The visit for a bill that is being made or was made. Whoever was noted before for it is not. */
export async function visitFor(
  act: Act,
  member: Member,
  groupId: string,
  id: string = crypto.randomUUID(),
): Promise<Visit> {
  const [now] = await openVisits(act, { groupId });
  if (now?.memberId === member.id) return now;
  if (now !== undefined) {
    await lockMember(act, { memberId: now.memberId });
    await endVisit(act, now, 'wrong_guest');
  }
  return addVisit(act, member, id, { groupId });
}

interface Noted {
  readonly memberId: string;
  readonly visitId: string;
  readonly repeat: boolean;
}

async function earlierVisit({ tx, session }: Act, id: string): Promise<Visit | undefined> {
  const [row] = await tx
    .select()
    .from(t.visits)
    .where(and(eq(t.visits.tenantId, session.tenantId), eq(t.visits.id, id)));
  return row;
}

/** Notes whose bill this is. The points come at once, or when it is paid. */
export async function noteBill(
  act: PersonAct,
  others: Others,
  { id, customerId, billId }: { id: string; customerId: string; billId: string },
): Promise<Noted> {
  const bill = await billThatCounts(others.billing, billId);
  if (bill === undefined) refuse('bill_missing');
  if (bill.isVoid) refuse('bill_void');
  const groupId = groupIdOf(bill.billId, bill.replaces);
  await lock(act, `bill:${groupId}`);
  const [now] = await openVisits(act, { groupId });
  const member = await joinAndLock(act, customerId);
  if (now !== undefined) {
    if (now.memberId !== member.id) refuse('other_guest');
    // Asked again: the bill may be paid by now.
    await lookAgain(act, others, billId);
    return { memberId: member.id, visitId: now.id, repeat: true };
  }
  if ((await earlierVisit(act, id)) !== undefined) refuse('id_used');
  const visit = await addVisit(act, member, id, { groupId });
  await act.log({
    action: 'points.guest_noted',
    recordId: visit.id,
    details: { guest: member.id, bill: bill.billId },
  });
  await lookAgain(act, others, billId);
  return { memberId: member.id, visitId: visit.id, repeat: false };
}

/** Without Billing: a bill number that staff typed, with the offer they took off it. */
export async function noteTyped(
  act: PersonAct,
  { billing }: Others,
  wanted: {
    readonly id: string;
    readonly customerId: string;
    readonly reference: string;
    readonly subtotalPaise: number;
    readonly pickId: string | null;
  },
  takePick: (member: Member) => Promise<typeof t.picks.$inferSelect>,
): Promise<Noted> {
  const { id, customerId, subtotalPaise, pickId } = wanted;
  const { tenantId } = act.session;
  const referenceMark = createHash('sha256')
    .update(`${tenantId} ${wanted.reference}`)
    .digest('hex')
    .slice(0, 16);
  const day = businessDate(act.at);
  await lock(act, `typed:${day}:${referenceMark}`);
  const member = await joinAndLock(act, customerId);
  const earlier = await earlierVisit(act, id);
  if (earlier !== undefined) {
    if (earlier.memberId !== member.id || earlier.referenceMark !== referenceMark) {
      refuse('id_used');
    }
    return { memberId: member.id, visitId: id, repeat: true };
  }
  // With Billing on, a typed number could bring points for a bill that brings its own.
  const making = await billing.isMakingBills({});
  if (making.ok) refuse('bill_needed');
  if (making.refusal.reason !== 'not_available') refuse('bills_unavailable');
  const v = t.visits;
  const same = await act.tx
    .select({ id: v.id })
    .from(v)
    .leftJoin(t.visitEnds, and(eq(t.visitEnds.tenantId, v.tenantId), eq(t.visitEnds.visitId, v.id)))
    .where(and(eq(v.tenantId, tenantId), eq(v.day, day), eq(v.referenceMark, referenceMark)));
  for (const one of same) {
    if ((await openVisits(act, { visitId: one.id })).length > 0) refuse('already_noted');
  }
  const pick = pickId === null ? undefined : await takePick(member);
  const spentPaise = subtotalPaise - (pick?.amountPaise ?? 0);
  const visit = await addVisit(act, member, id, { referenceMark, spentPaise });
  if (pick !== undefined) {
    await addUse(act, pick, { memberId: member.id, visitId: visit.id });
    if (pick.points !== null) await spendPoints(act, member, pick.id, pick.points);
  }
  await setEarned(act, visit, spentPaise);
  await act.log({
    action: 'points.guest_noted',
    recordId: visit.id,
    amountPaise: spentPaise,
    details: { guest: member.id, typed: 1 },
  });
  return { memberId: member.id, visitId: visit.id, repeat: false };
}

export async function addUse(
  act: Act,
  pick: typeof t.picks.$inferSelect,
  on: {
    readonly memberId: string | null;
    readonly visitId: string | null;
    readonly billId?: string;
    readonly groupId?: string;
  },
): Promise<void> {
  const { tx, session, at, staffId, deviceId } = act;
  const added = await tx
    .insert(t.uses)
    .values({
      tenantId: session.tenantId,
      id: pick.id,
      offerId: pick.offerId,
      giftId: pick.giftId,
      amountPaise: pick.amountPaise,
      staffId,
      deviceId,
      usedAt: at,
      ...on,
    })
    .onConflictDoNothing()
    .returning({ id: t.uses.id });
  if (added.length === 0) refuse('offer_used');
}

/** Noted for the wrong guest. What came of it goes, and the bill can be noted again. */
export async function removeVisit(
  act: PersonAct,
  visitId: string,
  { id, reason, approvalId }: EndVisitInput,
  approve: (
    approvalId: string | null,
    about: { readonly recordId: string },
  ) => Promise<string | undefined>,
): Promise<{ memberId: string; repeat: boolean }> {
  const { tx, session } = act;
  const found = await earlierVisit(act, visitId);
  if (found === undefined) throw new AppError('NOT_FOUND');
  if (found.groupId !== null) await lock(act, `bill:${found.groupId}`);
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
  const uses = await openUses(act, { visitId });
  // The bill says that something was taken off. Correct the bill, and this follows.
  if (uses.some((u) => u.billId !== null)) refuse('offer_on_bill');
  const approvedBy = await approve(approvalId, { recordId: visitId });
  for (const use of uses) await endUse(act, use);
  await endVisit(act, found, reason, { id, approvedBy });
  await act.log(
    { action: 'points.guest_removed', recordId: visitId, details: { guest: member.id, reason } },
    approvedBy,
  );
  return { memberId: member.id, repeat: false };
}
