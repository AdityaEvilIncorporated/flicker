import type { TenantSession, Tx } from '@flicker/db';
import type { Channel, ChangeList, HourCount, SoldItem } from '@flicker/schemas';
import { sql, type SQL } from 'drizzle-orm';

/** What Reports asks for. Practice orders never count, and neither does what was cancelled. */

interface Span {
  readonly fromDay: string;
  readonly toDay: string;
}

const within = (at: SQL, { fromDay, toDay }: Span) => sql`
  ${at} >= (${fromDay}::date)::timestamp AT TIME ZONE 'Asia/Kolkata'
  AND ${at} < (${toDay}::date + 1)::timestamp AT TIME ZONE 'Asia/Kolkata'`;
const inIndia = (at: SQL) => sql`(${at} AT TIME ZONE 'Asia/Kolkata')`;

/** Orders of these days that staff took. */
const counted = ({ tenantId }: TenantSession, span: Span) => sql`
  SELECT o.* FROM dk_orders_orders o
   WHERE o.tenant_id = ${tenantId} AND ${within(sql`o.placed_at`, span)}
     AND NOT o.practice AND o.stage NOT IN ('draft', 'waiting', 'cancelled')`;
const isNotCancelled = sql`NOT EXISTS (
  SELECT 1 FROM dk_orders_cancelled_lines x WHERE x.tenant_id = l.tenant_id AND x.line_id = l.id)`;

export async function sumOrderDays(tx: Tx, session: TenantSession, span: Span) {
  const { rows } = await tx.execute<{
    day: string;
    channel: Channel;
    orders: number;
    amountPaise: number;
  }>(sql`
    SELECT to_char(${inIndia(sql`o.placed_at`)}, 'YYYY-MM-DD') AS day, o.channel,
           count(DISTINCT o.id)::int AS orders,
           coalesce(sum(l.line_paise), 0)::float8 AS "amountPaise"
      FROM (${counted(session, span)}) o
      JOIN dk_orders_lines l ON l.tenant_id = o.tenant_id AND l.order_id = o.id AND ${isNotCancelled}
     GROUP BY 1, 2 ORDER BY 1, 2`);
  return rows;
}

export async function sumOrderItems(
  tx: Tx,
  session: TenantSession,
  span: Span,
): Promise<SoldItem[]> {
  const { rows } = await tx.execute<SoldItem & Record<string, unknown>>(sql`
    SELECT l.name, l.variant_name AS "variantName", l.unit, sum(l.quantity)::float8 AS quantity,
           sum(l.line_paise)::float8 AS "amountPaise"
      FROM (${counted(session, span)}) o
      JOIN dk_orders_lines l ON l.tenant_id = o.tenant_id AND l.order_id = o.id AND ${isNotCancelled}
     GROUP BY l.name, l.variant_name, l.unit
     ORDER BY "amountPaise" DESC, l.name, l.variant_name`);
  return rows;
}

export async function sumOrderHours(
  tx: Tx,
  session: TenantSession,
  span: Span,
): Promise<HourCount[]> {
  const { rows } = await tx.execute<HourCount & Record<string, unknown>>(sql`
    SELECT extract(isodow FROM ${inIndia(sql`o.placed_at`)})::int AS weekday,
           extract(hour FROM ${inIndia(sql`o.placed_at`)})::int AS hour, count(*)::int AS count
      FROM (${counted(session, span)}) o GROUP BY 1, 2 ORDER BY 1, 2`);
  return rows;
}

/** Cancelled once the order was accepted. What a guest or a cashier changed before that is no loss. */
export async function listCancelledItems(
  tx: Tx,
  session: TenantSession,
  wanted: { readonly span: Span; readonly after: string | null; readonly limit: number },
): Promise<ChangeList> {
  const mine = sql`
    SELECT c.id, l.name, l.line_paise, c.cancelled_at AS at, c.reason, c.staff_id, c.approved_by,
           coalesce(o.place_name, 'Order ' || o.number_letter || '-' || o.number, 'Order') AS title
      FROM dk_orders_cancelled_lines c
      JOIN dk_orders_lines l ON l.tenant_id = c.tenant_id AND l.id = c.line_id
      JOIN dk_orders_orders o ON o.tenant_id = c.tenant_id AND o.id = c.order_id
     WHERE c.tenant_id = ${session.tenantId} AND ${within(sql`c.cancelled_at`, wanted.span)}
       AND NOT o.practice
       AND EXISTS (SELECT 1 FROM dk_orders_stages s
                    WHERE s.tenant_id = c.tenant_id AND s.order_id = c.order_id
                      AND s.stage = 'accepted' AND s.reached_at <= c.cancelled_at)`;
  const { rows } = await tx.execute<Record<string, unknown>>(sql`
    WITH mine AS (${mine})
    SELECT id, title, name AS about, at, line_paise::float8 AS "amountPaise", reason,
           staff_id AS "staffId", approved_by AS "approvedBy"
      FROM mine
     WHERE ${wanted.after}::uuid IS NULL
        OR (at, id) < (SELECT x.at, x.id FROM mine x WHERE x.id = ${wanted.after}::uuid)
     ORDER BY at DESC, id DESC LIMIT ${wanted.limit}`);
  const {
    rows: [all],
  } = await tx.execute<{ total: number; totalPaise: number }>(sql`
    SELECT count(*)::int AS total, coalesce(sum(line_paise), 0)::float8 AS "totalPaise"
      FROM (${mine}) m`);
  return {
    changes: rows.map((row) => ({
      ...(row as unknown as ChangeList['changes'][number]),
      at: new Date(row['at'] as string | Date).toISOString(),
    })),
    total: all?.total ?? 0,
    totalPaise: all?.totalPaise ?? 0,
  };
}
