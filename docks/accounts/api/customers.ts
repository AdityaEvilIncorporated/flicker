import { randomUUID } from 'node:crypto';
import { toPage, type PageInput } from '@flicker/dock-sdk';
import { businessDate } from '@flicker/money';
import type { BillSummary } from '@flicker/schemas';
import { AppError } from '@flicker/station';
import { getCustomers, holdCustomer } from '@flicker/station/customers';
import { and, desc, eq, inArray, sql, type SQL } from 'drizzle-orm';
import * as t from '../db/schema';
import type { Account, AccountPage, BillOnAccount, Entry, EntryKind, PaidBy } from '../figures';
import { lockAccounts, namesOf, refuse, type Act, type Place, type Sources } from './store';

/** What customers pay later. What somebody owes is the sum of their entries. */

const a = t.customers;
const n = t.entries;
/** All of them are on one list, so there is an end to it. */
const MOST = 1_000;

const sum = sql<number>`coalesce(sum(${n.amountPaise}), 0)::float8`.mapWith(Number);

async function accountsOf({ tx, session }: Place, which?: SQL): Promise<Account[]> {
  const { tenantId } = session;
  const rows = await tx
    .select({ customerId: a.id, limitPaise: a.limitPaise, owesPaise: sum })
    .from(a)
    .leftJoin(n, and(eq(n.tenantId, a.tenantId), eq(n.customerId, a.id)))
    .where(and(eq(a.tenantId, tenantId), which))
    .groupBy(a.id, a.limitPaise);
  const people = await getCustomers(
    tx,
    tenantId,
    rows.map((row) => row.customerId),
  );
  const names = new Map(people.map((one) => [one.id, one.deleted ? null : one.name]));
  return rows.map((row) => ({ ...row, name: names.get(row.customerId) ?? null }));
}

export async function findAccount(place: Place, customerId: string): Promise<Account> {
  const [found] = await accountsOf(place, eq(a.id, customerId));
  return found ?? refuse('not_found');
}

/** Who owes the most first. Somebody who was deleted stays while they owe something. */
export async function listAccounts(place: Place): Promise<Account[]> {
  const all = await accountsOf(place);
  const people = await getCustomers(
    place.tx,
    place.session.tenantId,
    all.map((one) => one.customerId),
  );
  const gone = new Set(people.filter((one) => one.deleted).map((one) => one.id));
  return all
    .filter((one) => one.owesPaise !== 0 || !gone.has(one.customerId))
    .sort((x, y) => y.owesPaise - x.owesPaise || (x.name ?? '').localeCompare(y.name ?? ''));
}

export async function setLimit(act: Act, customerId: string, limitPaise: number): Promise<Account> {
  await lockAccounts(act);
  const { tx, session } = act;
  const { tenantId } = session;
  await holdCustomer(tx, tenantId, customerId);
  const [known] = await tx
    .select()
    .from(a)
    .where(and(eq(a.tenantId, tenantId), eq(a.id, customerId)));
  if (known === undefined) {
    if ((await tx.$count(a, eq(a.tenantId, tenantId))) >= MOST) refuse('too_many');
    await tx.insert(a).values({ tenantId, id: customerId, limitPaise });
  } else if (known.limitPaise !== limitPaise) {
    await tx
      .update(a)
      .set({ limitPaise })
      .where(and(eq(a.tenantId, tenantId), eq(a.id, customerId)));
  }
  if (known?.limitPaise !== limitPaise) {
    await act.log({
      ...{ action: 'accounts.limit_set', recordId: customerId, amountPaise: limitPaise },
    });
  }
  return findAccount(act, customerId);
}

interface NewEntry {
  readonly id?: string;
  readonly customerId: string;
  readonly kind: EntryKind;
  readonly amountPaise: number;
  readonly bill?: { readonly id: string; readonly number: string };
  readonly paidBy?: PaidBy;
  readonly entryId?: string;
  readonly note?: string | null;
  readonly approvedBy?: string | null;
}
const addEntry = ({ tx, session, changeId, at, staffId }: Act, entry: NewEntry) =>
  tx.insert(n).values({
    ...{ tenantId: session.tenantId, id: entry.id ?? changeId, customerId: entry.customerId },
    ...{ kind: entry.kind, amountPaise: entry.amountPaise, at, day: businessDate(at) },
    ...{ billId: entry.bill?.id ?? null, billNumber: entry.bill?.number ?? null },
    ...{ paidBy: entry.paidBy ?? null, entryId: entry.entryId ?? null, note: entry.note ?? null },
    ...{ byStaffId: staffId, approvedBy: entry.approvedBy ?? null },
  });

