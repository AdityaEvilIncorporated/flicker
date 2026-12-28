import type { Database } from '@flicker/db';
import { sql } from 'drizzle-orm';
import type { SafeLogger } from './logger';

export interface DatabaseHealth {
  readonly ok: boolean;
  readonly checks: {
    readonly control: 'ok' | 'error';
    readonly data: 'ok' | 'error';
  };
}

const DEFAULT_HEALTH_TIMEOUT_MS = 2_000;

/** Runs SELECT 1 against a database pool within timeoutMs; never throws raw database errors. */
export async function pingDatabase(
  db: Database,
  timeoutMs: number = DEFAULT_HEALTH_TIMEOUT_MS,
): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const queryPromise = db.withoutTenant((tx) => tx.execute(sql`SELECT 1 AS ok`));
    // Prevent unhandled rejection if timeout settles first.
    queryPromise.catch(() => undefined);
    const timeoutPromise = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('timeout')), timeoutMs);
    });
    await Promise.race([queryPromise, timeoutPromise]);
    return true;
  } catch {
    return false;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/** Verifies both control and data databases answer without exposing connection details. */
export async function checkDatabases(
  databases: { readonly control: Database; readonly data: Database },
  logger: SafeLogger,
  timeoutMs: number = DEFAULT_HEALTH_TIMEOUT_MS,
): Promise<DatabaseHealth> {
  const [controlOk, dataOk] = await Promise.all([
    pingDatabase(databases.control, timeoutMs),
    pingDatabase(databases.data, timeoutMs),
  ]);
  if (!controlOk) logger.error('health.db_failed', { check: 'control' });
  if (!dataOk) logger.error('health.db_failed', { check: 'data' });
  return {
    ok: controlOk && dataOk,
    checks: {
      control: controlOk ? 'ok' : 'error',
      data: dataOk ? 'ok' : 'error',
    },
  };
}
