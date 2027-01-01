import { data, type TenantSession, type Tx } from '@flicker/db';
import type { BillingCalls, OrdersCalls, PaymentsCalls, TablesCalls } from '@flicker/schemas';
import { and, eq, gte, isNull, lt, max, ne } from 'drizzle-orm';
import type { Shift } from './store';

/** A device that was used in this shift and has been silent for so long may hold something unsent. */
const QUIET_MS = 15 * 60_000;
const LISTED = 50;

export interface Unpaid {
  readonly kind: 'bill' | 'table';
  /** Of the bill, or of the table. */
  readonly id: string;
  readonly name: string;
  readonly duePaise: number;
}

/**
 * Bills with something to pay, and tables whose orders are on no bill yet. Each of the other docks may
 * be off or not there, and then its part is missing.
 */
export async function findUnpaid(docks: {
  readonly payments: PaymentsCalls;
  readonly billing: BillingCalls;
  readonly tables: TablesCalls;
  readonly orders: OrdersCalls;
}): Promise<{ readonly unpaid: Unpaid[]; readonly total: number }> {
  const unpaid: Unpaid[] = [];
  const onBills = new Set<string>();
  const open = await docks.payments.listUnpaid({ limit: LISTED });
  const openBills = open.ok ? open.value.bills : [];
  for (const { billId, number, label, duePaise } of openBills) {
    unpaid.push({ kind: 'bill', id: billId, name: label ?? number, duePaise });
  }
  if (openBills.length > 0) {
    const read = await docks.billing.readBills({ billIds: openBills.map((b) => b.billId) });
    for (const bill of read.ok ? read.value.bills : [])
      bill.orderIds.forEach((o) => onBills.add(o));
  }
  const floor = await docks.tables.listTables({});
  const seated = floor.ok
    ? floor.value.tables.filter((one) => one.sittingId !== null && one.practice !== true)
    : [];
  const sittingIds = [...new Set(seated.flatMap((one) => one.sittingId ?? []))];
  if (sittingIds.length > 0) {
    const orders = await docks.orders.listOpenOrders({ sittingIds });
    const byTable = Map.groupBy(
      (orders.ok ? orders.value.orders : []).filter(
        (o) => !o.markedPaid && o.practice !== true && o.totalPaise > 0 && !onBills.has(o.orderId),
      ),
      (o) => o.place?.placeId,
    );
    for (const [tableId, all] of byTable) {
      const name = all[0]?.place?.name;
      if (tableId === undefined || name === undefined) continue;
      const duePaise = all.reduce((sum, o) => sum + o.totalPaise, 0);
      unpaid.push({ kind: 'table', id: tableId, name, duePaise });
    }
  }
  const more = open.ok ? open.value.total - openBills.length : 0;
  return { unpaid, total: unpaid.length + more };
}

/** Other devices that staff used since the shift was opened, and that have not been heard from since. */
export async function findQuiet(
  tx: Tx,
  { tenantId }: TenantSession,
  shift: Pick<Shift, 'deviceId' | 'openedAt'>,
  now: Date,
) {
  const { devices: d, staffSessions: s } = data;
  const rows = await tx
    .select({ id: d.id, name: d.name, lastSeenAt: max(s.lastSeenAt) })
    .from(d)
    .innerJoin(s, and(eq(s.tenantId, d.tenantId), eq(s.deviceId, d.id)))
    .where(and(eq(d.tenantId, tenantId), isNull(d.revokedAt), ne(d.id, shift.deviceId)))
    .groupBy(d.id, d.name)
    .having(
      and(
        gte(max(s.lastSeenAt), shift.openedAt),
        lt(max(s.lastSeenAt), new Date(now.getTime() - QUIET_MS)),
      ),
    );
  return rows.flatMap(({ id, name, lastSeenAt }) =>
    lastSeenAt === null ? [] : [{ id, name, lastSeenAt: lastSeenAt.toISOString() }],
  );
}
