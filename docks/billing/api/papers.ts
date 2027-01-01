import type { TenantSession, Tx } from '@flicker/db';
import type { BillingCalls } from '@flicker/schemas';
import { sql, type SQL } from 'drizzle-orm';
import { usedNumbers } from './used';

/**
 * What the files for an accountant are made from: bills for somebody with a GSTIN one by one, and
 * everybody else's by day. All amounts are those saved on the bills and credit notes.
 */
export type TaxPapers = Extract<
  Awaited<ReturnType<BillingCalls['readTaxPapers']>>,
  { ok: true }
>['value'];
type Paper = TaxPapers['bills'][number];
type DayRow = TaxPapers['rows'][number];

const NONE = { taxablePaise: 0, cgstPaise: 0, sgstPaise: 0, vatPaise: 0 };
type Amounts = typeof NONE;
/** The count at the end of a number. */
const countOf = (number: string) => Number(number.split('/').at(-1));
const sum = (amount: SQL) => sql`coalesce(sum(${amount}), 0)::float8`;
const AMOUNTS = sql`
  ${sum(sql`taxable_paise`)} AS "taxablePaise", ${sum(sql`cgst_paise`)} AS "cgstPaise",
  ${sum(sql`sgst_paise`)} AS "sgstPaise", ${sum(sql`vat_paise`)} AS "vatPaise"`;

