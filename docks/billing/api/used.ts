import { data, type TenantSession, type Tx } from '@flicker/db';
import { businessDate } from '@flicker/money';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { offlineBill, type BillNumber } from '../offline-bodies';
import { wasRestored } from './setup';

/** Which numbers were used in a month, as a tax return and an officer ask for them. */

/**
 * Why there is no bill with a number. `waiting`: made without internet, and a manager has to decide.
 * `dismissed`: a manager threw it out. `not_used`: a device took it and no bill ever arrived, such as
 * when the total changed or the connection broke before the bill was made.
 */
type Why = 'waiting' | 'dismissed' | 'not_used';
interface Missing {
  readonly from: number;
  readonly to: number;
  readonly reason: Why;
}
interface UsedSeries {
  readonly kind: 'bill' | 'credit_note';
  readonly series: string;
  readonly financialYear: string;
  readonly first: string;
  readonly last: string;
  readonly issued: number;
  readonly voided: number;
  readonly missing: readonly Missing[];
}

interface Row extends Record<string, unknown> {
  kind: 'bill' | 'credit_note';
  series: string;
  financial_year: string;
  first: string;
  last: string;
  issued: number;
  voided: number;
  /** Pairs of the first and last missing number. */
  gaps: [number, number][] | null;
}

/** Numbers that a bill has which was sent, but not saved. */
async function unsaved(tx: Tx, { tenantId }: TenantSession) {
  const r = data.syncRecords;
  const rows = await tx
    .select({ madeAt: r.madeAt, status: r.status, body: r.body })
    .from(r)
    .where(
      and(
        eq(r.tenantId, tenantId),
        eq(r.kind, 'billing.bill.issue'),
        inArray(r.status, ['held', 'dismissed']),
      ),
    );
  return rows.flatMap(({ madeAt, status, body }) => {
    let number: BillNumber;
    try {
      number = offlineBill.parse(JSON.parse(body ?? 'null')).number;
    } catch {
      return [];
    }
    const reason: Why = status === 'held' ? 'waiting' : 'dismissed';
    return [{ ...number, reason, month: businessDate(madeAt).slice(0, 7) }];
  });
}

/**
 * A gap belongs to the month of the bill after it. Numbers that a device took last, and of which the
 * server heard nothing, show once that device makes another bill.
 */
export async function usedNumbers(tx: Tx, session: TenantSession, month: string) {
  const { tenantId } = session;
  const from = `${month}-01`;
  const { rows } = await tx.execute<Row>(sql`
    WITH used AS (
      SELECT 'bill' AS kind, b.series, b.financial_year, b.sequence, b.number, b.day,
             EXISTS (SELECT 1 FROM dk_billing_voids v
                      WHERE v.tenant_id = b.tenant_id AND v.bill_id = b.id) AS is_void
        FROM dk_billing_bills b WHERE b.tenant_id = ${tenantId}
      UNION ALL
      SELECT 'credit_note', n.series, n.financial_year, n.sequence, n.number, n.day, false
        FROM dk_billing_credit_notes n WHERE n.tenant_id = ${tenantId}
    ), beside AS (
      SELECT *, coalesce(lag(sequence) OVER (PARTITION BY kind, series, financial_year
                                             ORDER BY sequence), 0) AS before
        FROM used
    )
    SELECT kind, series, financial_year,
           (array_agg(number ORDER BY sequence))[1] AS first,
           (array_agg(number ORDER BY sequence DESC))[1] AS last,
           count(*)::int AS issued,
           count(*) FILTER (WHERE is_void)::int AS voided,
           jsonb_agg(jsonb_build_array(before + 1, sequence - 1) ORDER BY sequence)
             FILTER (WHERE sequence > before + 1) AS gaps
      FROM beside
     WHERE day >= ${from}::date AND day < ${from}::date + interval '1 month'
     GROUP BY kind, series, financial_year
     ORDER BY kind, financial_year, series`);

  const known = await unsaved(tx, session);
  const isOf = (row: Pick<Row, 'series' | 'financial_year'>) => (n: BillNumber) =>
    n.series === row.series && n.financialYear === row.financial_year;
  const seen = new Set<(typeof known)[number]>();
  const series = rows.map((row): UsedSeries => {
    const mine =
      row.kind === 'bill' ? known.filter(isOf(row)).sort((a, b) => a.sequence - b.sequence) : [];
    const missing: Missing[] = [];
    for (const [first, last] of row.gaps ?? []) {
      let next = first;
      for (const n of mine) {
        if (n.sequence < next || n.sequence > last) continue;
        seen.add(n);
        if (n.sequence > next) {
          missing.push({ from: next, to: n.sequence - 1, reason: 'not_used' });
        }
        missing.push({ from: n.sequence, to: n.sequence, reason: n.reason });
        next = n.sequence + 1;
      }
      if (next <= last) missing.push({ from: next, to: last, reason: 'not_used' });
    }
    const { kind, first, last, issued, voided } = row;
    return {
      kind,
      series: row.series,
      financialYear: row.financial_year,
      first,
      last,
      issued,
      voided,
      missing,
    };
  });
  return {
    month,
    series,
    /** Bills made this month that wait or were thrown out, and are in none of the gaps above. */
    apart: known
      .filter((n) => n.month === month && !seen.has(n))
      .map(({ series, financialYear, sequence, reason }) => ({
        series,
        financialYear,
        sequence,
        reason,
      })),
    /** The database was put back from a backup once, so a missing bill may be on paper only. */
    wasRestored: await wasRestored({ tx }),
  };
}
