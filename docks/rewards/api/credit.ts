import { toPage, type PageInput } from '@flicker/dock-sdk';
import type { PaymentsCalls } from '@flicker/schemas';
import type { ApprovalAction } from '@flicker/station/staff';
import { AppError } from '@flicker/station';
import { and, desc, eq, sql } from 'drizzle-orm';
import * as t from '../db/schema';
import type { CreditMethod, UseCreditInput } from './input';
import {
  billThatCounts,
  creditOf,
  findMember,
  groupIdOf,
  joinAndLock,
  lock,
  lockMember,
  openVisits,
  refuse,
  type Act,
  type Member,
  type Others,
  type PersonAct,
} from './store';

/** Money that a guest paid ahead. What they have is the sum of the rows, and never below zero. */

const k = t.credit;
type Row = typeof t.credit.$inferSelect;
type Ask = Pick<Act, 'tx' | 'session'>;
type Approve = (
  approvalId: string | null,
  about: { readonly recordId: string; readonly amountPaise: number },
) => Promise<string | undefined>;
/** Money goes back, as when a payment is taken back. */
export const CREDIT_ACTION = 'payments.reverse' satisfies ApprovalAction;

interface Done {
  readonly memberId: string;
  readonly repeat: boolean;
}
type New = Pick<Row, 'memberId' | 'why' | 'amountPaise'> &
  Partial<
    Pick<Row, 'id' | 'method' | 'billId' | 'groupId' | 'billNumber' | 'undoesId' | 'approvedBy'>
  >;

const addRow = ({ tx, session, at, staffId, deviceId }: Act, row: New) =>
  tx.insert(k).values({
    id: crypto.randomUUID(),
    ...row,
    ...{ tenantId: session.tenantId, staffId, deviceId, movedAt: at },
  });

async function findRow({ tx, session }: Ask, id: string): Promise<Row | undefined> {
  const [row] = await tx
    .select()
    .from(k)
    .where(and(eq(k.tenantId, session.tenantId), eq(k.id, id)));
  return row;
}

/** True when this very row was saved before. Refuses an id that is used for anything else. */
async function isRepeat(
  act: Ask,
  id: string,
  same: Partial<Pick<Row, 'memberId' | 'why' | 'amountPaise' | 'method' | 'undoesId'>>,
): Promise<boolean> {
  const before = await findRow(act, id);
  if (before === undefined) return false;
  const isSame = Object.entries(same).every(([key, value]) => before[key as keyof Row] === value);
  return isSame || refuse('id_used');
}

/**
 * So that Shifts counts it in the drawer. Without Payments nobody counts one. What is undone names its
 * row, and leaves the drawer where that was counted.
 */
async function tellDrawer(
  payments: PaymentsCalls,
  {
    id,
    method,
    amountPaise,
    undoes,
  }: { id: string; method: CreditMethod | null; amountPaise: number; undoes?: string },
): Promise<void> {
  if (method !== 'cash') return;
  const told = await payments.recordCash({
    ...{ changeId: id, amountPaise: Math.abs(amountPaise), way: amountPaise > 0 ? 'in' : 'out' },
    ...(undoes !== undefined && { undoes }),
  });
  if (!told.ok && told.refusal.reason !== 'not_available') {
    throw new Error(`Payments did not record cash: ${told.refusal.reason}`);
  }
}

/** The guest pays ahead. Ask first whether this restaurant may sell it. */
export async function sellCredit(
  act: PersonAct,
  { payments }: Others,
  customerId: string,
  { id, amountPaise, method }: { id: string; amountPaise: number; method: CreditMethod },
  mostPaise: number,
): Promise<Done> {
  const member = await joinAndLock(act, customerId);
  const memberId = member.id;
  const row = { memberId, why: 'sold' as const, amountPaise, method };
  if (await isRepeat(act, id, row)) return { memberId, repeat: true };
  if (((await creditOf(act, [memberId])).get(memberId) ?? 0) + amountPaise > mostPaise) {
    refuse('too_much_credit');
  }
  await addRow(act, { id, ...row });
  await tellDrawer(payments, { id, method, amountPaise });
  await act.log({
    ...{ action: 'credit.sold', recordId: id, amountPaise },
    details: { guest: memberId, method },
  });
  return { memberId, repeat: false };
}

