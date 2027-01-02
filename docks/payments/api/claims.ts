import type { TenantSession, Tx } from '@flicker/db';
import { and, asc, eq, gt, isNotNull, isNull } from 'drizzle-orm';
import * as t from '../db/schema';
import { takePayment, type Done } from './changes';
import { duePaise, lockGroupOf, moneyOf, refuse, tellTable, type Act, type Money } from './store';

/**
 * Guests who went to pay by UPI from their own phone. Nothing here sees a bank account, and a guest
 * cannot say that they paid: from the moment they start, staff are asked to look. Staff record the
 * payment, by the same rules as any other.
 */

/** How long somebody who went to their UPI app keeps others at the table from paying the same. */
export const PAYING_MS = 5 * 60_000;
const LISTED = 50;

export type Claim = typeof t.claims.$inferSelect;
const c = t.claims;

export const claimsOf = (tx: Tx, { tenantId }: TenantSession, groupId: string): Promise<Claim[]> =>
  tx
    .select()
    .from(c)
    .where(and(eq(c.tenantId, tenantId), eq(c.groupId, groupId)))
    .orderBy(asc(c.startedAt), asc(c.id));

/** Somebody went to pay it just now. Later staff still have to answer, but the table is not stuck. */
export const isHolding = (claim: Claim, at: Date): boolean =>
  claim.closedAt === null && at.getTime() - claim.startedAt.getTime() < PAYING_MS;

/** Staff looked and the money is there. Not any more once that payment was taken back. */
export const isReceived = (claim: Claim, { payments }: Money): boolean =>
  claim.outcome === 'counted' ||
  (claim.outcome === 'confirmed' &&
    payments.find((p) => p.id === claim.paymentId)?.reversal === null);

/**
 * A UPI payment of the same sum that staff wrote down themselves since this guest began. It may be the
 * same money. Either of its two times counts: one made without internet has the clock of its device.
 */
export const isMaybeTaken = (
  claim: Claim,
  { payments }: Money,
  claims: readonly Claim[],
): boolean =>
  payments.some(
    (p) =>
      p.method === 'upi' &&
      p.amountPaise === claim.amountPaise &&
      p.reversal === null &&
      (p.takenAt >= claim.startedAt || p.createdAt >= claim.startedAt) &&
      !claims.some((other) => other.paymentId === p.id),
  );

/** What a bill's page shows to staff: whose money they have to look for. */
export const forStaff = (claims: readonly Claim[], money: Money) =>
  claims
    .filter((claim) => claim.closedAt === null)
    .map((claim) => ({
      id: claim.id,
      placeName: claim.placeName,
      amountPaise: claim.amountPaise,
      shareIndex: claim.shareIndex,
      saidAt: claim.saidAt?.toISOString() ?? null,
      maybeTaken: isMaybeTaken(claim, money, claims),
    }));

/** Everybody who went to pay and has no answer, the one who waits longest first. */
export async function listSaid(tx: Tx, { tenantId }: TenantSession) {
  const b = t.bills;
  const rows = await tx
    .select({ claim: c, billId: b.billId, number: b.number })
    .from(c)
    .leftJoin(b, and(eq(b.tenantId, c.tenantId), eq(b.id, c.groupId)))
    .where(and(eq(c.tenantId, tenantId), isNull(c.closedAt), isNotNull(c.saidAt)))
    .orderBy(asc(c.saidAt), asc(c.id))
    .limit(LISTED);
  return rows.map(({ claim, billId, number }) => ({
    id: claim.id,
    billId: billId ?? claim.billId,
    number,
    placeName: claim.placeName,
    amountPaise: claim.amountPaise,
    saidAt: claim.saidAt?.toISOString() ?? null,
  }));
}

/** How many of them. For a locked till, so never who or how much. */
export const countSaid = (tx: Tx, { tenantId }: TenantSession, since: Date) =>
  tx.$count(c, and(eq(c.tenantId, tenantId), isNull(c.closedAt), gt(c.saidAt, since)));

/** The claim, with the money of its bill locked. */
export async function lockClaim(
  act: Pick<Act, 'tx' | 'session' | 'billing' | 'orders' | 'qr' | 'changeId'>,
  claimId: string,
  visitId?: string,
) {
  const { tx, session } = act;
  const mine = and(
    eq(c.tenantId, session.tenantId),
    eq(c.id, claimId),
    visitId === undefined ? undefined : eq(c.visitId, visitId),
  );
  const [found] = await tx.select({ billId: c.billId }).from(c).where(mine);
  if (found === undefined) return refuse('not_found');
  const group = await lockGroupOf(act, found.billId);
  const [claim] = await tx.select().from(c).where(mine).for('update');
  if (claim === undefined) return refuse('not_found');
  return { claim, group };
}

export const saveClaim = (
  { tx, session }: Pick<Act, 'tx' | 'session'>,
  claimId: string,
  set: Partial<Claim>,
) =>
  tx
    .update(c)
    .set(set)
    .where(and(eq(c.tenantId, session.tenantId), eq(c.id, claimId)));

/**
 * Staff see the money in the restaurant's own bank app or on its speaker. That records a payment like
 * any other. Two people who tap at once count it once.
 */
export async function confirmClaim(
  act: Act,
  { claimId, more }: { readonly claimId: string; readonly more: boolean },
): Promise<Done> {
  const { tx, session, at, staffId } = act;
  const { claim, group } = await lockClaim(act, claimId);
  const before = await moneyOf(tx, session, group.id);
  if (claim.outcome === 'confirmed') return { group, money: before, repeat: true };
  if (claim.closedAt !== null) refuse('claim_answered');
  const { bill } = group;
  const due = duePaise(bill, before);
  const { amountPaise, shareIndex } = claim;
  // Probably the same money, which somebody took down already. Only a second look says that it is not.
  if (bill !== undefined && !bill.isVoid && amountPaise > due && !more) {
    refuse('claim_over', { duePaise: due });
  }
  // On a part the same money fits in twice, and the bill would be paid with half of it.
  if (!more && isMaybeTaken(claim, before, await claimsOf(tx, session, group.id))) {
    refuse('claim_maybe_taken');
  }
  const done = await takePayment(act, {
    ...{ billId: bill?.billId ?? claim.billId, method: 'upi', amountPaise, shareIndex },
    ...{ tenderedPaise: null, reference: null, duePaise: due, more },
  });
  if (done.repeat) refuse('id_used');
  await saveClaim(act, claimId, {
    ...{ closedAt: at, outcome: 'confirmed', paymentId: act.changeId, staffId },
  });
  return done;
}

/** The money is not there, or it is in another payment already. No money is recorded. */
export async function answerClaim(
  act: Act,
  { claimId, outcome }: { readonly claimId: string; readonly outcome: 'not_arrived' | 'counted' },
): Promise<Done> {
  const { claim, group } = await lockClaim(act, claimId);
  const money = await moneyOf(act.tx, act.session, group.id);
  if (claim.outcome === outcome) return { group, money, repeat: true };
  if (claim.closedAt !== null) refuse('claim_answered');
  await saveClaim(act, claimId, { closedAt: act.at, outcome, staffId: act.staffId });
  await tellTable(act, group.bill);
  return { group, money, repeat: false };
}
