import { data, type TenantSession, type Tx } from '@flicker/db';
import { businessDate } from '@flicker/money';
import type { BillingCalls, BillSummary, OrdersCalls, QrCalls } from '@flicker/schemas';
import type { recordActivity } from '@flicker/station/activity';
import { sendEvent } from '@flicker/station/events';
import { tellVisits } from '@flicker/station/live';
import { and, asc, eq, getTableColumns, inArray, sql } from 'drizzle-orm';
import * as t from '../db/schema';
import { paymentsManifest } from '../manifest';

/** Why nothing was saved. Throwing undoes the transaction. */
export type Refusal = { readonly reason: string } & Readonly<Record<string, unknown>>;
export class Refused extends Error {
  readonly refusal: Refusal;
  constructor(refusal: Refusal) {
    super('The change was refused');
    this.name = 'Refused';
    this.refusal = refusal;
  }
}
export function refuse(reason: string, details: Readonly<Record<string, unknown>> = {}): never {
  throw new Refused({ reason, ...details });
}

type Activity = Parameters<typeof recordActivity>[2];

/** Who does something, when and with which id. Everything goes through its `tx`. */
export interface Act {
  readonly tx: Tx;
  readonly session: TenantSession;
  /** The request's record id, or the id of the record made without internet. */
  readonly changeId: string;
  readonly at: Date;
  /** Null for an owner signed in by email. */
  readonly staffId: string | null;
  readonly deviceId: string | null;
  readonly offline: boolean;
  readonly billing: BillingCalls;
  readonly orders: OrdersCalls;
  readonly qr: QrCalls;
  readonly log: (activity: Omit<Activity, 'approvedBy'>, approvedBy?: string) => Promise<void>;
}
/** What the server's own work and events have. */
export type Work = Pick<Act, 'tx' | 'session' | 'billing' | 'orders' | 'qr' | 'changeId'>;

export const indiaDay = (at: Date): string => businessDate(at);

/** The bill that counts, and the id under which all that was paid for it is kept. */
export interface Group {
  readonly id: string;
  /** Undefined when Billing does not have it: a bill from another device that is not here yet. */
  readonly bill: BillSummary | undefined;
}

async function readBill({ billing }: Pick<Work, 'billing'>, billId: string) {
  const answer = await billing.readBill({ billId });
  if (answer.ok) return answer.value;
  if (answer.refusal.reason === 'not_found') return undefined;
  return refuse('no_billing');
}

/** A bill that was corrected, or made twice without internet, leads to the one that counts. */
const MAX_STEPS = 100;
export async function groupOf(work: Pick<Work, 'billing'>, billId: string): Promise<Group> {
  let bill = await readBill(work, billId);
  for (let i = 0; bill?.replacedBy && i < MAX_STEPS; i += 1) {
    bill = (await readBill(work, bill.replacedBy)) ?? bill;
  }
  return { id: bill?.replaces.at(-1) ?? bill?.billId ?? billId, bill };
}

