import type { TenantSession, Tx } from '@flicker/db';
import { tellVisits } from '@flicker/station/live';
import { and, eq, isNull, lt, or } from 'drizzle-orm';
import * as t from '../db/schema';
import { ordersManifest } from '../manifest';

/** A visit lasts 12 hours at most, so an older mark is of nobody. */
export const WATCH_MS = 24 * 60 * 60 * 1000;

/** Remembers that this phone shows the order, or with `null` the pickup screen. */
export async function watch(
  tx: Tx,
  { tenantId }: TenantSession,
  visitId: string,
  orderId: string | null,
): Promise<void> {
  await tx.insert(t.watchers).values({ tenantId, visitId, orderId }).onConflictDoNothing();
}

/** Tells the phones that show this order, and the pickup screens. */
export async function tellDiners(tx: Tx, session: TenantSession, orderId: string): Promise<void> {
  const rows = await tx
    .select({ visitId: t.watchers.visitId })
    .from(t.watchers)
    .where(
      and(
        eq(t.watchers.tenantId, session.tenantId),
        or(eq(t.watchers.orderId, orderId), isNull(t.watchers.orderId)),
      ),
    );
  if (rows.length === 0) return;
  tellVisits(
    session,
    ordersManifest,
    orderId,
    rows.map((r) => r.visitId),
  );
}

export async function forgetOldWatchers(tx: Tx, { tenantId }: TenantSession, now: Date) {
  await tx
    .delete(t.watchers)
    .where(
      and(
        eq(t.watchers.tenantId, tenantId),
        lt(t.watchers.createdAt, new Date(now.getTime() - WATCH_MS)),
      ),
    );
}
