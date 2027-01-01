import type { TenantSession, Tx } from '@flicker/db';
import type { BillChange, BillingCalls, ChangeList, HourCount, SoldItem } from '@flicker/schemas';
import { sql, type SQL } from 'drizzle-orm';

/**
 * What Reports asks for. Everything is added up from the amounts saved on the bills, and nothing is
 * worked out again. A void bill does not count on any day. What was given back counts on its own day.
 */

interface Span {
  readonly fromDay: string;
  readonly toDay: string;
}
type Answered<K extends keyof BillingCalls> = Extract<
  Awaited<ReturnType<BillingCalls[K]>>,
  { ok: true }
>['value'];
type BillDay = Answered<'sumBillDays'>['rows'][number];
type TaxRow = Answered<'sumTaxes'>['rows'][number];

/** Whether a time lies on one of these days in India. */
const within = (at: SQL, { fromDay, toDay }: Span) => sql`
  ${at} >= (${fromDay}::date)::timestamp AT TIME ZONE 'Asia/Kolkata'
  AND ${at} < (${toDay}::date + 1)::timestamp AT TIME ZONE 'Asia/Kolkata'`;
const dayOf = (at: SQL) => sql`to_char(${at} AT TIME ZONE 'Asia/Kolkata', 'YYYY-MM-DD')`;
/** Whole paise stay exact: a sum would have to pass 90 lakh crore rupees first. */
const sum = (amount: SQL) => sql`coalesce(sum(${amount}), 0)::float8`;

/** The bills of these days that count. */
const counted = ({ tenantId }: TenantSession, { fromDay, toDay }: Span) => sql`
  SELECT b.* FROM dk_billing_bills b
   WHERE b.tenant_id = ${tenantId} AND b.day BETWEEN ${fromDay}::date AND ${toDay}::date
     AND NOT EXISTS (SELECT 1 FROM dk_billing_voids v
                      WHERE v.tenant_id = b.tenant_id AND v.bill_id = b.id)`;

export async function sumBillDays(tx: Tx, session: TenantSession, span: Span): Promise<BillDay[]> {
  const { tenantId } = session;
  const { rows } = await tx.execute<Record<keyof BillDay, unknown>>(sql`
    WITH made AS (
      SELECT to_char(c.day, 'YYYY-MM-DD') AS day, count(*)::int AS bills,
             ${sum(sql`c.taxable_paise`)} AS taxable, ${sum(sql`c.cgst_paise`)} AS cgst,
             ${sum(sql`c.sgst_paise`)} AS sgst, ${sum(sql`c.vat_paise`)} AS vat,
             ${sum(sql`c.round_off_paise`)} AS round_off, ${sum(sql`c.total_paise`)} AS total,
             ${sum(sql`c.discount_paise`)} AS discount,
             ${sum(sql`c.service_charge_paise`)} AS service_charge
        FROM (${counted(session, span)}) c GROUP BY 1
    ), refunded AS (
      SELECT ${dayOf(sql`r.refunded_at`)} AS day, ${sum(sql`r.amount_paise`)} AS paise
        FROM dk_billing_refunds r
       WHERE r.tenant_id = ${tenantId} AND ${within(sql`r.refunded_at`, span)} GROUP BY 1
    ), taken_off AS (
      SELECT ${dayOf(sql`r.removed_at`)} AS day, ${sum(sql`r.amount_paise`)} AS paise
        FROM dk_billing_charge_removals r
       WHERE r.tenant_id = ${tenantId} AND ${within(sql`r.removed_at`, span)}
         AND NOT EXISTS (SELECT 1 FROM dk_billing_voids v
                          WHERE v.tenant_id = r.tenant_id AND v.bill_id = r.bill_id)
       GROUP BY 1
    )
    SELECT day, coalesce(bills, 0) AS bills,
           coalesce(taxable, 0) AS "taxablePaise", coalesce(cgst, 0) AS "cgstPaise",
           coalesce(sgst, 0) AS "sgstPaise", coalesce(vat, 0) AS "vatPaise",
           coalesce(round_off, 0) AS "roundOffPaise", coalesce(total, 0) AS "totalPaise",
           coalesce(discount, 0) AS "discountPaise",
           coalesce(service_charge, 0) AS "serviceChargePaise",
           coalesce(refunded.paise, 0) AS "refundedPaise",
           coalesce(taken_off.paise, 0) AS "chargeOffPaise"
      FROM made FULL JOIN refunded USING (day) FULL JOIN taken_off USING (day)
     ORDER BY day`);
  return rows as unknown as BillDay[];
}