async function lockGuest(act: Act, memberId: string): Promise<Member> {
  const member = await lockMember(act, { memberId });
  if (member !== undefined) return member;
  if ((await findMember(act, { memberId })) === undefined) throw new AppError('NOT_FOUND');
  return refuse('guest_deleted');
}
/** Somebody who was deleted still gets their money back. Nothing about them is written. */
async function lockAnyGuest({ tx, session }: Act, memberId: string): Promise<void> {
  const m = t.members;
  const [row] = await tx
    .select({ id: m.id })
    .from(m)
    .where(and(eq(m.tenantId, session.tenantId), eq(m.id, memberId)))
    .for('update');
  if (row === undefined) throw new AppError('NOT_FOUND');
}
async function hasEnough(act: Ask, memberId: string, amountPaise: number): Promise<void> {
  const creditPaise = (await creditOf(act, [memberId])).get(memberId) ?? 0;
  if (amountPaise > creditPaise) refuse('too_little_credit', { creditPaise });
}

/**
 * Pays with it. On a bill this settles as much of it, and Payments is told that no money came. Without
 * Payments nobody knows what is open on a bill, so only the amount is noted.
 */
export async function spendCredit(
  act: PersonAct,
  { billing, payments }: Others,
  memberId: string,
  { id, amountPaise, bill: wanted }: UseCreditInput,
): Promise<Done> {
  const same = { memberId, why: 'used' as const, amountPaise: -amountPaise };
  const taking = await payments.isTakingPayments({});
  if (wanted === null) {
    await lockGuest(act, memberId);
    if (await isRepeat(act, id, same)) return { memberId, repeat: true };
    if (taking.ok) refuse('bill_needed');
    await hasEnough(act, memberId, amountPaise);
    await addRow(act, { id, ...same });
  } else {
    const { billId, duePaise } = wanted;
    const before = await billThatCounts(billing, billId);
    if (before === undefined) refuse('bill_missing');
    const groupId = groupIdOf(before.billId, before.replaces);
    // The bill first and then the guest, in the order in which everything here takes them.
    await lock(act, `bill:${groupId}`);
    await lockGuest(act, memberId);
    if (await isRepeat(act, id, same)) return { memberId, repeat: true };
    if (!taking.ok) refuse('no_payments');
    await hasEnough(act, memberId, amountPaise);
    const [visit] = await openVisits(act, { groupId });
    if (visit !== undefined && visit.memberId !== memberId) refuse('other_guest');
    const put = await payments.putOnAccount({ changeId: id, billId, amountPaise, duePaise });
    if (!put.ok) {
      const { reason } = put.refusal;
      if (reason === 'not_found') refuse('bill_missing');
      return refuse(reason === 'not_available' ? 'no_payments' : reason);
    }
    const bill = (await billThatCounts(billing, billId)) ?? before;
    await addRow(act, {
      ...{ id, ...same, groupId },
      ...{ billId: bill.billId, billNumber: bill.number },
    });
  }
  await act.log({
    ...{ action: 'credit.used', recordId: id, amountPaise },
    details: { guest: memberId, ...(wanted === null ? {} : { bill: wanted.billId }) },
  });
  return { memberId, repeat: false };
}

