import type { Database } from '@flicker/db';
import type { DockDefinition } from '@flicker/dock-sdk';
import type { SafeLogger } from '@flicker/station';
import { withNotices, type LiveHub } from '@flicker/station/live';

const EVERY_MS = 5_000;

export interface DockTickerOptions {
  /** The API's own role, so a dock has the same rights as in its routes. */
  readonly dataDb: Database;
  readonly docks: readonly DockDefinition[];
  /** Every restaurant that may have something due. */
  readonly listTenants: () => Promise<readonly string[]>;
  readonly live: Pick<LiveHub, 'publish' | 'publishVisit' | 'publishPublic'>;
  readonly logger: SafeLogger;
  readonly everyMs?: number;
  readonly now?: () => Date;
}

export interface DockTicker {
  start(): void;
  /** One look at every restaurant. */
  runOnce(): Promise<void>;
  /** Stops scheduling and waits for the look in hand. */
  stop(): Promise<void>;
}

/**
 * Runs what docks do by the clock. Nothing is kept in memory: a restart only makes the next look
 * find more.
 */
export function createDockTicker(options: DockTickerOptions): DockTicker {
  const { dataDb, live, logger } = options;
  const everyMs = options.everyMs ?? EVERY_MS;
  const now = options.now ?? (() => new Date());
  const ticking = options.docks.flatMap((d) =>
    d.onTick === undefined ? [] : [{ dockId: d.manifest.id, onTick: d.onTick }],
  );
  let started = false;
  let stopping = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let current: Promise<void> | undefined;

  async function look(): Promise<void> {
    let tenantIds: readonly string[];
    try {
      tenantIds = await options.listTenants();
    } catch {
      logger.error('docks.tick_failed', {});
      return;
    }
    for (const tenantId of tenantIds) {
      for (const { dockId, onTick } of ticking) {
        if (stopping) return;
        const session = { tenantId };
        try {
          await withNotices(
            () => dataDb.withTenant(session, (tx) => onTick({ tx, session, now: now() })),
            (notices) => {
              for (const n of notices) live.publish(n.tenantId, n.notice);
            },
            {
              publishVisit: (notices) => {
                for (const n of notices) live.publishVisit(n.tenantId, n.visitId, n.notice);
              },
              publishPublic: (notices) => {
                for (const n of notices) live.publishPublic(n.tenantId, n.notice);
              },
            },
          );
        } catch {
          logger.error('docks.tick_failed', { dockId });
        }
      }
    }
  }

  function runOnce(): Promise<void> {
    current ??= look().finally(() => {
      current = undefined;
    });
    return current;
  }

  function schedule(): void {
    if (stopping) return;
    timer = setTimeout(() => {
      void runOnce().finally(schedule);
    }, everyMs);
    timer.unref();
  }

  return {
    start() {
      if (started) return;
      started = true;
      schedule();
    },
    runOnce,
    async stop() {
      stopping = true;
      clearTimeout(timer);
      await current;
    },
  };
}