async function findEntry({ tx, session }: Place, id: string) {
  const [found] = await tx
    .select()
    .from(n)
    .where(and(eq(n.tenantId, session.tenantId), eq(n.id, id)));
  return found;
}
/** True when this very entry was saved before. Refuses an id that is used for anything else. */
async function isRepeat(
  act: Act,
  same: { customerId: string; kind: EntryKind; amountPaise: number; billIds?: readonly string[] },
): Promise<boolean> {
  const before = await findEntry(act, act.changeId);
  if (before === undefined) return false;
  const isSame =
    before.customerId === same.customerId &&
    before.kind === same.kind &&
    before.amountPaise === same.amountPaise &&
    (same.billIds === undefined || same.billIds.includes(before.billId ?? ''));
  return isSame || refuse('id_used');
}

/** Typed by a manager, such as what stood in a notebook before. The limit is for bills. */
export async function addOwed(
  act: Act,
  customerId: string,
  { amountPaise, note }: { readonly amountPaise: number; readonly note: string },
): Promise<Account> {
  await lockAccounts(act);
  const entry = { customerId, kind: 'owed' as const, amountPaise };
  await findAccount(act, customerId);
  if (!(await isRepeat(act, entry))) {
    await holdCustomer(act.tx, act.session.tenantId, customerId);
    await addEntry(act, { ...entry, note });
    await act.log({ action: 'accounts.owed_added', recordId: act.changeId, amountPaise });
  }
  return findAccount(act, customerId);
}

/** So that Shifts counts it in the drawer. Without Payments nobody counts one. */
async function tellDrawer(
  { payments, changeId }: Act,
  amountPaise: number,
  undoes?: string,
): Promise<void> {
  const told = await payments.recordCash({
    ...{ changeId, amountPaise, way: undoes === undefined ? 'in' : 'out' },
    ...(undoes !== undefined && { undoes }),
  });
  if (!told.ok && told.refusal.reason !== 'not_available') {
    throw new Error(`Payments did not record cash: ${told.refusal.reason}`);
  }
}

/** Never more than is owed: money in advance is something else, with rules of its own. */
export async function addPaid(
  act: Act,
  customerId: string,
  wanted: {
    readonly amountPaise: number;
    readonly owesPaise: number;
    readonly paidBy: PaidBy;
    readonly note: string | null;
  },
): Promise<Account> {
  await lockAccounts(act);
  const { amountPaise, paidBy, note } = wanted;
  const entry = { customerId, kind: 'paid' as const, amountPaise: -amountPaise };
  const account = await findAccount(act, customerId);
  if (await isRepeat(act, entry)) return account;
  if (account.owesPaise !== wanted.owesPaise) {
    refuse('owes_changed', { owesPaise: account.owesPaise });
  }
  if (amountPaise > account.owesPaise) refuse('more_than_owed', { owesPaise: account.owesPaise });
  // Somebody who was deleted can still pay, and nothing is written about them any more.
  if (note !== null) await holdCustomer(act.tx, act.session.tenantId, customerId);
  await addEntry(act, { ...entry, paidBy, note });
  if (paidBy === 'cash') await tellDrawer(act, amountPaise);
  await act.log({
    ...{ action: 'accounts.paid', recordId: act.changeId, amountPaise, details: { paidBy } },
  });
  return findAccount(act, customerId);
}

/** A payment or a sum that was typed wrongly. A bill is taken off instead. */
export async function takeBackEntry(act: Act, id: string, reason: string): Promise<Account> {
  await lockAccounts(act);
  const entry = await findEntry(act, id);
  if (entry === undefined || (entry.kind !== 'owed' && entry.kind !== 'paid')) {
    return refuse('not_found');
  }
  const { customerId, amountPaise } = entry;
  const undo = { customerId, kind: 'taken_back' as const, amountPaise: -amountPaise };
  if (await isRepeat(act, undo)) return findAccount(act, customerId);
  const taken = and(eq(n.tenantId, act.session.tenantId), eq(n.entryId, id));
  if ((await act.tx.$count(n, taken)) > 0) refuse('taken_back');
  const account = await findAccount(act, customerId);
  // They paid it since.
  if (amountPaise > account.owesPaise) refuse('paid_since');
  await addEntry(act, { ...undo, entryId: id, note: account.name === null ? null : reason });
  if (entry.paidBy === 'cash') await tellDrawer(act, Math.abs(amountPaise), id);
  await act.log({
    ...{ action: 'accounts.entry_taken_back', recordId: id, amountPaise: Math.abs(amountPaise) },
  });
  return findAccount(act, customerId);
}

