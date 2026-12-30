import type { Database } from '@flicker/db';
import type { DockDefinition } from '@flicker/dock-sdk';
import { AppError } from '@flicker/station';
import type { StaffServiceOptions } from '@flicker/station/staff';
import { sql } from 'drizzle-orm';

/**
 * How many rows a restaurant may have in each log before it is approved. Far more than setting up
 * takes, also with every dish typed by hand and corrected a few times.
 */
export const MOST_LOGGED = {
  /** Each dock's own log of changes: one row for each save. */
  changes: 5000,
  /** One save can add many of these: an upload adds one for each dish. */
  activity_log: 20_000,
  events: 50_000,
} as const;

/**
 * Refuses to save anything more for a restaurant that waits once one of its logs is full. Everything
 * else an owner can add has a limit of its own, but the logs grow with every change, and nobody has
 * looked at the request yet. Approval lifts it.
 */
export function createSetupRoom(
  dataDb: Database,
  docks: readonly DockDefinition[],
): NonNullable<StaffServiceOptions['beforePreparing']> {
  const { changes, ...base } = MOST_LOGGED;
  const logs = [
    ...Object.entries(base),
    ...docks.flatMap(({ setup }) =>
      setup?.changeLog === undefined ? [] : [[setup.changeLog, changes] as const],
    ),
  ];
  return async (tenantId) => {
    const full = logs.map(
      ([table, most]) => sql`(SELECT count(*) FROM (
        SELECT 1 FROM ${sql.identifier(table)} WHERE tenant_id = ${tenantId} LIMIT ${most}
      ) x) >= ${most}`,
    );
    const { rows } = await dataDb.withTenant({ tenantId }, (tx) =>
      tx.execute<{ full: boolean }>(sql`SELECT ${sql.join(full, sql` OR `)} AS full`),
    );
    if (rows[0]?.full !== false) throw new AppError('SETUP_FULL');
  };
}