/** Whoever pays, reverses or gives back for the same bill takes turns from here on. */
export const lockGroup = ({ tx, session }: Pick<Work, 'tx' | 'session'>, id: string) =>
  tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtextextended(${`payments:${session.tenantId}:${id}`}, 0))`,
  );

/** The lock is taken for an id that can change while waiting for it, so it is looked up again. */
export async function lockGroupOf(work: Work, billId: string): Promise<Group> {
  let group = await groupOf(work, billId);
  for (;;) {
    await lockGroup(work, group.id);
    const now = await groupOf(work, billId);
    if (now.id === group.id) return now;
    group = now;
  }
}

type PaymentRow = typeof t.payments.$inferSelect;
export interface Payment extends PaymentRow {
  readonly reversal: typeof t.reversals.$inferSelect | null;
}

export async function moneyOf(tx: Tx, { tenantId }: TenantSession, groupId: string) {
  const rows = await tx
    .select({ payment: getTableColumns(t.payments), reversal: getTableColumns(t.reversals) })
    .from(t.payments)
    .leftJoin(
      t.reversals,
      and(eq(t.reversals.tenantId, t.payments.tenantId), eq(t.reversals.paymentId, t.payments.id)),
    )
    .where(and(eq(t.payments.tenantId, tenantId), eq(t.payments.groupId, groupId)))
    .orderBy(asc(t.payments.takenAt), asc(t.payments.createdAt));
  const returns = await tx
    .select()
    .from(t.returns)
    .where(and(eq(t.returns.tenantId, tenantId), eq(t.returns.groupId, groupId)))
    .orderBy(asc(t.returns.returnedAt), asc(t.returns.createdAt));
  const onAccount = await tx
    .select({ amountPaise: t.accounts.amountPaise })
    .from(t.accounts)
    .where(and(eq(t.accounts.tenantId, tenantId), eq(t.accounts.groupId, groupId)));
  const payments: Payment[] = rows.map((r) => ({ ...r.payment, reversal: r.reversal }));
  const sum = (all: readonly { amountPaise: number }[]) =>
    all.reduce((total, one) => total + one.amountPaise, 0);
  const moneyPaise = sum(payments.filter((p) => p.reversal === null)) - sum(returns);
  const accountPaise = sum(onAccount);
  return {
    payments,
    returns,
    /** What guests really gave, less what went back. */
    moneyPaise,
    /** What a customer pays later. */
    accountPaise,
    /** Both together: this much of the bill is settled. */
    paidPaise: moneyPaise + accountPaise,
  };
}
export type Money = Awaited<ReturnType<typeof moneyOf>>;

export const owedOn = (bill: BillSummary | undefined): number =>
  bill === undefined ? 0 : bill.payablePaise - (bill.isVoid ? 0 : bill.refundedPaise);
export const duePaise = (bill: BillSummary | undefined, { paidPaise }: Money): number =>
  Math.max(0, owedOn(bill) - paidPaise);
/**
 * What goes back to the guest. When a bill becomes less, what is on an account is lowered first: nobody
 * gets cash for what they have not paid.
 */
export const overPaise = (bill: BillSummary | undefined, money: Money): number =>
  Math.max(0, Math.min(money.paidPaise - owedOn(bill) - money.accountPaise, money.moneyPaise));

/** The phones of the guests who have this bill look again. They hear only that, and ask for themselves. */
export async function tellTable(
  { session, qr }: Pick<Work, 'session' | 'qr'>,
  bill: BillSummary | undefined,
): Promise<void> {
  if (bill === undefined || bill.orderIds.length === 0) return;
  const phones = await qr.listPhones({ orderIds: bill.orderIds });
  if (phones.ok) tellVisits(session, paymentsManifest, bill.billId, phones.value.visitIds);
}

/** What Orders was told about a bill: how much of each order is paid, and the marks that say so. */
type Settled = Pick<typeof t.bills.$inferSelect, 'settled' | 'marks'>;

/** Marks the bill's orders as paid, each for what it has on the bill and never twice for the same. */
async function settleOrders(
  { orders }: Work,
  bill: BillSummary,
  { settled, marks }: Settled,
  methods: readonly PaymentRow['method'][],
): Promise<Settled> {
  const [method = null] = new Set(methods).size === 1 ? methods : [];
  const now = { settled: { ...settled }, marks: { ...marks } };
  for (const { orderId, linesPaise } of bill.orders) {
    const amountPaise = linesPaise - (settled[orderId] ?? 0);
    if (amountPaise <= 0) continue;
    const changeId = crypto.randomUUID();
    const answer = await orders.markPaid({ changeId, orderId, amountPaise, method });
    // Without Orders, or after a restore that lost the order, the bill is paid all the same.
    if (!answer.ok) continue;
    now.settled[orderId] = linesPaise;
    now.marks[orderId] = [...(now.marks[orderId] ?? []), changeId];
  }
  return now;
}

/** The bill is not paid any more, so its orders are not either. What staff marked themselves stays. */
async function unsettleOrders({ orders }: Work, { settled, marks }: Settled): Promise<Settled> {
  const undone = new Set<string>();
  for (const [orderId, markIds] of Object.entries(marks)) {
    const changeId = crypto.randomUUID();
    const answer = await orders.undoPaid({ changeId, orderId, markIds: [...markIds] });
    // While Orders is off its marks stay, and are undone when the bill is looked at the next time.
    if (answer.ok || answer.refusal.reason === 'not_found') undone.add(orderId);
  }
  const left = <V>(of: Readonly<Record<string, V>>) =>
    Object.fromEntries(Object.entries(of).filter(([orderId]) => !undone.has(orderId)));
  return { settled: left(settled), marks: left(marks) };
}

/**
 * Works out again how far a bill is paid, after anything about it or its money changed. Take the lock
 * first. Tells the others when it has become paid.
 */
export async function refresh(work: Work, group: Group): Promise<Money> {
  const { tx, session } = work;
  const { tenantId } = session;
  const money = await moneyOf(tx, session, group.id);
  const { bill } = group;
  if (bill === undefined) return money;
  const here = and(eq(t.bills.tenantId, tenantId), eq(t.bills.id, group.id));
  const [before] = await tx.select().from(t.bills).where(here);
  const owed = owedOn(bill);
  const isPaid = !bill.isVoid && money.paidPaise >= owed;
  const told = { settled: before?.settled ?? {}, marks: before?.marks ?? {} };
  const { settled, marks } = isPaid
    ? await settleOrders(
        work,
        bill,
        told,
        // On an account is none of the ways to pay.
        money.accountPaise > 0
          ? []
          : money.payments.filter((p) => p.reversal === null).map((p) => p.method),
      )
    : bill.isVoid
      ? told
      : await unsettleOrders(work, told);
  const now = {
    billId: bill.billId,
    number: bill.number,
    label: bill.label,
    day: bill.day,
    issuedAt: new Date(bill.issuedAt),
    outletId: bill.outletId,
    isVoid: bill.isVoid,
    owedPaise: owed,
    paidPaise: money.paidPaise,
    settled,
    marks,
    updatedAt: new Date(),
  };
  await tx
    .insert(t.bills)
    .values({ tenantId, id: group.id, ...now })
    .onConflictDoUpdate({ target: [t.bills.tenantId, t.bills.id], set: now });
  const wasPaid =
    before !== undefined && !before.isVoid && before.paidPaise >= before.owedPaise
      ? before.billId === bill.billId
      : false;
  if (isPaid && !wasPaid) {
    await sendEvent(tx, session, paymentsManifest, {
      type: 'payments.bill.paid',
      recordId: bill.billId,
      changeId: work.changeId,
    });
  }
  await tellTable(work, bill);
  return money;
}

/** Payments that came before their bill, or for one that was made twice, go to the bill that counts. */
export async function bringTogether(work: Work, billId: string, group: Group): Promise<void> {
  if (billId === group.id) return;
  const { tenantId } = work.session;
  await lockGroup(work, billId);
  for (const table of [t.payments, t.returns, t.accounts, t.claims]) {
    await work.tx
      .update(table)
      .set({ groupId: group.id })
      .where(and(eq(table.tenantId, tenantId), eq(table.groupId, billId)));
  }
}

export async function namesOf(
  tx: Tx,
  { tenantId }: TenantSession,
  ids: readonly (string | null)[],
): Promise<Record<string, string>> {
  const wanted = [...new Set(ids.filter((id) => id !== null))];
  if (wanted.length === 0) return {};
  const s = data.staff;
  const people = await tx
    .select({ id: s.id, name: s.name })
    .from(s)
    .where(and(eq(s.tenantId, tenantId), inArray(s.id, wanted)));
  return Object.fromEntries(people.map((p) => [p.id, p.name]));
}

const iso = (at: Date) => at.toISOString();
export const toPaymentView = (p: Payment) => ({
  id: p.id,
  billId: p.billId,
  method: p.method,
  amountPaise: p.amountPaise,
  tenderedPaise: p.tenderedPaise,
  reference: p.reference,
  shareIndex: p.shareIndex,
  staffId: p.staffId,
  madeOffline: p.madeOffline,
  at: iso(p.takenAt),
  reversed:
    p.reversal === null
      ? null
      : {
          at: iso(p.reversal.reversedAt),
          reason: p.reversal.reason,
          staffId: p.reversal.staffId,
          approvedBy: p.reversal.approvedBy,
        },
});
export type PaymentView = ReturnType<typeof toPaymentView>;

/** All that a screen shows of what was paid for one bill. */
export async function viewOf(tx: Tx, session: TenantSession, { bill }: Group, money: Money) {
  const owed = owedOn(bill);
  return {
    billId: bill?.billId ?? null,
    number: bill?.number ?? null,
    isVoid: bill?.isVoid ?? false,
    owedPaise: owed,
    paidPaise: money.paidPaise,
    duePaise: duePaise(bill, money),
    accountPaise: money.accountPaise,
    overPaise: overPaise(bill, money),
    shares: bill?.shares.map((s) => s.payablePaise) ?? [],
    payments: money.payments.map(toPaymentView),
    returns: money.returns.map((r) => ({
      id: r.id,
      method: r.method,
      amountPaise: r.amountPaise,
      staffId: r.staffId,
      at: iso(r.returnedAt),
    })),
    people: await namesOf(tx, session, [
      ...money.payments.flatMap((p) => [
        p.staffId,
        p.reversal?.staffId ?? null,
        p.reversal?.approvedBy ?? null,
      ]),
      ...money.returns.map((r) => r.staffId),
    ]),
  };
}
export type BillMoney = Awaited<ReturnType<typeof viewOf>>;
