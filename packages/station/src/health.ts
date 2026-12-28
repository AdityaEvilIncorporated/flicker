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
const inFlightPings = new WeakMap<Database, Promise<boolean>>();

function validateTimeoutMs(timeoutMs: number): number {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new Error('health timeoutMs must be a positive finite number');
  }
  return Math.max(1, Math.min(30_000, Math.ceil(timeoutMs)));
}

/**
 * Runs SELECT 1 with a server-side statement_timeout so hung queries are cancelled in Postgres.
 * Concurrent pings against the same Database instance share one in-flight probe.
 */
export async function pingDatabase(
  db: Database,
  timeoutMs: number = DEFAULT_HEALTH_TIMEOUT_MS,
): Promise<boolean> {
  const safeTimeoutMs = validateTimeoutMs(timeoutMs);
  const existing = inFlightPings.get(db);
  if (existing !== undefined) return existing;

  const probe = (async () => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const queryPromise = db.withoutTenant(async (tx) => {
        await tx.execute(
          sql`SELECT set_config('statement_timeout', ${String(safeTimeoutMs)}, true)`,
        );
        await tx.execute(sql`SELECT 1 AS ok`);
      });
      // Prevent unhandled rejection if timeout settles first.
      queryPromise.catch(() => undefined);
      const timeoutPromise = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('timeout')), safeTimeoutMs);
      });
      await Promise.race([queryPromise, timeoutPromise]);
      return true;
    } catch {
      return false;
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  })();

  inFlightPings.set(db, probe);
  try {
    return await probe;
  } finally {
    if (inFlightPings.get(db) === probe) {
      inFlightPings.delete(db);
    }
  }
}

/** Verifies both control and data databases answer without exposing connection details. */
export async function checkDatabases(
  databases: { readonly control: Database; readonly data: Database },
  logger: SafeLogger,
  timeoutMs: number = DEFAULT_HEALTH_TIMEOUT_MS,
): Promise<DatabaseHealth> {
  const safeTimeoutMs = validateTimeoutMs(timeoutMs);
  const [controlOk, dataOk] = await Promise.all([
    pingDatabase(databases.control, safeTimeoutMs),
    pingDatabase(databases.data, safeTimeoutMs),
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
