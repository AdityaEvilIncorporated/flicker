import type { TenantSession, Tx } from '@flicker/db';
import { and, count, desc, eq, sql } from 'drizzle-orm';
import * as t from '../db/schema';

interface CashRow extends Record<string, unknown> {
  move_id: string;
  kind: 'taken' | 'reversed' | 'returned';
  payment_id: string | null;
  staff_id: string | null;
  device_id: string | null;
  amount: string;
  at: Date | string;
  saved_at: string;
}

/** Cash that moved, in the order in which it was saved here. Each kind stops at the limit by itself. */
export async function listCash(
  tx: Tx,
  { tenantId }: TenantSession,
  {
    after,
    limit,
  }: {
    readonly after: { readonly savedAt: string; readonly moveId: string | null };
    readonly limit: number;
  },
) {
  const { payments: p, reversals: v, returns: r, otherCash: o } = t;
  // To the microsecond: a JavaScript date would skip rows.
  const from = sql`(${after.savedAt}::timestamptz, ${after.moveId ?? '00000000-0000-0000-0000-000000000000'}::uuid)`;
  const { rows } = await tx.execute<CashRow>(sql`
    SELECT move_id, kind, payment_id, staff_id, device_id, amount::text AS amount, at,
           to_char(saved_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS saved_at
      FROM (
        (SELECT ${p.id} AS move_id, 'taken' AS kind, NULL::uuid AS payment_id, ${p.staffId} AS staff_id,
                ${p.deviceId} AS device_id, ${p.amountPaise} AS amount, ${p.takenAt} AS at,
                ${p.createdAt} AS saved_at
           FROM ${p}
          WHERE ${p.tenantId} = ${tenantId} AND ${p.method} = 'cash' AND (${p.createdAt}, ${p.id}) > ${from}
          ORDER BY ${p.createdAt}, ${p.id} LIMIT ${limit})
        UNION ALL
        (SELECT ${v.id}, 'reversed', ${v.paymentId}, ${v.staffId}, ${v.deviceId}, ${p.amountPaise},
                ${v.reversedAt}, ${v.createdAt}
           FROM ${v} JOIN ${p} ON ${p.tenantId} = ${v.tenantId} AND ${p.id} = ${v.paymentId}
          WHERE ${v.tenantId} = ${tenantId} AND ${p.method} = 'cash' AND (${v.createdAt}, ${v.id}) > ${from}
          ORDER BY ${v.createdAt}, ${v.id} LIMIT ${limit})
        UNION ALL
        (SELECT ${r.id}, 'returned', NULL, ${r.staffId}, ${r.deviceId}, ${r.amountPaise},
                ${r.returnedAt}, ${r.createdAt}
           FROM ${r}
          WHERE ${r.tenantId} = ${tenantId} AND ${r.method} = 'cash' AND (${r.createdAt}, ${r.id}) > ${from}
          ORDER BY ${r.createdAt}, ${r.id} LIMIT ${limit})
        UNION ALL
        (SELECT ${o.id}, CASE WHEN ${o.undoesId} IS NOT NULL THEN 'reversed'
                              WHEN ${o.amountPaise} > 0 THEN 'taken' ELSE 'returned' END, ${o.undoesId},
                ${o.staffId}, ${o.deviceId}, abs(${o.amountPaise}), ${o.at}, ${o.createdAt}
           FROM ${o}
          WHERE ${o.tenantId} = ${tenantId} AND (${o.createdAt}, ${o.id}) > ${from}
          ORDER BY ${o.createdAt}, ${o.id} LIMIT ${limit})
      ) AS moves
     ORDER BY moves.saved_at, move_id
     LIMIT ${limit}`);
  return rows.map((row) => ({
    moveId: row.move_id,
    kind: row.kind,
    paymentId: row.payment_id,
    staffId: row.staff_id,
    deviceId: row.device_id,
    amountPaise: Number(row.amount),
    at: new Date(row.at).toISOString(),
    savedAt: row.saved_at,
  }));
}

export async function hasOtherCash(
  tx: Tx,
  { tenantId }: TenantSession,
  id: string,
): Promise<boolean> {
  const o = t.otherCash;
  return (await tx.$count(o, and(eq(o.tenantId, tenantId), eq(o.id, id)))) > 0;
}

/** Something is still to pay. */
export const isOpen = sql`NOT ${t.bills.isVoid} AND ${t.bills.paidPaise} < ${t.bills.owedPaise}`;

export async function listUnpaid(tx: Tx, { tenantId }: TenantSession, limit: number) {
  const b = t.bills;
  const mine = and(eq(b.tenantId, tenantId), isOpen);
  const rows = await tx
    .select()
    .from(b)
    .where(mine)
    .orderBy(desc(b.issuedAt), desc(b.id))
    .limit(limit);
  const [all] = await tx
    .select({
      total: count(),
      paise: sql<number>`coalesce(sum(${b.owedPaise} - ${b.paidPaise}), 0)::float8`.mapWith(Number),
    })
    .from(b)
    .where(mine);
  return {
    bills: rows.map((row) => ({
      billId: row.billId,
      number: row.number,
      label: row.label,
      issuedAt: row.issuedAt.toISOString(),
      duePaise: row.owedPaise - row.paidPaise,
    })),
    total: all?.total ?? 0,
    totalPaise: all?.paise ?? 0,
  };
}
