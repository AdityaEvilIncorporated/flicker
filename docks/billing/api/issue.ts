import type { BusinessDetails } from '@flicker/dock-sdk';
import { lockSittings } from '@flicker/dock-sdk';
import { businessDate, type FullBill } from '@flicker/money';
import type { OrderLineView, OrdersCalls, OrderView, RewardsCalls } from '@flicker/schemas';
import { AppError } from '@flicker/station';
import { and, desc, eq, inArray, isNotNull, isNull, max } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { formatNumber, isAboveLimit, toBillLine, workOut } from '../calc';
import * as t from '../db/schema';
import {
  MAX_BILL_LINES,
  type BillLine,
  type BillNumber,
  type Buyer,
  type Business,
  type Discount,
  type TaxRules,
} from '../offline-bodies';
import { correctedBefore, tellOthers } from './calls';
import type { NewBill, PreviewInput } from './input';
import { claimNumber, copyBusiness, newestRules, taxTypeFits } from './setup';
import { findBill, lock, lockBill, refuse, type Act, type Bill } from './store';

/** Someone on a shared device. Every bill has a number from the device it was made on. */
export type DeviceAct = Act & { readonly staffId: string; readonly deviceId: string };

/** Lets through who may do it alone, else spends a manager's approval. Gives back who approved. */
export type Approve = (about: {
  readonly action: 'bills.void' | 'discounts.give' | 'payments.reverse';
  readonly recordId: string;
  readonly amountPaise: number;
  readonly approvalId: string | null;
}) => Promise<string | undefined>;

const CLOCK_SLACK_MS = 10 * 60_000;

// Orders

type Found = ReadonlyMap<string, OrderView | 'not_found' | 'not_available'>;

async function askOrders(orders: OrdersCalls, ids: readonly string[]): Promise<Found> {
  const found = new Map<string, OrderView | 'not_found' | 'not_available'>();
  for (const orderId of ids) {
    const answer = await orders.readOrder({ orderId });
    if (answer.ok) found.set(orderId, answer.value);
    else if (answer.refusal.reason === 'not_allowed') throw new AppError('FORBIDDEN');
    else found.set(orderId, answer.refusal.reason);
  }
  return found;
}

/** The orders as they are, while everyone else who bills them or changes their table waits. */
export async function lockOrders(
  act: Act,
  orders: OrdersCalls,
  orderIds: readonly string[],
): Promise<Found> {
  const ids = [...new Set(orderIds)].sort();
  if (ids.length === 0) return new Map();
  const before = await askOrders(orders, ids);
  await lockSittings(
    act.tx,
    act.session,
    [...before.values()].flatMap((o) =>
      typeof o === 'object' && o.place !== null ? [o.place.sittingId] : [],
    ),
  );
  for (const id of ids) await lock(act, `order:${id}`);
  return askOrders(orders, ids);
}

const fromOrder = (orderId: string, line: OrderLineView, typedTaxClass: string): BillLine => ({
  orderId,
  lineId: line.lineId,
  name: line.name,
  variantName: line.variantName,
  choices: line.choices.map(({ name, count }) => ({ name, count })),
  amount: line.amount,
  unitPaise: line.unitPaise,
  linePaise: line.linePaise,
  taxClass: line.taxClass ?? typedTaxClass,
});

/** Every line of these orders that is on a bill which counts, with that bill. */
export async function billedOf(
  { tx, session }: Pick<Act, 'tx' | 'session'>,
  orderIds: readonly string[],
) {
  const rows = await tx
    .select({
      orderId: t.lines.orderId,
      lineId: t.lines.orderLineId,
      billId: t.bills.id,
      number: t.bills.number,
    })
    .from(t.lines)
    .innerJoin(t.bills, and(eq(t.bills.tenantId, t.lines.tenantId), eq(t.bills.id, t.lines.billId)))
    .leftJoin(t.voids, and(eq(t.voids.tenantId, t.lines.tenantId), eq(t.voids.billId, t.bills.id)))
    .where(
      and(
        eq(t.lines.tenantId, session.tenantId),
        inArray(t.lines.orderId, [...orderIds]),
        isNull(t.voids.id),
      ),
    );
  return rows;
}