/** A service charge has its own tax class, and stands at position 0 of a credit note. */
export async function sumTaxes(tx: Tx, session: TenantSession, span: Span): Promise<TaxRow[]> {
  const { tenantId } = session;
  const none = { taxablePaise: 0, cgstPaise: 0, sgstPaise: 0, vatPaise: 0 };
  type Amounts = typeof none;
  const { rows } = await tx.execute<
    Pick<TaxRow, 'regime' | 'taxClass'> & { what: 'billed' | 'credited' } & Amounts
  >(sql`
    WITH bills AS (${counted(session, span)}), parts AS (
      SELECT 'billed' AS what, c.regime, l.tax_class, l.taxable_paise, l.cgst_paise, l.sgst_paise,
             l.vat_paise
        FROM bills c JOIN dk_billing_lines l ON l.tenant_id = c.tenant_id AND l.bill_id = c.id
      UNION ALL
      SELECT 'billed', c.regime, c.service_charge_tax_class, c.service_charge_paise,
             c.service_charge_cgst_paise, c.service_charge_sgst_paise, 0
        FROM bills c WHERE c.service_charge_paise IS NOT NULL
      UNION ALL
      SELECT 'credited', b.regime, coalesce(l.tax_class, b.service_charge_tax_class),
             p.taxable_paise, p.cgst_paise, p.sgst_paise, p.vat_paise
        FROM dk_billing_credit_notes n
        JOIN dk_billing_credit_lines p ON p.tenant_id = n.tenant_id AND p.note_id = n.id
        JOIN dk_billing_bills b ON b.tenant_id = n.tenant_id AND b.id = n.bill_id
        LEFT JOIN dk_billing_lines l
               ON l.tenant_id = n.tenant_id AND l.bill_id = n.bill_id AND l.position = p.position
       WHERE n.tenant_id = ${tenantId}
         AND n.day BETWEEN ${span.fromDay}::date AND ${span.toDay}::date
         AND NOT EXISTS (SELECT 1 FROM dk_billing_voids v
                          WHERE v.tenant_id = n.tenant_id AND v.bill_id = n.bill_id)
    )
    SELECT what, regime, tax_class AS "taxClass",
           ${sum(sql`taxable_paise`)} AS "taxablePaise", ${sum(sql`cgst_paise`)} AS "cgstPaise",
           ${sum(sql`sgst_paise`)} AS "sgstPaise", ${sum(sql`vat_paise`)} AS "vatPaise"
      FROM parts GROUP BY what, regime, tax_class ORDER BY regime, tax_class, what`);
  const all = new Map<string, TaxRow>();
  for (const { what, regime, taxClass, ...amounts } of rows) {
    const key = `${regime} ${taxClass}`;
    const row = all.get(key) ?? { regime, taxClass, billed: none, credited: none };
    all.set(key, { ...row, [what]: amounts });
  }
  return [...all.values()];
}

export async function sumBillItems(
  tx: Tx,
  session: TenantSession,
  span: Span,
): Promise<SoldItem[]> {
  const { rows } = await tx.execute<SoldItem & Record<string, unknown>>(sql`
    SELECT l.name, l.variant_name AS "variantName", l.unit,
           ${sum(sql`l.quantity`)} AS quantity, ${sum(sql`l.taxable_paise`)} AS "amountPaise"
      FROM (${counted(session, span)}) c
      JOIN dk_billing_lines l ON l.tenant_id = c.tenant_id AND l.bill_id = c.id
     GROUP BY l.name, l.variant_name, l.unit
     ORDER BY "amountPaise" DESC, l.name, l.variant_name`);
  return rows;
}

export async function sumBillHours(
  tx: Tx,
  session: TenantSession,
  span: Span,
): Promise<HourCount[]> {
  const { rows } = await tx.execute<HourCount & Record<string, unknown>>(sql`
    SELECT extract(isodow FROM c.issued_at AT TIME ZONE 'Asia/Kolkata')::int AS weekday,
           extract(hour FROM c.issued_at AT TIME ZONE 'Asia/Kolkata')::int AS hour,
           count(*)::int AS count
      FROM (${counted(session, span)}) c GROUP BY 1, 2 ORDER BY 1, 2`);
  return rows;
}