export async function readTaxPapers(
  tx: Tx,
  session: TenantSession,
  month: string,
): Promise<TaxPapers> {
  const { tenantId } = session;
  const from = sql`${`${month}-01`}::date`;
  const inMonth = (day: SQL) => sql`${day} >= ${from} AND ${day} < ${from} + interval '1 month'`;
  const isVoid = (bill: SQL) => sql`EXISTS (
    SELECT 1 FROM dk_billing_voids v WHERE v.tenant_id = ${tenantId} AND v.bill_id = ${bill})`;
  const bills = sql`
    SELECT b.*, r.service_code FROM dk_billing_bills b
      JOIN dk_billing_tax_rules r ON r.tenant_id = b.tenant_id AND r.id = b.rules_id
     WHERE b.tenant_id = ${tenantId} AND ${inMonth(sql`b.day`)} AND NOT ${isVoid(sql`b.id`)}`;
  // A note can be for a bill of an earlier month.
  const notes = sql`
    SELECT n.*, b.number AS bill_number, b.regime, b.buyer_name, b.buyer_gstin, r.service_code,
           b.service_charge_tax_class
      FROM dk_billing_credit_notes n
      JOIN dk_billing_bills b ON b.tenant_id = n.tenant_id AND b.id = n.bill_id
      JOIN dk_billing_tax_rules r ON r.tenant_id = b.tenant_id AND r.id = b.rules_id
     WHERE n.tenant_id = ${tenantId} AND ${inMonth(sql`n.day`)} AND NOT ${isVoid(sql`b.id`)}`;
  // The service charge has its own tax class, and stands at position 0 of a credit note.
  const parts = sql`
    SELECT 'billed' AS what, c.id, c.day, c.regime, c.service_code, c.buyer_gstin, l.tax_class,
           l.taxable_paise, l.cgst_paise, l.sgst_paise, l.vat_paise
      FROM (${bills}) c JOIN dk_billing_lines l ON l.tenant_id = c.tenant_id AND l.bill_id = c.id
    UNION ALL
    SELECT 'billed', c.id, c.day, c.regime, c.service_code, c.buyer_gstin,
           c.service_charge_tax_class, c.service_charge_paise, c.service_charge_cgst_paise,
           c.service_charge_sgst_paise, 0
      FROM (${bills}) c WHERE c.service_charge_paise IS NOT NULL
    UNION ALL
    SELECT 'credited', n.id, n.day, n.regime, n.service_code, n.buyer_gstin,
           coalesce(l.tax_class, n.service_charge_tax_class),
           p.taxable_paise, p.cgst_paise, p.sgst_paise, p.vat_paise
      FROM (${notes}) n
      JOIN dk_billing_credit_lines p ON p.tenant_id = n.tenant_id AND p.note_id = n.id
      LEFT JOIN dk_billing_lines l
             ON l.tenant_id = n.tenant_id AND l.bill_id = n.bill_id AND l.position = p.position`;

  const { rows: ofPapers } = await tx.execute<{ id: string; taxClass: string } & Amounts>(sql`
    SELECT id, tax_class AS "taxClass", ${AMOUNTS} FROM (${parts}) p
     WHERE buyer_gstin IS NOT NULL GROUP BY id, tax_class ORDER BY id, tax_class`);
  const rowsOf = Map.groupBy(ofPapers, (row) => row.id);
  const PAPER = sql`
    id, regime, number, to_char(day, 'YYYY-MM-DD') AS day, buyer_name AS "buyerName",
    buyer_gstin AS gstin, service_code AS "serviceCode", total_paise::float8 AS "totalPaise",
    round_off_paise AS "roundOffPaise"`;
  interface Found extends Omit<Paper, 'billId' | 'rows'>, Record<string, unknown> {
    readonly id: string;
  }
  const withRows = (found: Found) => ({
    ...{ regime: found.regime, number: found.number, day: found.day },
    ...{ buyerName: found.buyerName, gstin: found.gstin },
    ...{ serviceCode: found.serviceCode, totalPaise: found.totalPaise },
    roundOffPaise: found.roundOffPaise,
    rows: (rowsOf.get(found.id) ?? []).map((row) => ({
      ...{ taxClass: row.taxClass, taxablePaise: row.taxablePaise },
      ...{ cgstPaise: row.cgstPaise, sgstPaise: row.sgstPaise, vatPaise: row.vatPaise },
    })),
  });
  const made = await tx.execute<Found>(sql`
    SELECT ${PAPER} FROM (${bills}) c WHERE buyer_gstin IS NOT NULL ORDER BY c.day, c.number`);
  const credited = await tx.execute<Found & { billNumber: string }>(sql`
    SELECT ${PAPER}, bill_number AS "billNumber"
      FROM (${notes}) c WHERE buyer_gstin IS NOT NULL ORDER BY c.day, c.number`);

  const { rows: byDay } = await tx.execute<TaxPapers['days'][number] & Record<string, unknown>>(sql`
    WITH every AS (
      SELECT day, regime, 1 AS bills, total_paise AS total, round_off_paise AS off,
             0 AS notes, 0 AS credited, 0 AS credited_off
        FROM (${bills}) b WHERE buyer_gstin IS NULL
      UNION ALL
      SELECT day, regime, 0, 0, 0, 1, total_paise, round_off_paise
        FROM (${notes}) n WHERE buyer_gstin IS NULL
    )
    SELECT to_char(day, 'YYYY-MM-DD') AS day, sum(bills)::int AS bills,
           ${sum(sql`total`)} AS "totalPaise", ${sum(sql`off`)} AS "roundOffPaise",
           sum(notes)::int AS notes, ${sum(sql`credited`)} AS "creditedPaise",
           ${sum(sql`credited_off`)} AS "creditedRoundOffPaise",
           coalesce(sum(bills) FILTER (WHERE regime = 'regular'), 0)::int AS "regularBills",
           coalesce(sum(notes) FILTER (WHERE regime = 'regular'), 0)::int AS "regularNotes"
      FROM every GROUP BY day ORDER BY day`);

  const { rows: sums } = await tx.execute<
    Omit<DayRow, 'billed' | 'credited'> & { what: 'billed' | 'credited' } & Amounts
  >(sql`
    SELECT what, to_char(day, 'YYYY-MM-DD') AS day, regime, service_code AS "serviceCode",
           tax_class AS "taxClass", ${AMOUNTS}
      FROM (${parts}) p WHERE buyer_gstin IS NULL
     GROUP BY what, day, regime, service_code, tax_class
     ORDER BY day, regime, service_code, tax_class, what`);
  const rows = new Map<string, DayRow>();
  for (const { what, day, regime, serviceCode, taxClass, ...amounts } of sums) {
    const key = [day, regime, serviceCode, taxClass].join(' ');
    const row = rows.get(key) ?? {
      ...{ day, regime, serviceCode, taxClass, billed: NONE, credited: NONE },
    };
    rows.set(key, { ...row, [what]: amounts });
  }

  // Without a GSTIN there is no credit note, only what was given back.
  const dayOf = (at: SQL) => sql`(${at} AT TIME ZONE 'Asia/Kolkata')::date`;
  const { rows: refunds } = await tx.execute<
    TaxPapers['refunds'][number] & Record<string, unknown>
  >(
    sql`
    WITH back AS (
      SELECT ${dayOf(sql`r.refunded_at`)} AS day, r.amount_paise, r.bill_id
        FROM dk_billing_refunds r
       WHERE r.tenant_id = ${tenantId} AND NOT EXISTS (
         SELECT 1 FROM dk_billing_credit_notes n WHERE n.tenant_id = r.tenant_id AND n.refund_id = r.id)
      UNION ALL
      SELECT ${dayOf(sql`r.removed_at`)}, r.amount_paise, r.bill_id
        FROM dk_billing_charge_removals r
       WHERE r.tenant_id = ${tenantId} AND NOT EXISTS (
         SELECT 1 FROM dk_billing_credit_notes n WHERE n.tenant_id = r.tenant_id AND n.removal_id = r.id)
    )
    SELECT to_char(day, 'YYYY-MM-DD') AS day, ${sum(sql`amount_paise`)} AS "amountPaise"
      FROM back WHERE ${inMonth(sql`day`)} AND NOT ${isVoid(sql`back.bill_id`)}
     GROUP BY 1 ORDER BY 1`,
  );

  const { series } = await usedNumbers(tx, session, month);
  return {
    bills: made.rows.map((row) => ({ billId: row.id, ...withRows(row) })),
    notes: credited.rows.map((row) => ({
      ...{ noteId: row.id, billNumber: row.billNumber },
      ...withRows(row),
    })),
    days: byDay,
    rows: [...rows.values()],
    refunds,
    numbers: series.map(({ kind, first, last, issued, voided }) => ({
      ...{ kind, first, last, issued, voided },
      missing: countOf(last) - countOf(first) + 1 - issued,
    })),
  };
}