/** Lines of orders that are on a bill which counts, and that bill. */
export async function findBilled(
  { tx, session }: Pick<Act, 'tx' | 'session'>,
  lineIds: readonly string[],
): Promise<Map<string, { billId: string; number: string }>> {
  if (lineIds.length === 0) return new Map();
  const rows = await tx
    .select({ lineId: t.lines.orderLineId, billId: t.bills.id, number: t.bills.number })
    .from(t.lines)
    .innerJoin(t.bills, and(eq(t.bills.tenantId, t.lines.tenantId), eq(t.bills.id, t.lines.billId)))
    .leftJoin(t.voids, and(eq(t.voids.tenantId, t.lines.tenantId), eq(t.voids.billId, t.bills.id)))
    .where(
      and(
        eq(t.lines.tenantId, session.tenantId),
        inArray(t.lines.orderLineId, [...lineIds]),
        isNotNull(t.lines.turn),
        isNull(t.voids.id),
      ),
    );
  return new Map(
    rows.flatMap(({ lineId, ...bill }) => (lineId === null ? [] : [[lineId, bill] as const])),
  );
}

/** Whether the order was there before Billing became read-only. */
export const isOlder = (order: OrderView, since: Date): boolean =>
  Date.parse(order.begunAt ?? order.placedAt) < since.getTime();

/**
 * While Billing is read-only a bill for an open order can still be made, or put right. What has had
 * a bill before gets no service charge and no discount that its newest one did not have, also not by
 * voiding first.
 */
export async function addsToOldBill(
  { tx, session }: Pick<Act, 'tx' | 'session'>,
  wanted: {
    readonly lineIds: readonly string[];
    readonly correctsBillId: string | null;
    readonly discount: Discount | null;
    readonly serviceCharge: boolean;
  },
): Promise<boolean> {
  const { lineIds, correctsBillId, discount, serviceCharge } = wanted;
  if (discount === null && !serviceCharge) return false;
  const before =
    lineIds.length === 0
      ? []
      : await tx
          .selectDistinctOn([t.lines.orderLineId], { id: t.lines.billId })
          .from(t.lines)
          .innerJoin(
            t.bills,
            and(eq(t.bills.tenantId, t.lines.tenantId), eq(t.bills.id, t.lines.billId)),
          )
          .where(
            and(eq(t.lines.tenantId, session.tenantId), inArray(t.lines.orderLineId, [...lineIds])),
          )
          .orderBy(t.lines.orderLineId, desc(t.bills.createdAt), desc(t.bills.id));
  const ids = new Set([
    ...before.map((b) => b.id),
    ...(correctsBillId === null ? [] : [correctsBillId]),
  ]);
  for (const id of ids) {
    const old = await findBill(tx, session, id);
    if (old === undefined) continue;
    const { discountKind, discountValue, serviceChargePaise } = old.row;
    if (serviceCharge && (serviceChargePaise === null || old.chargeOff !== null)) return true;
    if (
      discount !== null &&
      (discountKind !== discount.type || discountValue === null || discountValue < discount.value)
    ) {
      return true;
    }
  }
  return false;
}

