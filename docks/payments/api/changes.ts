import { data } from '@flicker/db';
import type { ApprovalAction } from '@flicker/station/staff';
import { AppError } from '@flicker/station';
import { and, eq } from 'drizzle-orm';
import * as t from '../db/schema';
import type { Method, OfflinePayment } from '../offline-bodies';
import {
  duePaise,
  indiaDay,
  lockGroupOf,
  moneyOf,
  owedOn,
  refresh,
  refuse,
  type Act,
  type Group,
  type Money,
} from './store';

/** Asks for a manager's yes when whoever does it may not do so alone. Gives the manager, if any. */
export type Approve = (about: {
  readonly action: ApprovalAction;
  readonly recordId: string;
  readonly amountPaise: number;
  readonly approvalId: string | null;
}) => Promise<string | undefined>;

export interface Done {
  readonly group: Group;
  readonly money: Money;
  readonly repeat: boolean;
  /** Saved, and staff should look at it. Only for what was made without internet. */
  readonly review?: string;
}

/** Money is in a drawer or on a phone somewhere, so it is always taken and given at a shared device. */
function onDevice({ staffId, deviceId }: Act) {
  if (staffId === null || deviceId === null) throw new AppError('DEVICE_REQUIRED');
  return { staffId, deviceId };
}

async function outletOf({ tx, session }: Act, deviceId: string): Promise<string | null> {
  const d = data.devices;
  const [found] = await tx
    .select({ outletId: d.outletId })
    .from(d)
    .where(and(eq(d.tenantId, session.tenantId), eq(d.id, deviceId)));
  return found?.outletId ?? null;
}

/**
 * Records what a guest paid. With internet the amount must fit what is to pay now. Without, the money
 * was taken long before the server hears of it, so it is always kept and `review` says what is odd.
 */
export async function takePayment(
  act: Act,
  wanted: OfflinePayment & { readonly duePaise?: number; readonly more?: boolean },
): Promise<Done> {
  const { tx, session, changeId, at, offline } = act;
  const { tenantId } = session;
  const { staffId, deviceId } = onDevice(act);
  const { billId, method, amountPaise, tenderedPaise, reference, shareIndex } = wanted;
  const group = await lockGroupOf(act, billId);
  const [earlier] = await tx
    .select()
    .from(t.payments)
    .where(and(eq(t.payments.tenantId, tenantId), eq(t.payments.id, changeId)));
  if (earlier !== undefined) {
    const same =
      earlier.billId === billId && earlier.amountPaise === amountPaise && earlier.method === method;
    if (!same) refuse('id_used');
    return { group, money: await moneyOf(tx, session, group.id), repeat: true };
  }
  const { bill } = group;
  const due = duePaise(bill, await moneyOf(tx, session, group.id));
  let review: string | undefined;
  if (bill === undefined) review = 'bill_missing';
  else if (bill.isVoid) review = 'bill_void';
  else if (amountPaise > due) review = 'paid_more';
  if (!offline) {
    if (review === 'bill_missing' || review === 'bill_void') refuse(review);
    // Somebody else took a payment, or the bill changed, since this screen was drawn.
    if (wanted.duePaise !== due) refuse('due_changed', { duePaise: due });
    if (review === 'paid_more' && (method === 'cash' || wanted.more !== true)) {
      refuse('paid_more', { duePaise: due });
    }
  }
  await tx.insert(t.payments).values({
    tenantId,
    id: changeId,
    billId,
    groupId: group.id,
    method,
    amountPaise,
    tenderedPaise,
    reference,
    shareIndex,
    staffId,
    deviceId,
    outletId: await outletOf(act, deviceId),
    madeOffline: offline,
    takenAt: at,
    day: indiaDay(at),
  });
  await act.log({
    action: 'payments.taken',
    recordId: changeId,
    amountPaise,
    details: { bill: billId, method },
  });
  const money = await refresh(act, group);
  return { group, money, repeat: false, ...(offline && review !== undefined ? { review } : {}) };
}

/** Recorded by mistake. The whole payment goes, and the right one is recorded again. */
export async function reversePayment(
  act: Act,
  wanted: {
    readonly paymentId: string;
    readonly reason: string;
    readonly approvalId: string | null;
  },
  approve: Approve,
): Promise<Done> {
  const { tx, session, changeId, at } = act;
  const { tenantId } = session;
  const { paymentId, reason, approvalId } = wanted;
  const [found] = await tx
    .select({ billId: t.payments.billId })
    .from(t.payments)
    .where(and(eq(t.payments.tenantId, tenantId), eq(t.payments.id, paymentId)));
  if (found === undefined) refuse('not_found');
  const group = await lockGroupOf(act, found.billId);
  const before = await moneyOf(tx, session, group.id);
  const payment = before.payments.find((p) => p.id === paymentId);
  if (payment === undefined) refuse('not_found');
  if (payment.reversal !== null) {
    if (payment.reversal.id !== changeId) refuse('reversed_already');
    return { group, money: before, repeat: true };
  }
  const { amountPaise } = payment;
  // Part of it went back to the guest already, so it did come in.
  if (amountPaise > before.paidPaise) refuse('given_back');
  const approvedBy = await approve({
    action: 'payments.reverse',
    recordId: paymentId,
    amountPaise,
    approvalId,
  });
  await tx.insert(t.reversals).values({
    tenantId,
    id: changeId,
    paymentId,
    reason,
    staffId: act.staffId,
    deviceId: act.deviceId,
    approvedBy: approvedBy ?? null,
    reversedAt: at,
    day: indiaDay(at),
  });
  await act.log(
    {
      action: 'payments.undone',
      recordId: paymentId,
      amountPaise,
      details: { bill: payment.billId, method: payment.method },
    },
    approvedBy,
  );
  return { group, money: await refresh(act, group), repeat: false };
}

/**
 * Gives back what guests paid too much. Never more than that: a refund or a void was allowed by a
 * manager before, so this needs no PIN of its own.
 */
export async function giveBack(
  act: Act,
  wanted: { readonly billId: string; readonly method: Method; readonly amountPaise: number },
): Promise<Done> {
  const { tx, session, changeId, at } = act;
  const { tenantId } = session;
  const { staffId, deviceId } = onDevice(act);
  const { billId, method, amountPaise } = wanted;
  const group = await lockGroupOf(act, billId);
  const before = await moneyOf(tx, session, group.id);
  const [earlier] = await tx
    .select()
    .from(t.returns)
    .where(and(eq(t.returns.tenantId, tenantId), eq(t.returns.id, changeId)));
  if (earlier !== undefined) {
    const same = earlier.groupId === group.id && earlier.amountPaise === amountPaise;
    if (!same || earlier.method !== method) refuse('id_used');
    return { group, money: before, repeat: true };
  }
  if (group.bill === undefined) refuse('bill_missing');
  const over = before.paidPaise - owedOn(group.bill);
  if (amountPaise > over) refuse('more_than_over', { overPaise: Math.max(0, over) });
  await tx.insert(t.returns).values({
    tenantId,
    id: changeId,
    billId: group.bill.billId,
    groupId: group.id,
    method,
    amountPaise,
    staffId,
    deviceId,
    outletId: await outletOf(act, deviceId),
    returnedAt: at,
    day: indiaDay(at),
  });
  await act.log({
    action: 'payments.given_back',
    recordId: changeId,
    amountPaise,
    details: { bill: group.bill.billId, method },
  });
  return { group, money: await refresh(act, group), repeat: false };
}
