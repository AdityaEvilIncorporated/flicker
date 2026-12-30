import { data, type TenantSession, type Tx } from '@flicker/db';
import { billTitle, readTaxClass, taxRows } from '@flicker/money';
import type { recordActivity } from '@flicker/station/activity';
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import * as t from '../db/schema';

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
  readonly log: (activity: Omit<Activity, 'approvedBy'>, approvedBy?: string) => Promise<void>;
}

/** Others who lock the same thing wait until this transaction ends. `bill:` is also used in SQL. */
export const lock = (
  { tx, session }: Pick<Act, 'tx' | 'session'>,
  what: `bill:${string}` | `order:${string}` | `series:${string}` | 'setup' | `device:${string}`,
) =>
  tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtextextended(${`billing:${session.tenantId}:${what}`}, 0))`,
  );

type Row = typeof t.bills.$inferSelect;
type LineRow = typeof t.lines.$inferSelect;

export interface Bill {
  readonly row: Row;
  readonly business: typeof t.businesses.$inferSelect;
  readonly lines: readonly LineRow[];
  readonly voided: typeof t.voids.$inferSelect | null;
  readonly refunds: readonly (typeof t.refunds.$inferSelect)[];
  readonly chargeOff: typeof t.chargeRemovals.$inferSelect | null;
  /** The newest, whether or not it still fits. */
  readonly split: typeof t.splits.$inferSelect | null;
  /** The names of everyone who did something to it. */
  readonly people: Readonly<Record<string, string>>;
  /** The numbers of the bills it replaces, or that count instead of it, by their ids. */
  readonly numbers: Readonly<Record<string, string>>;
}

/** Whole bills, in the order of `rows`. */
export async function withContents(
  tx: Tx,
  { tenantId }: TenantSession,
  rows: readonly Row[],
): Promise<Bill[]> {
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.id);
  const businessIds = [...new Set(rows.map((r) => r.businessId))];
  const businesses = await tx
    .select()
    .from(t.businesses)
    .where(and(eq(t.businesses.tenantId, tenantId), inArray(t.businesses.id, businessIds)));
  const lines = await tx
    .select()
    .from(t.lines)
    .where(and(eq(t.lines.tenantId, tenantId), inArray(t.lines.billId, ids)))
    .orderBy(asc(t.lines.position));
  const voids = await tx
    .select()
    .from(t.voids)
    .where(and(eq(t.voids.tenantId, tenantId), inArray(t.voids.billId, ids)));
  const refunds = await tx
    .select()
    .from(t.refunds)
    .where(and(eq(t.refunds.tenantId, tenantId), inArray(t.refunds.billId, ids)))
    .orderBy(asc(t.refunds.createdAt), asc(t.refunds.id));
  const removals = await tx
    .select()
    .from(t.chargeRemovals)
    .where(and(eq(t.chargeRemovals.tenantId, tenantId), inArray(t.chargeRemovals.billId, ids)));
  const splits = await tx
    .selectDistinctOn([t.splits.billId])
    .from(t.splits)
    .where(and(eq(t.splits.tenantId, tenantId), inArray(t.splits.billId, ids)))
    .orderBy(t.splits.billId, desc(t.splits.createdAt), desc(t.splits.id));

  const isThere = (id: string | null): id is string => id !== null;
  const staffIds = [
    ...rows.flatMap((r) => [r.staffId, r.discountApprovedBy, r.serviceChargeBy]),
    ...voids.flatMap((v) => [v.staffId, v.approvedBy]),
    ...refunds.flatMap((r) => [r.staffId, r.approvedBy]),
    ...removals.map((r) => r.staffId),
  ].filter(isThere);
  const s = data.staff;
  const people =
    staffIds.length === 0
      ? []
      : await tx
          .select({ id: s.id, name: s.name })
          .from(s)
          .where(and(eq(s.tenantId, tenantId), inArray(s.id, [...new Set(staffIds)])));
  const otherIds = [
    ...rows.map((r) => r.correctsBillId),
    ...voids.map((v) => v.otherBillId),
  ].filter(isThere);
  const others =
    otherIds.length === 0
      ? []
      : await tx
          .select({ id: t.bills.id, number: t.bills.number })
          .from(t.bills)
          .where(and(eq(t.bills.tenantId, tenantId), inArray(t.bills.id, [...new Set(otherIds)])));
  const pick = (from: readonly { id: string; text: string }[], ids: readonly (string | null)[]) =>
    Object.fromEntries(from.filter((f) => ids.includes(f.id)).map((f) => [f.id, f.text]));
  const names = people.map((p) => ({ id: p.id, text: p.name }));
  const numbers = others.map((o) => ({ id: o.id, text: o.number }));

  const linesOf = Map.groupBy(lines, (l) => l.billId);
  const refundsOf = Map.groupBy(refunds, (r) => r.billId);
  return rows.map((row) => {
    const business = businesses.find((b) => b.id === row.businessId);
    if (business === undefined) throw new Error('A bill without its business details');
    const voided = voids.find((v) => v.billId === row.id) ?? null;
    const refunds = refundsOf.get(row.id) ?? [];
    const chargeOff = removals.find((r) => r.billId === row.id) ?? null;
    return {
      row,
      business,
      lines: linesOf.get(row.id) ?? [],
      voided,
      refunds,
      chargeOff,
      split: splits.find((s) => s.billId === row.id) ?? null,
      people: pick(names, [
        row.staffId,
        row.discountApprovedBy,
        row.serviceChargeBy,
        voided?.staffId ?? null,
        voided?.approvedBy ?? null,
        chargeOff?.staffId ?? null,
        ...refunds.flatMap((r) => [r.staffId, r.approvedBy]),
      ]),
      numbers: pick(numbers, [row.correctsBillId, voided?.otherBillId ?? null]),
    };
  });
}

export async function findBill(
  tx: Tx,
  session: TenantSession,
  id: string,
): Promise<Bill | undefined> {
  const rows = await tx
    .select()
    .from(t.bills)
    .where(and(eq(t.bills.tenantId, session.tenantId), eq(t.bills.id, id)));
  return (await withContents(tx, session, rows))[0];
}

/** Whoever adds something to a bill takes turns from here on. */
export async function lockBill(act: Pick<Act, 'tx' | 'session'>, id: string): Promise<Bill> {
  await lock(act, `bill:${id}`);
  const bill = await findBill(act.tx, act.session, id);
  if (bill === undefined) refuse('not_found');
  return bill;
}

export const refundedPaise = (bill: Bill): number =>
  bill.refunds.reduce((sum, r) => sum + r.amountPaise, 0);

/** What the guests have to pay in all, whether or not they have. Nothing for a void bill. */
export const payablePaise = (bill: Bill): number =>
  bill.voided === null ? bill.row.totalPaise - (bill.chargeOff?.amountPaise ?? 0) : 0;

const iso = (at: Date) => at.toISOString();

/** What screens get. */
export function toView(bill: Bill) {
  const { row, business, voided, chargeOff, split } = bill;
  const { serviceChargePercent, serviceChargePaise, serviceChargeTaxClass } = row;
  const hasCharge =
    serviceChargePercent !== null && serviceChargePaise !== null && serviceChargeTaxClass !== null;
  const taxed = bill.lines.map((l) => ({
    taxClass: l.taxClass,
    taxable: l.taxablePaise,
    cgst: l.cgstPaise,
    sgst: l.sgstPaise,
    vat: l.vatPaise,
  }));
  if (hasCharge) {
    taxed.push({
      taxClass: serviceChargeTaxClass,
      taxable: serviceChargePaise,
      cgst: row.serviceChargeCgstPaise ?? 0,
      sgst: row.serviceChargeSgstPaise ?? 0,
      vat: 0,
    });
  }
  const { taxes, vatTotals } = taxRows(
    taxed.map((part) => {
      const taxClass = readTaxClass(part.taxClass);
      if (taxClass === null) throw new Error('A saved bill has a tax that cannot be read');
      return { ...part, taxClass };
    }),
    row.regime,
  );
  const payable = payablePaise(bill);
  return {
    billId: row.id,
    number: row.number,
    title: billTitle(row.regime, business.gstin),
    regime: row.regime,
    business: {
      name: business.name,
      legalName: business.legalName,
      address: business.address,
      gstin: business.gstin,
      fssai: business.fssai,
    },
    day: row.day,
    issuedAt: iso(row.issuedAt),
    madeOffline: row.madeOffline,
    staffId: row.staffId,
    deviceId: row.deviceId,
    label: row.label,
    lines: bill.lines.map((l) => ({
      position: l.position,
      orderId: l.orderId,
      lineId: l.orderLineId,
      name: l.name,
      variantName: l.variantName,
      choices: l.choices,
      amount:
        l.unit === 'piece'
          ? { unit: 'piece' as const, count: l.quantity }
          : { unit: 'gram' as const, grams: l.quantity },
      unitPaise: l.unitPaise,
      linePaise: l.amountPaise,
      taxClass: l.taxClass,
      discountPaise: l.discountPaise,
      taxablePaise: l.taxablePaise,
      cgstPaise: l.cgstPaise,
      sgstPaise: l.sgstPaise,
      vatPaise: l.vatPaise,
    })),
    subtotalPaise: row.subtotalPaise,
    discount:
      row.discountKind === null
        ? null
        : {
            type: row.discountKind,
            value: row.discountValue ?? 0,
            reason: row.discountReason ?? '',
            amountPaise: row.discountPaise,
            approvedBy: row.discountApprovedBy,
          },
    serviceCharge: hasCharge
      ? {
          percent: serviceChargePercent,
          amountPaise: serviceChargePaise,
          taxClass: serviceChargeTaxClass,
          cgstPaise: row.serviceChargeCgstPaise ?? 0,
          sgstPaise: row.serviceChargeSgstPaise ?? 0,
          addedBy: row.serviceChargeBy,
          agreedAt: row.serviceChargeAgreedAt === null ? null : iso(row.serviceChargeAgreedAt),
          takenOff:
            chargeOff === null
              ? null
              : {
                  at: iso(chargeOff.removedAt),
                  staffId: chargeOff.staffId,
                  amountPaise: chargeOff.amountPaise,
                },
        }
      : null,
    taxablePaise: row.taxablePaise,
    cgstPaise: row.cgstPaise,
    sgstPaise: row.sgstPaise,
    vatPaise: row.vatPaise,
    taxes,
    vatTotals,
    roundToRupee: row.roundToRupee,
    roundOffPaise: row.roundOffPaise,
    totalPaise: row.totalPaise,
    /** The total without a service charge that was taken off, and nothing for a void bill. */
    payablePaise: payable,
    void:
      voided === null
        ? null
        : {
            kind: voided.kind,
            reason: voided.reason,
            at: iso(voided.voidedAt),
            staffId: voided.staffId,
            approvedBy: voided.approvedBy,
            otherBillId: voided.otherBillId,
          },
    correctsBillId: row.correctsBillId,
    refunds: bill.refunds.map((r) => ({
      id: r.id,
      amountPaise: r.amountPaise,
      reason: r.reason,
      at: iso(r.refundedAt),
      staffId: r.staffId,
      approvedBy: r.approvedBy,
    })),
    refundedPaise: refundedPaise(bill),
    people: bill.people,
    numbers: bill.numbers,
    // A split of what the bill was before is of no use to anybody.
    split:
      split === null || voided !== null || split.payablePaise !== payable
        ? null
        : { kind: split.kind, at: iso(split.splitAt), parts: split.parts },
  };
}
export type BillView = ReturnType<typeof toView>;