/** A bill that was corrected leads to the one that counts. `ids` are all that it ever was. */
async function billOf({ billing }: Pick<Sources, 'billing'>, billId: string) {
  const ids = new Set([billId]);
  let bill: BillSummary | undefined;
  for (let next: string | null = billId; next !== null; next = bill.replacedBy) {
    const answer = await billing.readBill({ billId: next });
    if (!answer.ok) {
      return refuse(answer.refusal.reason === 'not_found' ? 'bill_missing' : 'no_billing');
    }
    bill = answer.value;
    if (ids.has(bill.billId) && bill.billId !== billId) break;
    for (const id of [bill.billId, ...bill.replaces]) ids.add(id);
  }
  return bill === undefined ? refuse('bill_missing') : { bill, ids: [...ids] };
}

/** How much of a bill is on whose account, the newest last. */
async function onBill({ tx, session }: Place, ids: readonly string[]) {
  return tx
    .select({ customerId: n.customerId, paise: sum })
    .from(n)
    .where(and(eq(n.tenantId, session.tenantId), inArray(n.billId, [...ids])))
    .groupBy(n.customerId)
    .having(sql`sum(${n.amountPaise}) > 0`)
    .orderBy(sql`max(${n.createdAt})`);
}

/** What is still to pay. Payments knows; without it only what is on an account counts as settled. */
async function stateOf(from: Sources, billId: string) {
  const { bill, ids } = await billOf(from, billId);
  const on = await onBill(from, ids);
  const onPaise = on.reduce((all, one) => all + one.paise, 0);
  const paid = await from.payments.readAccount({ billId });
  const owed = bill.isVoid ? 0 : bill.payablePaise - bill.refundedPaise;
  return {
    ...{ bill, on },
    knowsPayments: paid.ok,
    duePaise: paid.ok ? paid.value.duePaise : Math.max(0, owed - onPaise),
    overPaise: Math.min(onPaise, paid.ok ? paid.value.overPaise : Math.max(0, onPaise - owed)),
  };
}

export async function readBill(from: Sources, billId: string): Promise<BillOnAccount> {
  const { bill, on, duePaise } = await stateOf(from, billId);
  const people = await getCustomers(
    from.tx,
    from.session.tenantId,
    on.map((one) => one.customerId),
  );
  const names = new Map(people.map((one) => [one.id, one.deleted ? null : one.name]));
  return {
    ...{ billId: bill.billId, number: bill.number, isVoid: bill.isVoid, duePaise },
    on: on.map((one) => ({ ...one, name: names.get(one.customerId) ?? null })),
  };
}

/** Who may put something on their account, with how much more fits. */
export async function listRoom(place: Place) {
  const all = await listAccounts(place);
  return all
    .filter((one) => one.name !== null)
    .map(({ customerId, name, limitPaise, owesPaise }) => ({
      ...{ customerId, name, roomPaise: Math.max(0, limitPaise - owesPaise) },
    }))
    .sort((x, y) => (x.name ?? '').localeCompare(y.name ?? ''));
}

export async function chargeBill(
  act: Act,
  billId: string,
  wanted: {
    readonly customerId: string;
    readonly amountPaise: number;
    readonly duePaise: number;
    readonly approvalId: string | null;
  },
): Promise<BillOnAccount> {
  await lockAccounts(act);
  const { changeId } = act;
  const { customerId, amountPaise, approvalId } = wanted;
  const { ids: billIds } = await billOf(act, billId);
  if (await isRepeat(act, { customerId, kind: 'bill', amountPaise, billIds }))
    return readBill(act, billId);
  const account = await findAccount(act, customerId);
  if (account.name === null) refuse('not_found');
  const { bill, duePaise, knowsPayments } = await stateOf(act, billId);
  if (bill.isVoid) refuse('bill_void');
  if (duePaise !== wanted.duePaise) refuse('due_changed', { duePaise });
  if (amountPaise > duePaise) refuse('more_than_due', { duePaise });
  const isOver = account.owesPaise + amountPaise > account.limitPaise;
  const approvedBy = isOver
    ? await act.approve({
        action: 'credit.over_limit',
        recordId: changeId,
        amountPaise,
        approvalId,
      })
    : null;
  if (knowsPayments) {
    const put = await act.payments.putOnAccount({ changeId, billId, amountPaise, duePaise });
    // Payments was switched off, so the bill stays open there. It would be asked for twice.
    if (!put.ok) refuse('no_payments');
  }
  await addEntry(act, {
    ...{ customerId, kind: 'bill', amountPaise, approvedBy },
    bill: { id: bill.billId, number: bill.number },
  });
  await act.log(
    {
      ...{ action: 'accounts.bill_charged', recordId: changeId, amountPaise },
      details: { bill: bill.billId, overLimit: isOver },
    },
    approvedBy,
  );
  return readBill(act, billId);
}