/** What of these orders is still to be billed. `instead` is the bill that this one replaces. */
async function gatherOrders(
  act: Act,
  orders: OrdersCalls,
  orderIds: readonly string[],
  rules: TaxRules,
  instead: string | null,
  readOnlySince: Date | null,
): Promise<BillLine[]> {
  const found = await lockOrders(act, orders, orderIds);
  const views = orderIds.map((orderId) => {
    const order = found.get(orderId);
    if (order === undefined || order === 'not_found') refuse('order_not_found', { orderId });
    if (order === 'not_available') refuse('orders_not_available');
    if (order.practice === true) refuse('practice_order', { orderId });
    if (readOnlySince !== null && !isOlder(order, readOnlySince)) refuse('read_only', { orderId });
    if (order.stage === 'draft') refuse('order_held', { orderId });
    if (order.stage === 'cancelled') refuse('order_cancelled', { orderId });
    return order;
  });
  // Orders of two parties are never put together by mistake.
  if (views.length > 1) {
    const sittings = new Set(views.map((o) => o.place?.sittingId ?? o.orderId));
    if (sittings.size > 1) refuse('different_tables');
  }
  const lines = views.flatMap((o) =>
    o.lines
      .filter((l) => l.cancelled === null)
      .map((l) => fromOrder(o.orderId, l, rules.typedTaxClass)),
  );
  const billed = await findBilled(
    act,
    lines.flatMap((l) => l.lineId ?? []),
  );
  const left = lines.filter((l) => {
    const on = l.lineId === null ? undefined : billed.get(l.lineId);
    return on === undefined || on.billId === instead;
  });
  if (left.length === 0 && lines.length > 0) {
    const [first] = billed.values();
    refuse('already_billed', { ...first });
  }
  return left;
}

// Working it out

interface Worked {
  readonly rules: TaxRules;
  readonly lines: readonly BillLine[];
  readonly bill: FullBill;
}

/** Gathers the lines and works out the bill, as the restaurant's rules are now. */
async function prepare(
  act: Act,
  orders: OrdersCalls,
  input: Pick<PreviewInput, 'orderIds' | 'lines' | 'discount' | 'correctsBillId'> & {
    serviceCharge: unknown;
  },
  instead: string | null,
  readOnlySince: Date | null,
): Promise<Worked> {
  if (readOnlySince !== null && input.lines.length > 0) refuse('read_only');
  const rules = await newestRules(act.tx, act.session);
  if (rules === undefined) refuse('tax_not_set');
  const lines = [
    ...(await gatherOrders(act, orders, input.orderIds, rules, instead, readOnlySince)),
    ...input.lines.map((l) => toBillLine(l, rules.typedTaxClass)),
  ];
  if (lines.length === 0) refuse('nothing_to_bill');
  if (lines.length > MAX_BILL_LINES) refuse('bill_too_long');
  const { discount } = input;
  const serviceCharge = input.serviceCharge !== null;
  if (serviceCharge && rules.serviceCharge === null) refuse('no_service_charge');
  if (readOnlySince !== null) {
    const { correctsBillId } = input;
    const lineIds = lines.flatMap((l) => l.lineId ?? []);
    if (await addsToOldBill(act, { lineIds, correctsBillId, discount, serviceCharge })) {
      refuse('read_only');
    }
  }
  try {
    return { rules, lines, bill: workOut({ rules, lines, discount, serviceCharge }) };
  } catch (err) {
    if (err instanceof RangeError) refuse('amount_wrong');
    throw err;
  }
}

/** What the bill would be. Nothing is saved and no number is used. */
export async function preview(
  act: Act,
  orders: OrdersCalls,
  input: PreviewInput,
  readOnlySince: Date | null,
) {
  const { rules, lines, bill } = await prepare(
    act,
    orders,
    input,
    input.correctsBillId,
    readOnlySince,
  );
  return {
    lines: lines.map((l, i) => ({ position: i + 1, ...l })),
    subtotalPaise: bill.subtotal,
    discountPaise: bill.discount,
    /** Someone who may not give a discount needs a manager's PIN for this one. */
    discountNeedsApproval: input.discount !== null && isAboveLimit(rules, bill),
    serviceCharge:
      bill.serviceCharge === null
        ? null
        : { percent: bill.serviceCharge.percent, amountPaise: bill.serviceCharge.amount },
    taxablePaise: bill.taxable,
    cgstPaise: bill.cgst,
    sgstPaise: bill.sgst,
    vatPaise: bill.vat,
    taxes: bill.taxes,
    vatTotals: bill.vatTotals,
    roundOffPaise: bill.roundOff,
    totalPaise: bill.total,
  };
}