/** The guest wants money back that they did not use. */
export async function payOutCredit(
  act: PersonAct,
  { payments }: Others,
  memberId: string,
  wanted: { id: string; amountPaise: number; method: CreditMethod; approvalId: string | null },
  approve: Approve,
): Promise<Done> {
  const { id, amountPaise, method, approvalId } = wanted;
  await lockAnyGuest(act, memberId);
  const row = { memberId, why: 'paid_out' as const, amountPaise: -amountPaise, method };
  if (await isRepeat(act, id, row)) return { memberId, repeat: true };
  await hasEnough(act, memberId, amountPaise);
  const approvedBy = await approve(approvalId, { recordId: id, amountPaise });
  await addRow(act, { id, ...row, approvedBy: approvedBy ?? null });
  await tellDrawer(payments, { id, method, amountPaise: -amountPaise });
  await act.log(
    {
      ...{ action: 'credit.paid_out', recordId: id, amountPaise },
      details: { guest: memberId, method },
    },
    approvedBy,
  );
  return { memberId, repeat: false };
}

/** How much of a bill each guest's credit pays, after what went back already. */
async function onBill({ tx, session }: Ask, groupId: string) {
  const sum = sql<number>`-sum(${k.amountPaise})::float8`.mapWith(Number);
  return tx
    .select({ memberId: k.memberId, paise: sum })
    .from(k)
    .where(and(eq(k.tenantId, session.tenantId), eq(k.groupId, groupId)))
    .groupBy(k.memberId)
    .having(sql`sum(${k.amountPaise}) < 0`)
    .orderBy(k.memberId);
}

/** Staff made a mistake: the wrong guest, or the wrong amount. All of that entry. */
export async function undoCredit(
  act: PersonAct,
  { payments }: Others,
  rowId: string,
  { id, approvalId }: { id: string; approvalId: string | null },
  approve: Approve,
): Promise<Done> {
  const row = await findRow(act, rowId);
  if (row === undefined || row.why === 'returned' || row.why === 'undone') {
    throw new AppError('NOT_FOUND');
  }
  const { memberId, groupId, method } = row;
  if (groupId !== null) await lock(act, `bill:${groupId}`);
  await lockAnyGuest(act, memberId);
  if (await isRepeat(act, id, { undoesId: rowId })) return { memberId, repeat: true };
  const { tx, session } = act;
  const mine = and(eq(k.tenantId, session.tenantId), eq(k.undoesId, rowId));
  if ((await tx.$count(k, mine)) > 0) refuse('undone_already');
  let amountPaise = -row.amountPaise;
  if (groupId !== null) {
    const left = (await onBill(act, groupId)).find((one) => one.memberId === memberId)?.paise ?? 0;
    // The rest went back when the bill became less.
    amountPaise = Math.min(amountPaise, left);
    if (amountPaise === 0) refuse('undone_already');
  }
  if (amountPaise < 0) await hasEnough(act, memberId, -amountPaise);
  const about = { recordId: rowId, amountPaise: Math.abs(amountPaise) };
  const approvedBy = await approve(approvalId, about);
  if (row.billId !== null) {
    const off = await payments.takeOffAccount({ changeId: id, billId: row.billId, amountPaise });
    if (!off.ok) refuse('no_payments');
  }
  const { billId, billNumber } = row;
  await addRow(act, {
    ...{ id, memberId, why: 'undone', amountPaise, undoesId: rowId },
    ...{ billId, groupId, billNumber, approvedBy: approvedBy ?? null },
  });
  await tellDrawer(payments, { id, method, amountPaise, undoes: rowId });
  await act.log({ action: 'credit.undone', ...about, details: { guest: memberId } }, approvedBy);
  return { memberId, repeat: false };
}

/**
 * A bill was refunded, voided or corrected to less. What credit paid of it goes back to the credit, and
 * never out as money. Answers whose changed.
 */
