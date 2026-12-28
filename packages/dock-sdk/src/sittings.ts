import type { TenantSession, Tx } from '@flicker/db';
import { recordId } from '@flicker/schemas';
import { sql } from 'drizzle-orm';

/**
 * Makes everyone else who locks one of these sittings wait until this transaction ends. Take it
 * before you change a sitting, or save an order or a request on it, and before you lock any row,
 * `confirmVisit` included. Then
 * read the sitting, because it may have ended while you waited (D-019).
 *
 * Name all the sittings you know in one call: they are locked in a fixed order. A later call for one
 * more is allowed. If two requests then wait for each other, Postgres stops one, and it can be sent
 * again. The lock also works inside a lookup, and lasts until the asking dock has saved.
 */
export async function lockSittings(
  tx: Tx,
  session: TenantSession,
  sittingIds: readonly string[],
): Promise<void> {
  const ids = [...new Set(sittingIds.map((id) => recordId.parse(id).toLowerCase()))].sort();
  for (const id of ids) {
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtextextended(${`sitting:${session.tenantId}:${id}`}, 0))`,
    );
  }
}
