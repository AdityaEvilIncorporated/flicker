import { and, eq } from 'drizzle-orm';
import { splitByItem, splitByPerson, withoutCharge } from '../calc';
import * as t from '../db/schema';
import type { Split } from '../offline-bodies';
import { tellOthers } from './calls';
import { creditForCharge, creditForRefund, giveNote, needsNote } from './credit';
import type { Approve } from './issue';
import { lockBill, payablePaise, refundedPaise, refuse, type Act, type Bill } from './store';

/**
 * Records that money went back, or that a line got smaller. A tax invoice gets a credit note for it.
 * How it is paid back belongs to Payments.
 */
export async function refundBill(
  act: Act,
  wanted: {
    readonly billId: string;
    readonly amountPaise: number;
    readonly reason: string;
    /** Of a tax invoice, if only some lines get smaller. */
    readonly lines: readonly { readonly position: number; readonly amountPaise: number }[] | null;
    readonly approvalId: string | null;
  },
  approve: Approve,
): Promise<{ repeat: boolean }> {
  const { billId, amountPaise, reason, lines, approvalId } = wanted;
  const { tenantId } = act.session;
  const bill = await lockBill(act, billId);
  const [earlier] = await act.tx
    .select()
    .from(t.refunds)
    .where(and(eq(t.refunds.tenantId, tenantId), eq(t.refunds.id, act.changeId)));
  if (earlier !== undefined) {
    if (earlier.billId !== billId || earlier.amountPaise !== amountPaise) refuse('id_used');
    return { repeat: true };
  }
  if (bill.voided !== null) refuse('bill_void');
  const leftPaise = payablePaise(bill) - refundedPaise(bill);
  if (amountPaise > leftPaise) refuse('more_than_bill', { leftPaise });
  if (lines !== null && !needsNote(bill)) refuse('no_credit_note');
  const credit = needsNote(bill) ? creditForRefund(bill, amountPaise, lines) : null;
  const approvedBy = await approve({
    action: 'payments.reverse',
    recordId: act.changeId,
    amountPaise,
    approvalId,
  });
  if (credit !== null) await giveNote(act, bill, credit, { refundId: act.changeId });
  await act.tx.insert(t.refunds).values({
    tenantId,
    id: act.changeId,
    billId,
    amountPaise,
    reason,
    staffId: act.staffId,
    deviceId: act.deviceId,
    approvedBy: approvedBy ?? null,
    refundedAt: act.at,
  });
  await act.log(
    {
      action: 'payments.reverse',
      recordId: act.changeId,
      amountPaise,
      details: { bill: billId },
    },
    approvedBy,
  );
  await tellOthers(act, 'changed', billId);
  return { repeat: false };
}

/** Null for a bill without a service charge. */
function lessWithoutCharge({ row }: Bill) {
  const { serviceChargePaise: taxable, totalPaise, roundOffPaise, roundToRupee } = row;
  if (taxable === null) return null;
  const cgst = row.serviceChargeCgstPaise ?? 0;
  const sgst = row.serviceChargeSgstPaise ?? 0;
  return withoutCharge({
    totalPaise,
    roundOffPaise,
    roundToRupee,
    charge: { taxable, cgst, sgst },
  });
}

/** The diner does not want it after all. Anyone on the staff may do this, without a PIN. */
export async function takeChargeOff(act: Act, billId: string): Promise<{ repeat: boolean }> {
  const bill = await lockBill(act, billId);
  // Two people may have tapped it.
  if (bill.chargeOff !== null) return { repeat: true };
  if (bill.voided !== null) refuse('bill_void');
  const less = lessWithoutCharge(bill);
  if (less === null) refuse('no_service_charge');
  if (less.amountPaise > payablePaise(bill) - refundedPaise(bill)) refuse('has_refunds');
  const credit = needsNote(bill) ? creditForCharge(bill, less.roundOffPaise) : null;
  if (credit !== null) await giveNote(act, bill, credit, { removalId: act.changeId });
  await act.tx.insert(t.chargeRemovals).values({
    tenantId: act.session.tenantId,
    id: act.changeId,
    billId,
    ...less,
    staffId: act.staffId,
    deviceId: act.deviceId,
    removedAt: act.at,
  });
  await act.log({
    action: 'bills.service_charge_removed',
    recordId: billId,
    amountPaise: less.amountPaise,
  });
  await tellOthers(act, 'changed', billId);
  return { repeat: false };
}

/** Who pays how much. Always exactly what is to be paid, and nothing about the bill changes. */
export async function splitBill(
  act: Act,
  wanted: { readonly billId: string; readonly split: Split; readonly payablePaise: number },
): Promise<{ repeat: boolean }> {
  const { billId, split } = wanted;
  const { tenantId } = act.session;
  const bill = await lockBill(act, billId);
  const [earlier] = await act.tx
    .select()
    .from(t.splits)
    .where(and(eq(t.splits.tenantId, tenantId), eq(t.splits.id, act.changeId)));
  if (earlier !== undefined) {
    if (earlier.billId !== billId) refuse('id_used');
    return { repeat: true };
  }
  if (bill.voided !== null) refuse('bill_void');
  const payable = payablePaise(bill);
  if (payable !== wanted.payablePaise) refuse('total_changed', { payablePaise: payable });

  let parts: (typeof t.splits.$inferInsert)['parts'];
  if (split.kind === 'equal') {
    parts = splitByPerson(payable, split.people).map((amountPaise) => ({ amountPaise }));
  } else {
    const lines = bill.lines.map((l) => ({
      position: l.position,
      paise: l.taxablePaise + l.cgstPaise + l.sgstPaise + l.vatPaise,
    }));
    const amounts = splitByItem(payable, lines, split.people);
    if (amounts === null) refuse('lines_do_not_match');
    parts = amounts.map((amountPaise, i) => ({
      amountPaise,
      lines: split.people[i]?.lines ?? [],
    }));
  }
  await act.tx.insert(t.splits).values({
    tenantId,
    id: act.changeId,
    billId,
    kind: split.kind,
    payablePaise: payable,
    parts,
    staffId: act.staffId,
    deviceId: act.deviceId,
    splitAt: act.at,
  });
  return { repeat: false };
}