// Saving

export interface BillToSave extends Worked {
  readonly billId: string;
  readonly number: BillNumber;
  readonly business: Business;
  readonly label: string | null;
  readonly discount: Discount | null;
  readonly discountApprovedBy: string | null;
  readonly agreedAt: string | null;
  readonly buyer: Buyer | null;
  readonly correctsBillId: string | null;
  /** Made without internet for something that is on this bill already. It is void from the start. */
  readonly duplicate: { readonly of: string; readonly approvedBy: string | null } | null;
}

/** Adds the rows of a new bill. Everything is checked before. */
export async function insertBill(act: DeviceAct, given: BillToSave): Promise<void> {
  const { tx, session, staffId, deviceId } = act;
  const { tenantId } = session;
  const { billId, number, rules, bill, lines, discount } = given;
  const { serviceCharge } = bill;
  await tx.insert(t.bills).values({
    tenantId,
    id: billId,
    ...number,
    number: formatNumber(number.series, number.financialYear, number.sequence),
    businessId: given.business.id,
    rulesId: rules.id,
    regime: rules.regime,
    day: businessDate(act.at),
    label: given.label,
    lineCount: lines.length,
    subtotalPaise: bill.subtotal,
    discountKind: discount?.type ?? null,
    discountValue: discount?.value ?? null,
    discountPaise: bill.discount,
    discountReason: discount?.reason ?? null,
    discountApprovedBy: given.discountApprovedBy,
    ...(serviceCharge !== null && given.agreedAt !== null
      ? {
          serviceChargePercent: serviceCharge.percent,
          serviceChargePaise: serviceCharge.amount,
          serviceChargeTaxClass: serviceCharge.taxClass,
          serviceChargeCgstPaise: serviceCharge.cgst,
          serviceChargeSgstPaise: serviceCharge.sgst,
          serviceChargeBy: staffId,
          serviceChargeAgreedAt: new Date(given.agreedAt),
        }
      : {}),
    taxablePaise: bill.taxable,
    cgstPaise: bill.cgst,
    sgstPaise: bill.sgst,
    vatPaise: bill.vat,
    roundToRupee: rules.roundToRupee,
    roundOffPaise: bill.roundOff,
    totalPaise: bill.total,
    correctsBillId: given.correctsBillId,
    buyerName: given.buyer?.name ?? null,
    buyerAddress: given.buyer?.address ?? null,
    buyerGstin: given.buyer?.gstin ?? null,
    staffId,
    deviceId,
    madeOffline: act.offline,
    issuedAt: act.at,
  });
  // Before its lines: the database takes a line twice only for a bill that is void already.
  if (given.duplicate !== null) {
    await tx.insert(t.voids).values({
      tenantId,
      id: randomUUID(),
      billId,
      kind: 'duplicate',
      otherBillId: given.duplicate.of,
      reason: 'Billed twice without internet',
      staffId,
      deviceId,
      approvedBy: given.duplicate.approvedBy,
      voidedAt: act.at,
    });
  }

  const orderLineIds = lines.flatMap((l) => l.lineId ?? []);
  const turns = new Map<string | null, number | null>();
  if (orderLineIds.length > 0 && given.duplicate === null) {
    const rows = await tx
      .select({ lineId: t.lines.orderLineId, last: max(t.lines.turn) })
      .from(t.lines)
      .where(and(eq(t.lines.tenantId, tenantId), inArray(t.lines.orderLineId, orderLineIds)))
      .groupBy(t.lines.orderLineId);
    for (const { lineId, last } of rows) turns.set(lineId, last);
  }
  await tx.insert(t.lines).values(
    lines.map((line, i) => {
      const taxed = bill.lines[i];
      if (taxed === undefined) throw new Error('A line was not worked out');
      const { amount } = line;
      return {
        tenantId,
        billId,
        position: i + 1,
        lineCount: lines.length,
        orderId: line.orderId,
        orderLineId: line.lineId,
        turn:
          line.lineId === null || given.duplicate !== null
            ? null
            : (turns.get(line.lineId) ?? 0) + 1,
        name: line.name,
        variantName: line.variantName,
        choices: line.choices,
        unit: amount.unit,
        quantity: amount.unit === 'piece' ? amount.count : amount.grams,
        unitPaise: line.unitPaise,
        amountPaise: line.linePaise,
        taxClass: line.taxClass,
        discountPaise: taxed.discount,
        taxablePaise: taxed.taxable,
        cgstPaise: taxed.cgst,
        sgstPaise: taxed.sgst,
        vatPaise: taxed.vat,
      };
    }),
  );

  await act.log({ action: 'bills.issue', recordId: billId, amountPaise: bill.total });
  if (discount !== null) {
    await act.log(
      { action: 'discounts.give', recordId: billId, amountPaise: bill.discount },
      given.discountApprovedBy ?? undefined,
    );
  }
  if (serviceCharge !== null) {
    await act.log({
      action: 'bills.service_charge_added',
      recordId: billId,
      amountPaise: serviceCharge.amount,
      details: { percent: serviceCharge.percent },
    });
  }
  // One that was billed twice counts for nobody, but a guest may have paid on it.
  await tellOthers(act, given.duplicate === null ? 'issued' : 'changed', billId);
}

