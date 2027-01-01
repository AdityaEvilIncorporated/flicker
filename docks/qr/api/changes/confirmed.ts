import type { AnswerContext } from '@flicker/dock-sdk';
import type { CallAnswer, CallInput, ChangeEntry, qrCalls } from '@flicker/schemas';
import { sql } from 'drizzle-orm';

/** For Reports: what staff said the guests agreed to, without an answer on the guests' phones. */
export async function listConfirmedAtTable(
  { tx, session }: AnswerContext,
  { span, after, limit }: CallInput<typeof qrCalls.listConfirmedAtTable>,
): Promise<CallAnswer<typeof qrCalls.listConfirmedAtTable>> {
  const mine = sql`
    SELECT c.id, o.place_name AS title, c.decided_at AS at, c.total_paise AS paise, c.reason,
           c.decided_by_id AS staff_id,
           (SELECT left(string_agg(l ->> 'name', ', '), 200)
              FROM jsonb_array_elements(c.lines) l) AS about
      FROM dk_qr_order_changes c
      JOIN dk_qr_orders o ON o.tenant_id = c.tenant_id AND o.id = c.order_id
     WHERE c.tenant_id = ${session.tenantId} AND c.status = 'confirmed_at_table' AND NOT o.practice
       AND c.decided_at >= (${span.fromDay}::date)::timestamp AT TIME ZONE 'Asia/Kolkata'
       AND c.decided_at < (${span.toDay}::date + 1)::timestamp AT TIME ZONE 'Asia/Kolkata'`;
  const { rows } = await tx.execute<Record<string, unknown>>(sql`
    WITH mine AS (${mine})
    SELECT id, title, about, at, paise::float8 AS "amountPaise", reason, staff_id AS "staffId",
           NULL AS "approvedBy"
      FROM mine
     WHERE ${after}::uuid IS NULL
        OR (at, id) < (SELECT x.at, x.id FROM mine x WHERE x.id = ${after}::uuid)
     ORDER BY at DESC, id DESC LIMIT ${limit}`);
  const {
    rows: [all],
  } = await tx.execute<{ total: number; totalPaise: number }>(sql`
    SELECT count(*)::int AS total, coalesce(sum(paise), 0)::float8 AS "totalPaise"
      FROM (${mine}) m`);
  return {
    ok: true,
    value: {
      changes: rows.map((row) => ({
        ...(row as unknown as ChangeEntry),
        at: new Date(row['at'] as string | Date).toISOString(),
      })),
      total: all?.total ?? 0,
      totalPaise: all?.totalPaise ?? 0,
    },
  };
}
