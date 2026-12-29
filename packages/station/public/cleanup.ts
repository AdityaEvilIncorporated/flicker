import { data, type Database, type TenantSession } from '@flicker/db';
import { and, eq, inArray, isNotNull, isNull, lt, or } from 'drizzle-orm';
import { extractPgCode } from '../src/errors';
import type { SafeLogger } from '../src/logger';

const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;

/**
 * Ended and expired visits are removed after 7 days.
 * Docks must never add a foreign key to `diner_visits`; orders keep what they need (e.g. place_id).
 */
export const VISIT_RETENTION_DAYS = 7;

const DEFAULT_INTERVAL_MS = HOUR_MS;
const DEFAULT_INITIAL_DELAY_MS = 30_000;
const DEFAULT_BATCH_SIZE = 1_000;
const DEFAULT_MAX_BATCHES_PER_TENANT = 10;

export interface CleanupTenantOptions {
  readonly cutoff: Date;
  readonly batchSize?: number;
  readonly maxBatches?: number;
}

export interface VisitCleanupOptions {
  /** The data database opened as `flicker_jobs` (the only role allowed to delete visits). */
  readonly dataDb: Database;
  /** Lists all restaurant ids (including closed ones) so old ended visits are always removed. */
  readonly listTenants: () => Promise<readonly string[]>;
  readonly logger: SafeLogger;
  readonly retentionDays?: number;
  readonly intervalMs?: number;
  readonly initialDelayMs?: number;
  readonly batchSize?: number;
  readonly maxBatchesPerTenant?: number;
  readonly now?: () => number;
}

export interface VisitCleanup {
  start(): void;
  /** Runs one clean-up pass across all restaurants and returns how many rows were removed. */
  runOnce(): Promise<number>;
  /** Stops scheduling and waits for any clean-up pass currently running. */
  stop(): Promise<void>;
}

const v = data.dinerVisits;

function assertPositiveInt(value: number, name: string): void {
  if (!Number.isInteger(value) || value < 1) {
    throw new Error(`${name} must be a positive integer`);
  }
}

/**
 * Removes ended and expired visits older than `cutoff` for one restaurant, in bounded batches so
 * cleaning up after a flood never holds a long lock. Requires `flicker_jobs` on `flicker_data`.
 */
export async function cleanupTenantVisits(
  dataDb: Database,
  session: TenantSession,
  options: CleanupTenantOptions,
): Promise<number> {
  const batchSize = options.batchSize ?? DEFAULT_BATCH_SIZE;
  const maxBatches = options.maxBatches ?? DEFAULT_MAX_BATCHES_PER_TENANT;
  assertPositiveInt(batchSize, 'batchSize');
  assertPositiveInt(maxBatches, 'maxBatches');

  let removed = 0;
  for (let batch = 0; batch < maxBatches; batch++) {
    const deletedInBatch = await dataDb.withTenant(session, async (tx) => {
      const old = await tx
        .select({ id: v.id })
        .from(v)
        .where(
          and(
            eq(v.tenantId, session.tenantId),
            or(
              and(isNotNull(v.endedAt), lt(v.endedAt, options.cutoff)),
              and(isNull(v.endedAt), lt(v.expiresAt, options.cutoff)),
            ),
          ),
        )
        .limit(batchSize);
      if (old.length === 0) return 0;
      const deleted = await tx
        .delete(v)
        .where(
          and(
            eq(v.tenantId, session.tenantId),
            inArray(
              v.id,
              old.map((row) => row.id),
            ),
          ),
        )
        .returning({ id: v.id });
      return deleted.length;
    });
    removed += deletedInBatch;
    if (deletedInBatch < batchSize) break;
  }
  return removed;
}

/** Periodically removes ended and expired diner visits, one restaurant at a time. */
export function createVisitCleanup(options: VisitCleanupOptions): VisitCleanup {
  const { dataDb, listTenants, logger } = options;
  const retentionDays = options.retentionDays ?? VISIT_RETENTION_DAYS;
  const intervalMs = options.intervalMs ?? DEFAULT_INTERVAL_MS;
  const initialDelayMs = options.initialDelayMs ?? DEFAULT_INITIAL_DELAY_MS;
  const batchSize = options.batchSize ?? DEFAULT_BATCH_SIZE;
  const maxBatchesPerTenant = options.maxBatchesPerTenant ?? DEFAULT_MAX_BATCHES_PER_TENANT;
  const now = options.now ?? Date.now;

  assertPositiveInt(retentionDays, 'retentionDays');
  assertPositiveInt(intervalMs, 'intervalMs');
  if (!Number.isInteger(initialDelayMs) || initialDelayMs < 0) {
    throw new Error('initialDelayMs must be a non-negative integer');
  }
  assertPositiveInt(batchSize, 'batchSize');
  assertPositiveInt(maxBatchesPerTenant, 'maxBatchesPerTenant');

  let started = false;
  let stopping = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let current: Promise<number> | undefined;

  const logError = (err: unknown) => {
    const pgCode = extractPgCode(err);
    logger.error('visits.cleanup_failed', pgCode !== undefined ? { pgCode } : {});
  };

  async function sweep(): Promise<number> {
    let totalDeleted = 0;
    const cutoff = new Date(now() - retentionDays * DAY_MS);
    let tenantIds: readonly string[];
    try {
      tenantIds = await listTenants();
    } catch (err) {
      logError(err);
      return 0;
    }
    for (const tenantId of tenantIds) {
      if (stopping) break;
      try {
        totalDeleted += await cleanupTenantVisits(
          dataDb,
          { tenantId },
          {
            cutoff,
            batchSize,
            maxBatches: maxBatchesPerTenant,
          },
        );
      } catch (err) {
        logError(err);
      }
    }
    if (totalDeleted > 0) {
      logger.info('visits.cleanup_done', { deleted: totalDeleted });
    }
    return totalDeleted;
  }

  function runOnce(): Promise<number> {
    if (current !== undefined) return current;
    current = sweep().finally(() => {
      current = undefined;
    });
    return current;
  }

  function schedule(delayMs: number): void {
    if (stopping) return;
    timer = setTimeout(() => {
      timer = undefined;
      void runOnce().finally(() => schedule(intervalMs));
    }, delayMs);
    timer.unref();
  }

  return {
    start() {
      if (started) return;
      started = true;
      schedule(initialDelayMs);
    },
    runOnce,
    async stop() {
      stopping = true;
      clearTimeout(timer);
      timer = undefined;
      if (current !== undefined) await current;
    },
  };
}