export async function followCredit(
  act: Act,
  { billing, payments }: Others,
  billId: string,
): Promise<readonly string[]> {
  const bill = await billThatCounts(billing, billId);
  if (bill === undefined) return [];
  const groupId = groupIdOf(bill.billId, bill.replaces);
  if ((await onBill(act, groupId)).length === 0) return [];
  await lock(act, `bill:${groupId}`);
  const on = await onBill(act, groupId);
  const state = await payments.readAccount({ billId });
  if (!state.ok) return [];
  const { number, overPaise } = state.value;
  let left = Math.min(
    overPaise,
    on.reduce((sum, one) => sum + one.paise, 0),
  );
  if (left === 0) return [];
  const off = await payments.takeOffAccount({
    ...{ changeId: crypto.randomUUID(), billId, amountPaise: left },
  });
  // Payments is off. A manager can undo it by hand once it is on again.
  if (!off.ok) return [];
  const changed: string[] = [];
  for (const { memberId, paise } of on) {
    const amountPaise = Math.min(left, paise);
    if (amountPaise === 0) break;
    await addRow(act, {
      ...{ memberId, why: 'returned', amountPaise, groupId },
      ...{ billId: state.value.billId, billNumber: number },
    });
    changed.push(memberId);
    left -= amountPaise;
  }
  return changed;
}

/** What credit pays of a bill, and what is still to pay. Null where Payments does not know. */
export async function creditOnBill(act: Ask, { billing, payments }: Others, billId: string) {
  const bill = await billThatCounts(billing, billId);
  if (bill === undefined) return null;
  const state = await payments.readAccount({ billId });
  const taking = await payments.isTakingPayments({});
  if (!state.ok || !taking.ok) return null;
  const on = await onBill(act, groupIdOf(bill.billId, bill.replaces));
  return {
    paidPaise: on.reduce((sum, one) => sum + one.paise, 0),
    duePaise: state.value.isVoid ? 0 : state.value.duePaise,
  };
}

/** The newest first. */
export async function listCredit(
  { tx, session }: Ask,
  memberId: string,
  { after, limit }: PageInput,
) {
  const { tenantId } = session;
  const mine = and(eq(k.tenantId, tenantId), eq(k.memberId, memberId));
  const found = await tx
    .select({
      ...{ id: k.id, why: k.why, amountPaise: k.amountPaise, method: k.method },
      ...{ billId: k.billId, billNumber: k.billNumber, movedAt: k.movedAt },
      /** What undoing it would move now. 0: it was undone, or cannot be. */
      undoPaise: sql<number>`(CASE
        WHEN ${k.why} IN ('returned', 'undone') OR EXISTS (SELECT 1 FROM dk_rewards_credit u
          WHERE u.tenant_id = ${k.tenantId} AND u.undoes_id = ${k.id}) THEN 0
        WHEN ${k.groupId} IS NULL THEN abs(${k.amountPaise})
        ELSE greatest(0, least(-${k.amountPaise}, (SELECT -sum(g.amount_paise)
          FROM dk_rewards_credit g WHERE g.tenant_id = ${k.tenantId}
           AND g.group_id = ${k.groupId} AND g.member_id = ${k.memberId}))) END)::float8`.mapWith(
        Number,
      ),
    })
    .from(k)
    .where(
      and(
        mine,
        after === undefined
          ? undefined
          : sql`(${k.createdAt}, ${k.id}) < (SELECT p.created_at, p.id FROM dk_rewards_credit p
                  WHERE p.tenant_id = ${tenantId} AND p.id = ${after})`,
      ),
    )
    .orderBy(desc(k.createdAt), desc(k.id))
    .limit(limit + 1);
  const { rows, next } = toPage(found, limit);
  return {
    entries: rows.map(({ movedAt, ...row }) => ({ ...row, at: movedAt.toISOString() })),
    total: await tx.$count(k, mine),
    next,
  };
}
export type CreditEntry = Awaited<ReturnType<typeof listCredit>>['entries'][number];

/** Guests whose money the restaurant still has, the most first. */
export async function holders({ tx, session }: Ask, limit: number) {
  const sum = sql<number>`sum(${k.amountPaise})::float8`.mapWith(Number);
  const rows = await tx
    .select({ memberId: k.memberId, paise: sum, all: sql<number>`count(*) OVER ()::int` })
    .from(k)
    .where(eq(k.tenantId, session.tenantId))
    .groupBy(k.memberId)
    .having(sql`sum(${k.amountPaise}) > 0`)
    .orderBy(desc(sum), k.memberId)
    .limit(limit);
  return { rows, total: rows[0]?.all ?? 0 };
}