/** Lowers accounts by this much together, the newest first. */
async function lower(
  act: Act,
  { bill, on, knowsPayments }: Awaited<ReturnType<typeof stateOf>>,
  amountPaise: number,
) {
  if (knowsPayments) {
    const { changeId } = act;
    const off = await act.payments.takeOffAccount({ changeId, billId: bill.billId, amountPaise });
    if (!off.ok) refuse('no_payments');
  }
  let left = amountPaise;
  for (const { customerId, paise } of on.toReversed()) {
    const part = Math.min(left, paise);
    if (part === 0) break;
    await addEntry(act, {
      ...{ id: randomUUID(), customerId, kind: 'bill_less', amountPaise: -part },
      bill: { id: bill.billId, number: bill.number },
    });
    left -= part;
  }
}

/** It was the wrong customer, or the guest pays now after all. All of it, so that the bill is open again. */
export async function takeBillOff(
  act: Act,
  billId: string,
  customerId: string,
): Promise<BillOnAccount> {
  await lockAccounts(act);
  const state = await stateOf(act, billId);
  const mine = state.on.filter((one) => one.customerId === customerId);
  const [one] = mine;
  // Done before, or never there. The screen shows the same either way.
  if (one === undefined) return readBill(act, billId);
  const { owesPaise } = await findAccount(act, customerId);
  if (one.paise > owesPaise) refuse('paid_since');
  await lower(act, { ...state, on: mine }, one.paise);
  await act.log({
    ...{ action: 'accounts.bill_taken_off', recordId: act.changeId, amountPaise: one.paise },
    details: { bill: state.bill.billId },
  });
  return readBill(act, billId);
}

/**
 * A bill was refunded, voided or corrected. What a customer has not paid is not owed any more, so the
 * account goes down first. If they paid since, they have something good: the account goes below zero.
 */
export async function followBill(act: Act, billId: string): Promise<void> {
  const mine = and(eq(n.tenantId, act.session.tenantId), eq(n.billId, billId));
  const { ids } = await billOf(act, billId);
  if (ids.length === 1 && (await act.tx.$count(n, mine)) === 0) return;
  await lockAccounts(act);
  const state = await stateOf(act, billId);
  if (state.overPaise > 0) await lower(act, state, state.overPaise);
}

export async function readAccount(
  place: Place,
  customerId: string,
  { after, limit }: PageInput,
): Promise<AccountPage> {
  const { tx, session } = place;
  const { tenantId } = session;
  const [account] = await accountsOf(place, eq(a.id, customerId));
  if (account === undefined) throw new AppError('NOT_FOUND');
  const mine = and(eq(n.tenantId, tenantId), eq(n.customerId, customerId));
  let older;
  if (after !== undefined) {
    const [last] = await tx
      .select({ at: sql<string>`${n.createdAt}::text` })
      .from(n)
      .where(and(mine, eq(n.id, after)));
    if (last === undefined) throw new AppError('NOT_FOUND');
    older = sql`(${n.createdAt}, ${n.id}) < (${last.at}::timestamptz, ${after}::uuid)`;
  }
  const found = await tx
    .select()
    .from(n)
    .where(and(mine, older))
    .orderBy(desc(n.createdAt), desc(n.id))
    .limit(limit + 1);
  const { rows, next } = toPage(found, limit);
  const nameOf = await namesOf(
    place,
    rows.flatMap((one) => [one.byStaffId, one.approvedBy]),
  );
  const ids = rows.map((one) => one.id);
  const undone = new Set(
    ids.length === 0
      ? []
      : (
          await tx
            .select({ id: n.entryId })
            .from(n)
            .where(and(mine, inArray(n.entryId, ids)))
        ).map((one) => one.id),
  );
  return {
    account,
    entries: rows.map((one): Entry => ({
      ...{ id: one.id, kind: one.kind, amountPaise: one.amountPaise, billId: one.billId },
      ...{ billNumber: one.billNumber, paidBy: one.paidBy, note: one.note },
      ...{ at: one.at.toISOString(), by: nameOf(one.byStaffId) },
      ...{ approvedBy: nameOf(one.approvedBy), isTakenBack: undone.has(one.id) },
    })),
    ...{ total: await tx.$count(n, mine), next },
  };
}