/** Whether this is the bill that was saved with this id. If not, two devices made up the same id. */
export const isSameBill = (
  { row }: Bill,
  sent: {
    readonly number: BillNumber;
    readonly totalPaise: number;
    readonly label: string | null;
    readonly buyer: Buyer | null;
  },
): boolean =>
  row.series === sent.number.series &&
  row.financialYear === sent.number.financialYear &&
  row.sequence === sent.number.sequence &&
  row.totalPaise === sent.totalPaise &&
  row.label === sent.label &&
  row.buyerGstin === (sent.buyer?.gstin ?? null) &&
  row.buyerName === (sent.buyer?.name ?? null) &&
  row.buyerAddress === (sent.buyer?.address ?? null);

/** Puts what staff chose from Rewards on the bill, in this transaction. Gives the name it goes by. */
async function confirmOffer(
  act: DeviceAct,
  rewards: RewardsCalls,
  { id: billId, offer, discount, orderIds, corrects }: NewBill,
  subtotalPaise: number,
): Promise<Discount | null> {
  if (offer === null || discount === null) return discount;
  const replaces =
    corrects === null
      ? []
      : [corrects.billId, ...(await correctedBefore(act.tx, act.session, corrects.billId))];
  const answer = await rewards.useOffer({
    changeId: billId,
    pickId: offer.pickId,
    billId,
    replaces,
    orderIds,
    subtotalPaise,
    discount: { type: discount.type, value: discount.value },
  });
  if (answer.ok) return { ...discount, reason: answer.value.name };
  const { reason } = answer.refusal;
  return refuse(reason === 'offer_changed' || reason === 'offer_ended' ? reason : 'offer_off');
}

