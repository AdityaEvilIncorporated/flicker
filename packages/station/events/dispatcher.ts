import { data, type Database, type TenantSession, type Tx } from '@flicker/db';
import { and, asc, eq, inArray, isNull, lte, notExists, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { extractPgCode } from '../src/errors';
import type { SafeLogger } from '../src/logger';
import type { CallDock, DockEvent, EventConsumer } from './consumer';

/**
 * ready: deliver now. held: keep it until the dock works again, as after an emergency stop.
 * off: the restaurant does not use this dock, so it never gets the event.
 */
export type ConsumerState = 'ready' | 'held' | 'off';

export interface EventDispatcherOptions {
  /** The API's own role, so a handler has the same rights as its dock's routes. */
  readonly dataDb: Database;
  readonly consumers: readonly EventConsumer[];
  /** Every restaurant that may have events waiting. */
  readonly listTenants: () => Promise<readonly string[]>;
  /** Asked again before each delivery. A dock that is missing here counts as off. */
  readonly consumerStates: (
    session: TenantSession,
  ) => Promise<Readonly<Record<string, ConsumerState>>>;
  /**
   * How a handler of `dockId` asks other docks. `session` is the object that `consumerStates` was
   * just asked about, so the switches need not be read again inside the transaction (L-067).
   */
  readonly callsFor?: (dockId: string, session: TenantSession, tx: Tx) => CallDock;
  /** Whether the dock may begin something new for this event. Left out, it always may. */
  readonly mayBegin?: (dockId: string, session: TenantSession, event: DockEvent) => boolean;
  readonly logger: SafeLogger;
  /** How often every restaurant is looked at. Finds retries and what a restart left behind. */
  readonly sweepMs?: number;
  readonly retryDelayMs?: (failures: number) => number;
  readonly handlerTimeoutMs?: number;
  /** The limit for one query in a handler. Keep it below `handlerTimeoutMs`. */
  readonly queryTimeoutMs?: number;
}

export interface EventDispatcher {
  start(): void;
  /** Says that this restaurant may have a new event, so it need not wait for the next sweep. */
  wake(tenantId: string): void;
  /** Finishes the delivery in hand and stops. The rest stays saved for the next start. */
  stop(): Promise<void>;
}

const DEFAULT_SWEEP_MS = 15_000;
/**
 * When the time is up, undoing the work first waits for a query that is still running. Together
 * these two stay below the 10 seconds that a stopping server waits.
 */
const DEFAULT_HANDLER_TIMEOUT_MS = 5_000;
const DEFAULT_QUERY_TIMEOUT_MS = 4_000;
/** The longest rest for a dock whose handlers hang. Each try holds up everyone else. */
const LONGEST_REST_MS = 5 * 60_000;
const FIRST_RETRY_MS = 5_000;
const LONGEST_RETRY_MS = 60 * 60_000;
const SORT_BATCH = 100;
/** Then the next restaurant gets its turn. */
const DELIVERIES_PER_TURN = 20;

/** 5 seconds, doubling up to an hour. It never gives up, because a fix may arrive later. */
function defaultRetryDelayMs(failures: number): number {
  return Math.min(LONGEST_RETRY_MS, FIRST_RETRY_MS * 2 ** Math.min(failures - 1, 20));
}

interface Step {
  readonly result: 'delivered' | 'failed' | 'nothing';
  readonly dockId?: string;
}

/** Postgres stopped a query that ran into its time limit, for example while waiting for a lock. */
const QUERY_CANCELED = '57014';

class HandlerTimeout extends Error {}

const noDocks: CallDock = () => {
  throw new Error('No docks to call here');
};

const { events, eventDeliveries: deliveries } = data;

/** False when another server is busy with this restaurant. Held until the transaction ends. */
async function lockEvents(tx: Tx, tenantId: string): Promise<boolean> {
  const { rows } = await tx.execute<{ ok: boolean }>(
    sql`SELECT pg_try_advisory_xact_lock(hashtextextended(${`events:${tenantId}`}, 0)) AS ok`,
  );
  return rows[0]?.ok === true;
}

async function withTimeout(work: Promise<void>, ms: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  // If the time runs out, the transaction ends and the handler's later queries are refused.
  work.catch(() => undefined);
  try {
    await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new HandlerTimeout()), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/** Delivers saved events to the docks that listen, one at a time. */
export function createEventDispatcher(options: EventDispatcherOptions): EventDispatcher {
  const { dataDb, logger } = options;
  const sweepMs = options.sweepMs ?? DEFAULT_SWEEP_MS;
  const retryDelayMs = options.retryDelayMs ?? defaultRetryDelayMs;
  const handlerTimeoutMs = options.handlerTimeoutMs ?? DEFAULT_HANDLER_TIMEOUT_MS;
  const queryTimeoutMs = options.queryTimeoutMs ?? DEFAULT_QUERY_TIMEOUT_MS;
  const consumers = new Map(options.consumers.map((c) => [c.dockId, c]));
  if (consumers.size !== options.consumers.length) {
    throw new Error('A dock may have one event consumer only');
  }
  /** Whose turn it is: a dock moves to the end once it has had a delivery. */
  const dockIds = [...consumers.keys()];
  /** Docks that hung, by restaurant and dock. Only in memory: a restart may bring the fix. */
  const resting = new Map<string, { hangs: number; until: number }>();

  const waiting = new Set<string>();
  let started = false;
  let stopping = false;
  let sweepTimer: ReturnType<typeof setTimeout> | undefined;
  let sweeping: Promise<void> = Promise.resolve();
  let working: Promise<void> | undefined;

  const failed = (err: unknown) => {
    const pgCode = extractPgCode(err);
    logger.error('events.dispatch_failed', pgCode !== undefined ? { pgCode } : {});
  };

  const due = () =>
    and(
      eq(deliveries.status, 'pending'),
      lte(deliveries.nextAt, sql`now()`),
      inArray(deliveries.dockId, dockIds),
    );

  async function hasWork(session: TenantSession): Promise<boolean> {
    return dataDb.withTenant(session, async (tx) => {
      const unsorted = await tx
        .select({ id: events.id })
        .from(events)
        .where(isNull(events.sortedAt))
        .limit(1);
      if (unsorted.length > 0) return true;
      if (dockIds.length === 0) return false;
      const pending = await tx
        .select({ id: deliveries.id })
        .from(deliveries)
        // Also those that wait for a retry: they are skipped if the dock is switched off meanwhile.
        .where(and(eq(deliveries.status, 'pending'), inArray(deliveries.dockId, dockIds)))
        .limit(1);
      return pending.length > 0;
    });
  }

  /** Makes one delivery for each dock that listens and is not off. Returns how many were sorted. */
  async function sortNew(
    session: TenantSession,
    states: Readonly<Record<string, ConsumerState>>,
  ): Promise<number> {
    return dataDb.withTenant(session, async (tx) => {
      if (!(await lockEvents(tx, session.tenantId))) return 0;
      const found = await tx
        .select({ id: events.id, type: events.type })
        .from(events)
        .where(isNull(events.sortedAt))
        .orderBy(asc(events.sentAt), asc(events.id))
        .limit(SORT_BATCH);
      if (found.length === 0) return 0;
      const rows = found.flatMap((event) =>
        options.consumers
          .filter((c) => c.handlers.has(event.type) && (states[c.dockId] ?? 'off') !== 'off')
          .map((c) => ({ tenantId: session.tenantId, eventId: event.id, dockId: c.dockId })),
      );
      if (rows.length > 0) await tx.insert(deliveries).values(rows);
      await tx
        .update(events)
        .set({ sortedAt: sql`now()` })
        .where(
          inArray(
            events.id,
            found.map((e) => e.id),
          ),
        );
      return found.length;
    });
  }

  /**
   * For the first of these docks that has one: its oldest delivery that is due and has no older one
   * waiting for the same record.
   */
  async function findNext(tx: Tx, ready: readonly string[]) {
    const older = alias(deliveries, 'older');
    const olderEvent = alias(events, 'older_event');
    const [next] = await tx
      .select({
        id: deliveries.id,
        dockId: deliveries.dockId,
        failures: deliveries.failures,
        event: {
          id: events.id,
          type: events.type,
          recordId: events.recordId,
          outletId: events.outletId,
          changeId: events.changeId,
          sentAt: events.sentAt,
          madeAt: data.syncRecords.madeAt,
        },
      })
      .from(deliveries)
      .innerJoin(
        events,
        and(eq(events.tenantId, deliveries.tenantId), eq(events.id, deliveries.eventId)),
      )
      // What a record from offline changes has the record's own id as its `changeId`.
      .leftJoin(
        data.syncRecords,
        and(
          eq(data.syncRecords.tenantId, events.tenantId),
          eq(data.syncRecords.id, events.changeId),
        ),
      )
      .where(
        and(
          due(),
          inArray(deliveries.dockId, [...ready]),
          notExists(
            tx
              .select({ one: sql`1` })
              .from(older)
              .innerJoin(
                olderEvent,
                and(eq(olderEvent.tenantId, older.tenantId), eq(olderEvent.id, older.eventId)),
              )
              .where(
                and(
                  eq(older.status, 'pending'),
                  eq(older.dockId, deliveries.dockId),
                  eq(olderEvent.recordId, events.recordId),
                  sql`(${olderEvent.sentAt}, ${olderEvent.id}) < (${events.sentAt}, ${events.id})`,
                ),
              ),
          ),
        ),
      )
      .orderBy(
        sql`array_position(${sql.param(ready)}::text[], ${deliveries.dockId})`,
        asc(events.sentAt),
        asc(events.id),
      )
      .limit(1);
    return next;
  }

  async function handle(tx: Tx, session: TenantSession, dockId: string, event: DockEvent) {
    const handler = consumers.get(dockId)?.handlers.get(event.type);
    // The dock listened when the event was sorted and no longer does.
    if (handler === undefined) return 'skipped' as const;
    const callDock = options.callsFor?.(dockId, session, tx) ?? noDocks;
    const mayBegin = options.mayBegin?.(dockId, session, event) ?? true;
    await withTimeout(handler({ tx, session, event, callDock, mayBegin }), handlerTimeoutMs);
    return 'done' as const;
  }

  /** Every hang in a row makes the rest longer. Anything else shows that the dock answers. */
  function rest(tenantId: string, dockId: string, hung: boolean): void {
    const key = `${tenantId} ${dockId}`;
    if (!hung) {
      resting.delete(key);
      return;
    }
    const hangs = (resting.get(key)?.hangs ?? 0) + 1;
    const ms = Math.min(LONGEST_REST_MS, retryDelayMs(hangs));
    resting.set(key, { hangs, until: performance.now() + ms });
  }

  /**
   * The handler's work and the mark "done" are one transaction. A crash before the commit undoes
   * both, and after it neither runs again.
   */
  async function deliverNext(
    session: TenantSession,
    states: Readonly<Record<string, ConsumerState>>,
    leftOut: ReadonlySet<string>,
  ): Promise<Step> {
    const ready = dockIds.filter((id) => states[id] === 'ready' && !leftOut.has(id));
    const off = dockIds.filter((id) => (states[id] ?? 'off') === 'off');
    let current: Awaited<ReturnType<typeof findNext>>;
    try {
      return await dataDb.withTenant(session, async (tx) => {
        if (!(await lockEvents(tx, session.tenantId))) return { result: 'nothing' };
        if (off.length > 0) {
          await tx
            .update(deliveries)
            .set({ status: 'skipped', finishedAt: sql`now()` })
            .where(and(eq(deliveries.status, 'pending'), inArray(deliveries.dockId, off)));
        }
        if (ready.length === 0) return { result: 'nothing' };
        current = await findNext(tx, ready);
        if (current === undefined) return { result: 'nothing' };
        await tx.execute(
          sql`SELECT set_config('statement_timeout', ${String(queryTimeoutMs)}, true)`,
        );
        // It goes on at the outlet where it was sent.
        const { outletId, ...event } = current.event;
        await tx.execute(sql`SELECT set_config('app.outlet_id', ${outletId ?? ''}, true)`);
        const status = await handle(tx, session, current.dockId, event);
        await tx
          .update(deliveries)
          .set({ status, finishedAt: sql`now()` })
          .where(eq(deliveries.id, current.id));
        return { result: 'delivered', dockId: current.dockId };
      });
    } catch (err) {
      // Without a delivery in hand the database itself failed, which is not the dock's fault.
      if (current === undefined) throw err;
      const { id, dockId, event } = current;
      const failures = current.failures + 1;
      const pgCode = extractPgCode(err);
      logger.error('events.delivery_failed', {
        dockId,
        eventType: event.type,
        failures,
        ...(pgCode !== undefined ? { pgCode } : {}),
      });
      const delay = `${Math.max(0, Math.round(retryDelayMs(failures)))} milliseconds`;
      await dataDb.withTenant(session, (tx) =>
        tx
          .update(deliveries)
          .set({ failures, nextAt: sql`now() + ${delay}::interval` })
          .where(and(eq(deliveries.id, id), eq(deliveries.status, 'pending'))),
      );
      rest(session.tenantId, dockId, err instanceof HandlerTimeout || pgCode === QUERY_CANCELED);
      return { result: 'failed', dockId };
    }
  }

  /** Returns true if this restaurant has more to do after the others had their turn. */
  async function takeTurn(tenantId: string): Promise<boolean> {
    const session = { tenantId };
    if (!(await hasWork(session))) return false;
    // A dock that fails or hangs waits for the next turn, so the others are not held up.
    const leftOut = new Set(
      dockIds.filter((id) => (resting.get(`${tenantId} ${id}`)?.until ?? 0) > performance.now()),
    );
    let failures = 0;
    for (let i = 0; i < DELIVERIES_PER_TURN && !stopping; i++) {
      const states = await options.consumerStates(session);
      const sorted = await sortNew(session, states);
      const { result, dockId } = await deliverNext(session, states, leftOut);
      if (result === 'nothing' && sorted === 0) return failures > 0;
      if (dockId === undefined) continue;
      dockIds.push(...dockIds.splice(dockIds.indexOf(dockId), 1));
      if (result === 'failed') {
        failures++;
        leftOut.add(dockId);
      } else {
        rest(tenantId, dockId, false);
      }
    }
    return true;
  }

  async function work(): Promise<void> {
    for (;;) {
      const [tenantId] = waiting;
      if (tenantId === undefined || stopping) return;
      // Removed first, so a wake during the turn counts.
      waiting.delete(tenantId);
      try {
        if (await takeTurn(tenantId)) waiting.add(tenantId);
      } catch (err) {
        failed(err);
      }
    }
  }

  function run(): void {
    if (!started || stopping || working !== undefined || waiting.size === 0) return;
    working = work().finally(() => {
      working = undefined;
      run();
    });
  }

  async function sweep(): Promise<void> {
    try {
      for (const id of await options.listTenants()) waiting.add(id);
      run();
    } catch (err) {
      failed(err);
    }
    if (stopping) return;
    sweepTimer = setTimeout(() => {
      sweeping = sweep();
    }, sweepMs);
    sweepTimer.unref();
  }

  return {
    start() {
      if (started) return;
      started = true;
      sweeping = sweep();
    },
    wake(tenantId) {
      if (stopping) return;
      waiting.add(tenantId);
      run();
    },
    async stop() {
      stopping = true;
      clearTimeout(sweepTimer);
      await sweeping;
      await working;
    },
  };
}
