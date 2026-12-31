import { data, type TenantSession, type Tx } from '@flicker/db';
import { billTitle, readTaxClass, taxRows } from '@flicker/money';
import type { recordActivity } from '@flicker/station/activity';
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import * as t from '../db/schema';
import type { ServiceCode } from '../offline-bodies';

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
  /** When the server does it. Later than `at` for a record made without internet. */
  readonly now: Date;
  /** Null for an owner signed in by email. */
  readonly staffId: string | null;
  readonly deviceId: string | null;
  readonly offline: boolean;
  readonly log: (activity: Omit<Activity, 'approvedBy'>, approvedBy?: string) => Promise<void>;
}

/** Others who lock the same thing wait until this transaction ends. `bill:` is also used in SQL. */
export const lock = (
  { tx, session }: Pick<Act, 'tx' | 'session'>,
  what:
    | `bill:${string}`
    | `order:${string}`
    | `series:${string}`
    | `credit:${string}`
    | 'setup'
    | `device:${string}`,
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
  /** One for each refund of a tax invoice, and one for a service charge taken off. Oldest first. */
  readonly credits: readonly {
    readonly note: typeof t.creditNotes.$inferSelect;
    readonly lines: readonly (typeof t.creditLines.$inferSelect)[];
  }[];
  /** The newest, whether or not it still fits. */
  readonly split: typeof t.splits.$inferSelect | null;
  /** From the settings that it was made with. */
  readonly serviceCode: ServiceCode;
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
  const rulesIds = [...new Set(rows.map((r) => r.rulesId))];
  const rules = await tx
    .select({ id: t.taxRules.id, serviceCode: t.taxRules.serviceCode })
    .from(t.taxRules)
    .where(and(eq(t.taxRules.tenantId, tenantId), inArray(t.taxRules.id, rulesIds)));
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

  const notes = await tx
    .select()
    .from(t.creditNotes)
    .where(and(eq(t.creditNotes.tenantId, tenantId), inArray(t.creditNotes.billId, ids)))
    .orderBy(asc(t.creditNotes.createdAt), asc(t.creditNotes.id));
  const noteIds = notes.map((n) => n.id);
  const creditLines =
    noteIds.length === 0
      ? []
      : await tx
          .select()
          .from(t.creditLines)
          .where(and(eq(t.creditLines.tenantId, tenantId), inArray(t.creditLines.noteId, noteIds)))
          .orderBy(asc(t.creditLines.position));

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
  const creditLinesOf = Map.groupBy(creditLines, (l) => l.noteId);
  const refundsOf = Map.groupBy(refunds, (r) => r.billId);
  return rows.map((row) => {
    const business = businesses.find((b) => b.id === row.businessId);
    if (business === undefined) throw new Error('A bill without its business details');
    const madeWith = rules.find((r) => r.id === row.rulesId);
    if (madeWith === undefined) throw new Error('A bill without its tax settings');
    const voided = voids.find((v) => v.billId === row.id) ?? null;
    const refunds = refundsOf.get(row.id) ?? [];
    const chargeOff = removals.find((r) => r.billId === row.id) ?? null;
    return {
      row,
      business,
      serviceCode: madeWith.serviceCode,
      lines: linesOf.get(row.id) ?? [],
      voided,
      refunds,
      chargeOff,
      credits: notes
        .filter((n) => n.billId === row.id)
        .map((note) => ({ note, lines: creditLinesOf.get(note.id) ?? [] })),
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

/** Taxes by rate. The amounts are the saved ones. */
function taxesOf(
  parts: readonly {
    taxClass: string;
    taxable: number;
    cgst: number;
    sgst: number;
    vat: number;
  }[],
  regime: Row['regime'],
) {
  return taxRows(
    parts.map((part) => {
      const taxClass = readTaxClass(part.taxClass);
      if (taxClass === null) throw new Error('A saved bill has a tax that cannot be read');
      return { ...part, taxClass };
    }),
    regime,
  );
}

/** With what the law wants on it. The rest, such as both names, is on the bill. */
function toNoteView(
  { row, lines, refunds }: Bill,
  { note, lines: parts }: Bill['credits'][number],
) {
  const classOf = (position: number) =>
    (position === 0
      ? row.serviceChargeTaxClass
      : lines.find((l) => l.position === position)?.taxClass) ?? '';
  const { taxes, vatTotals } = taxesOf(
    parts.map((p) => ({
      taxClass: classOf(p.position),
      taxable: p.taxablePaise,
      cgst: p.cgstPaise,
      sgst: p.sgstPaise,
      vat: p.vatPaise,
    })),
    row.regime,
  );
  return {
    id: note.id,
    number: note.number,
    day: note.day,
    issuedAt: iso(note.issuedAt),
    /** Null: for the service charge that was taken off. */
    refundId: note.refundId,
    reason: refunds.find((r) => r.id === note.refundId)?.reason ?? 'Service charge taken off',
    /** Position 0 is the service charge. */
    lines: parts.map((p) => ({
      position: p.position,
      taxablePaise: p.taxablePaise,
      cgstPaise: p.cgstPaise,
      sgstPaise: p.sgstPaise,
      vatPaise: p.vatPaise,
    })),
    taxablePaise: note.taxablePaise,
    cgstPaise: note.cgstPaise,
    sgstPaise: note.sgstPaise,
    vatPaise: note.vatPaise,
    taxes,
    vatTotals,
    roundOffPaise: note.roundOffPaise,
    totalPaise: note.totalPaise,
  };
}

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
  const { taxes, vatTotals } = taxesOf(taxed, row.regime);
  const title = billTitle(row.regime, business.gstin);
  const payable = payablePaise(bill);
  return {
    billId: row.id,
    number: row.number,
    title,
    serviceCode: title === 'TAX INVOICE' ? bill.serviceCode : null,
    regime: row.regime,
    business: {
      name: business.name,
      legalName: business.legalName,
      address: business.address,
      gstin: business.gstin,
      fssai: business.fssai,
    },
    /** A guest who bills it to their business. */
    buyer:
      row.buyerName === null || row.buyerAddress === null || row.buyerGstin === null
        ? null
        : { name: row.buyerName, address: row.buyerAddress, gstin: row.buyerGstin },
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
    creditNotes: bill.credits.map((c) => toNoteView(bill, c)),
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