/** Everything done to bills on these days, each with its kind. */
const changes = (session: TenantSession, span: Span) => sql`
  SELECT 'discount' AS kind, c.id, c.number AS title, c.label AS about, c.issued_at AS at,
         c.discount_paise AS paise, c.discount_reason AS reason, c.staff_id, c.discount_approved_by AS approved_by
    FROM (${counted(session, span)}) c WHERE c.discount_paise > 0
  UNION ALL
  SELECT 'service_charge', c.id, c.number, c.label, c.service_charge_agreed_at,
         c.service_charge_paise, NULL, c.service_charge_by, NULL
    FROM (${counted(session, span)}) c WHERE c.service_charge_paise > 0
  UNION ALL
  SELECT v.kind, v.id, b.number, coalesce('Now ' || o.number, b.label), v.voided_at,
         b.total_paise, v.reason, v.staff_id, v.approved_by
    FROM dk_billing_voids v
    JOIN dk_billing_bills b ON b.tenant_id = v.tenant_id AND b.id = v.bill_id
    LEFT JOIN dk_billing_bills o ON o.tenant_id = v.tenant_id AND o.id = v.other_bill_id
   WHERE v.tenant_id = ${session.tenantId} AND ${within(sql`v.voided_at`, span)}
  UNION ALL
  SELECT 'refund', r.id, b.number, b.label, r.refunded_at, r.amount_paise, r.reason, r.staff_id,
         r.approved_by
    FROM dk_billing_refunds r
    JOIN dk_billing_bills b ON b.tenant_id = r.tenant_id AND b.id = r.bill_id
   WHERE r.tenant_id = ${session.tenantId} AND ${within(sql`r.refunded_at`, span)}
  UNION ALL
  SELECT 'service_charge_off', r.id, b.number, b.label, r.removed_at, r.amount_paise, NULL,
         r.staff_id, NULL
    FROM dk_billing_charge_removals r
    JOIN dk_billing_bills b ON b.tenant_id = r.tenant_id AND b.id = r.bill_id
   WHERE r.tenant_id = ${session.tenantId} AND ${within(sql`r.removed_at`, span)}
     AND NOT EXISTS (SELECT 1 FROM dk_billing_voids v
                      WHERE v.tenant_id = r.tenant_id AND v.bill_id = r.bill_id)`;

export async function sumBillChanges(tx: Tx, session: TenantSession, span: Span) {
  const { rows } = await tx.execute<{ kind: BillChange; count: number; amountPaise: number }>(sql`
    SELECT kind, count(*)::int AS count, ${sum(sql`paise`)} AS "amountPaise"
      FROM (${changes(session, span)}) c GROUP BY kind ORDER BY kind`);
  return rows;
}

export async function listBillChanges(
  tx: Tx,
  session: TenantSession,
  wanted: {
    readonly span: Span;
    readonly kind: BillChange;
    readonly after: string | null;
    readonly limit: number;
  },
): Promise<ChangeList> {
  const { rows } = await tx.execute<Record<string, unknown>>(sql`
    WITH mine AS (SELECT * FROM (${changes(session, wanted.span)}) c WHERE kind = ${wanted.kind})
    SELECT id, title, about, at, paise::float8 AS "amountPaise", reason, staff_id AS "staffId",
           approved_by AS "approvedBy"
      FROM mine
     WHERE ${wanted.after}::uuid IS NULL
        OR (at, id) < (SELECT x.at, x.id FROM mine x WHERE x.id = ${wanted.after}::uuid)
     ORDER BY at DESC, id DESC LIMIT ${wanted.limit}`);
  const all = (await sumBillChanges(tx, session, wanted.span)).find((r) => r.kind === wanted.kind);
  return {
    changes: rows.map((row) => ({
      ...(row as unknown as ChangeList['changes'][number]),
      at: new Date(row['at'] as string | Date).toISOString(),
    })),
    total: all?.count ?? 0,
    totalPaise: all?.amountPaise ?? 0,
  };
}