/** Makes a bill with internet. `details` are the restaurant's own, null while it is not approved. */
export async function issueBill(
  act: DeviceAct,
  { orders, rewards }: { readonly orders: OrdersCalls; readonly rewards: RewardsCalls },
  input: NewBill,
  details: BusinessDetails | null,
  approve: Approve,
  readOnlySince: Date | null,
): Promise<{ bill: Bill; repeat: boolean }> {
  const { tx, session } = act;
  await lock(act, `bill:${input.id}`);
  const earlier = await findBill(tx, session, input.id);
  if (earlier !== undefined) {
    if (!isSameBill(earlier, input)) refuse('id_used');
    return { bill: earlier, repeat: true };
  }
  if (details === null) refuse('legal_details_needed');
  const agreedAt = input.serviceCharge?.agreedAt ?? null;
  if (agreedAt !== null && Date.parse(agreedAt) > act.at.getTime() + CLOCK_SLACK_MS) {
    refuse('wrong_time');
  }

  const { corrects } = input;
  if (corrects !== null) {
    if (corrects.billId === input.id) refuse('id_used');
    await voidBill(act, { ...corrects, kind: 'correction', otherBillId: input.id }, approve);
  }
  const asked = { ...input, correctsBillId: corrects?.billId ?? null };
  const worked = await prepare(act, orders, asked, null, readOnlySince);
  const { rules, bill } = worked;
  if (!taxTypeFits(rules.regime, details.gstin)) refuse('tax_type_mismatch');
  if (input.buyer !== null && rules.regime === 'unregistered') refuse('buyer_needs_gst');
  if (bill.total !== input.totalPaise) refuse('total_changed', { totalPaise: bill.total });
  const discount = await confirmOffer(act, rewards, input, bill.subtotal);
  const approvedBy =
    input.offer === null && discount !== null && isAboveLimit(rules, bill)
      ? await approve({
          action: 'discounts.give',
          recordId: input.id,
          amountPaise: bill.discount,
          approvalId: input.approvalId,
        })
      : undefined;
  const business = await copyBusiness(act, details);
  await claimNumber(act, input.number);
  await insertBill(act, {
    ...worked,
    billId: input.id,
    number: input.number,
    business,
    label: input.label,
    discount,
    discountApprovedBy: approvedBy ?? null,
    agreedAt,
    buyer: input.buyer,
    correctsBillId: corrects?.billId ?? null,
    duplicate: null,
  });
  const saved = await findBill(tx, session, input.id);
  if (saved === undefined) throw new Error('The new bill is not there');
  return { bill: saved, repeat: false };
}

/** Only in the month of the bill. It stays, with its number. What was on it can be billed again. */
export async function voidBill(
  act: Act,
  wanted: {
    readonly billId: string;
    readonly reason: string;
    readonly approvalId: string | null;
    readonly kind: 'void' | 'correction';
    readonly otherBillId: string | null;
  },
  approve: Approve,
): Promise<{ repeat: boolean }> {
  const { billId, kind, otherBillId, reason } = wanted;
  const { row, voided, refunds, credits } = await lockBill(act, billId);
  // For a correction the request's own id may be used for the new bill, so each void has its own.
  const id = kind === 'void' ? act.changeId : randomUUID();
  if (voided !== null) {
    if (voided.id === id) return { repeat: true };
    refuse('already_void');
  }
  if (refunds.length > 0) refuse('has_refunds');
  // Its tax is lowered already. What is left can only be refunded.
  if (credits.length > 0) refuse('has_credit_note');
  // The month's tax may be paid. After that only a refund lowers it, with a credit note.
  if (businessDate(act.at).slice(0, 7) !== row.day.slice(0, 7)) refuse('month_over');
  const approvedBy = await approve({
    action: 'bills.void',
    recordId: billId,
    amountPaise: row.totalPaise,
    approvalId: wanted.approvalId,
  });
  await act.tx.insert(t.voids).values({
    tenantId: act.session.tenantId,
    id,
    billId,
    kind,
    otherBillId,
    reason,
    staffId: act.staffId,
    deviceId: act.deviceId,
    approvedBy: approvedBy ?? null,
    voidedAt: act.at,
  });
  await act.log(
    {
      action: 'bills.void',
      recordId: billId,
      amountPaise: row.totalPaise,
      details: { kind, ...(otherBillId !== null ? { otherBill: otherBillId } : {}) },
    },
    approvedBy,
  );
  await tellOthers(act, 'changed', billId);
  return { repeat: false };
}
