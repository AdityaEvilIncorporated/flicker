import type { TenantSession, Tx } from '@flicker/db';
import type { BillingCalls, BillSummary, PaymentsCalls } from '@flicker/schemas';
import { AppError } from '@flicker/station';
import type { Activity } from '@flicker/station/activity';
import { holdCustomer } from '@flicker/station/customers';
import { newPublicCode } from '@flicker/station/public';
import { and, asc, desc, eq, sql, type SQL } from 'drizzle-orm';
import * as t from '../db/schema';

/** Leaves the transaction, so that a refused change keeps nothing. */
export class Refused extends Error {
  constructor(readonly refusal: Readonly<Record<string, unknown>> & { readonly reason: string }) {
    super('The change was refused');
  }
}
export function refuse(reason: string, details: Readonly<Record<string, unknown>> = {}): never {
  throw new Refused({ reason, ...details });
}

/** One change, in one transaction. */
export interface Act {
  readonly tx: Tx;
  readonly session: TenantSession;
  readonly at: Date;
  /** Null for an owner who signed in by email, and for the server's own work. */
  readonly staffId: string | null;
  readonly deviceId: string | null;
}
/** One that a person makes. */
export interface PersonAct extends Act {
  readonly log: (activity: Omit<Activity, 'approvedBy'>, approvedBy?: string) => Promise<void>;
}
export interface Others {
  readonly billing: BillingCalls;
  readonly payments: PaymentsCalls;
}

export type Ask = Pick<Act, 'tx' | 'session'>;
export type Member = typeof t.members.$inferSelect;
export type Visit = typeof t.visits.$inferSelect;
export type Bill = typeof t.bills.$inferSelect;
export type Card = typeof t.cards.$inferSelect;
export type Win = typeof t.wins.$inferSelect;

/**
 * One at a time for the same thing, until this transaction ends. Always in this order: the bill, the
 * customers by their ids, the game.
 */
export const lock = ({ tx, session }: Ask, what: string) =>
  tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtextextended(${`games:${session.tenantId}:${what}`}, 0))`,
  );

// Guests

export type MemberRef =
  | { readonly memberId: string }
  | { readonly code: string }
  | { readonly inviteCode: string }
  | { readonly customerId: string };

export async function findMember(
  { tx, session }: Ask,
  ref: MemberRef,
): Promise<Member | undefined> {
  const m = t.members;
  const which =
    'memberId' in ref
      ? eq(m.id, ref.memberId)
      : 'code' in ref
        ? eq(m.code, ref.code)
        : 'inviteCode' in ref
          ? eq(m.inviteCode, ref.inviteCode)
          : eq(m.customerId, ref.customerId);
  const [row] = await tx
    .select()
    .from(m)
    .where(and(eq(m.tenantId, session.tenantId), which));
  return row;
}

/**
 * The guest, kept from every other change until this one is saved. The customer is held first, in the
 * order in which deleting them takes the same locks. Undefined when they are deleted or not there.
 */
export async function lockMember(act: Ask, ref: MemberRef): Promise<Member | undefined> {
  const { tx, session } = act;
  const found = await findMember(act, ref);
  if (found === undefined) return undefined;
  try {
    await holdCustomer(tx, session.tenantId, found.customerId);
  } catch (err) {
    if (err instanceof AppError && err.code === 'NOT_FOUND') return undefined;
    throw err;
  }
  const m = t.members;
  const [locked] = await tx
    .select()
    .from(m)
    .where(and(eq(m.tenantId, session.tenantId), eq(m.id, found.id)))
    .for('update');
  return locked;
}

/** The guest of this customer, who joins with the first bill that is noted for them. */
export async function joinAndLock(act: Act, customerId: string): Promise<Member> {
  const { tx, session, staffId, deviceId } = act;
  const { tenantId } = session;
  // Refuses a customer who is deleted, or of another restaurant.
  await holdCustomer(tx, tenantId, customerId);
  await tx
    .insert(t.members)
    .values({
      tenantId,
      id: crypto.randomUUID(),
      customerId,
      code: newPublicCode(),
      inviteCode: newPublicCode(),
      staffId,
      deviceId,
    })
    .onConflictDoNothing();
  const member = await lockMember(act, { customerId });
  if (member === undefined) throw new AppError('NOT_FOUND');
  return member;
}

// Visits

/** Visits that have not ended, for a bill, a guest or an id, with the day and sum of the bill. */
export async function openVisits(
  { tx, session }: Ask,
  by:
    | { readonly billId: string }
    | { readonly groupId: string }
    | { readonly memberId: string }
    | { readonly visitId: string },
): Promise<(Visit & { readonly day: string; readonly spentPaise: number })[]> {
  const [v, e, b] = [t.visits, t.visitEnds, t.bills];
  const which =
    'billId' in by
      ? eq(v.billId, by.billId)
      : 'groupId' in by
        ? eq(b.groupId, by.groupId)
        : 'memberId' in by
          ? eq(v.memberId, by.memberId)
          : eq(v.id, by.visitId);
  const rows = await tx
    .select({ visit: v, day: b.day, spentPaise: b.spentPaise, ended: e.id })
    .from(v)
    .innerJoin(b, and(eq(b.tenantId, v.tenantId), eq(b.id, v.billId)))
    .leftJoin(e, and(eq(e.tenantId, v.tenantId), eq(e.visitId, v.id)))
    .where(and(eq(v.tenantId, session.tenantId), which))
    .orderBy(asc(v.createdAt), asc(v.id));
  return rows.flatMap((r) =>
    r.ended === null ? [{ ...r.visit, day: r.day, spentPaise: r.spentPaise }] : [],
  );
}

export async function earlierVisit({ tx, session }: Ask, id: string): Promise<Visit | undefined> {
  const [row] = await tx
    .select()
    .from(t.visits)
    .where(and(eq(t.visits.tenantId, session.tenantId), eq(t.visits.id, id)));
  return row;
}

// Prizes

/** A prize with how it ended, if it has. */
export type WinNow = Win & { readonly ended: t.WinEnd | null; readonly endedAt: Date | null };

export async function findWins({ tx, session }: Ask, which: SQL): Promise<WinNow[]> {
  const [w, e] = [t.wins, t.winEnds];
  const rows = await tx
    .select({ win: w, ended: e.why, endedAt: e.endedAt })
    .from(w)
    .leftJoin(e, and(eq(e.tenantId, w.tenantId), eq(e.winId, w.id)))
    .where(and(eq(w.tenantId, session.tenantId), which))
    .orderBy(desc(w.wonAt), desc(w.id));
  return rows.map((r) => ({ ...r.win, ended: r.ended, endedAt: r.endedAt }));
}

/** False when it was handed over or taken back before. Two at once: one of them gets false. */
export async function endWin(
  { tx, session, at, staffId, deviceId }: Act,
  winId: string,
  why: t.WinEnd,
  id: string = crypto.randomUUID(),
): Promise<boolean> {
  const added = await tx
    .insert(t.winEnds)
    .values({ tenantId: session.tenantId, id, winId, why, staffId, deviceId, endedAt: at })
    .onConflictDoNothing()
    .returning({ id: t.winEnds.id });
  return added.length > 0;
}

// Bills

/** The first bill of a row of corrections. Everything that was played for any of them belongs to it. */
export const groupIdOf = (billId: string, replaces: readonly string[]): string =>
  replaces.at(-1) ?? billId;

/** A bill that was corrected, or made twice without internet, leads to the one that counts. */
const MAX_STEPS = 100;
export async function billThatCounts(
  billing: BillingCalls,
  billId: string,
): Promise<BillSummary | undefined> {
  let bill: BillSummary | undefined;
  let next: string | null = billId;
  for (let i = 0; next !== null && i < MAX_STEPS; i += 1) {
    const answer = await billing.readBill({ billId: next });
    if (!answer.ok) {
      if (answer.refusal.reason === 'not_found') return bill;
      refuse('bills_unavailable');
    }
    bill = answer.value;
    next = bill.replacedBy;
  }
  return bill;
}

/** What the guest paid and did not get back. */
export const netPaise = (bill: BillSummary): number =>
  bill.isVoid ? 0 : Math.max(0, bill.payablePaise - bill.refundedPaise);
