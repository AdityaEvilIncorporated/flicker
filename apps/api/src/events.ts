import { control, type Database, type TenantSession } from '@flicker/db';
import {
  createDockCalls,
  loadTenantDockStates,
  oneTransactionAtATime,
  type DockDefinition,
  type DockState,
  type DockSwitchSnapshot,
} from '@flicker/dock-sdk';
import type { SafeLogger } from '@flicker/station';
import {
  createEventDispatcher,
  type ConsumerState,
  type EventConsumer,
  type EventDispatcher,
  type EventDispatcherOptions,
} from '@flicker/station/events';
import { withNotices, type LiveHub } from '@flicker/station/live';
import { ne } from 'drizzle-orm';

export interface ApiEventsOptions extends Pick<
  EventDispatcherOptions,
  'sweepMs' | 'retryDelayMs' | 'handlerTimeoutMs'
> {
  readonly databases: {
    readonly control: Database;
    readonly data: Database;
    /** The control database as `flicker_jobs`, the only role that may list restaurants. */
    readonly jobs: Database;
  };
  readonly docks: readonly DockDefinition[];
  readonly consumers: readonly EventConsumer[];
  readonly baseCapabilities?: readonly string[];
  readonly live: Pick<LiveHub, 'publish' | 'publishVisit' | 'publishPublic' | 'recheckVisits'>;
  readonly logger: SafeLogger;
}

const CONSUMER_STATES: Readonly<Record<DockState, ConsumerState>> = {
  on: 'ready',
  // What it has open goes on. `mayBegin` tells it to begin nothing.
  read_only: 'ready',
  stopped: 'held',
  missing_dependency: 'held',
  off: 'off',
  unapproved: 'off',
};

/** Finds mistakes when the server starts, because a lost message shows no error later. */
function checkDocks(docks: readonly DockDefinition[], consumers: readonly EventConsumer[]): void {
  const senders = new Map<string, string>();
  for (const { manifest } of docks) {
    for (const type of manifest.events.sends) {
      const other = senders.get(type);
      if (other !== undefined) throw new Error(`${other} and ${manifest.id} both send ${type}`);
      senders.set(type, manifest.id);
    }
    const handlers = consumers.find((c) => c.dockId === manifest.id)?.handlers;
    for (const type of manifest.events.consumes) {
      if (handlers?.has(type) !== true) {
        throw new Error(`${manifest.id} consumes ${type} but has no handler for it`);
      }
    }
  }
  for (const { dockId } of consumers) {
    if (!docks.some((d) => d.manifest.id === dockId)) {
      throw new Error(`${dockId} has event handlers but is not mounted`);
    }
  }
}

/** Connects the dispatcher to the mounted docks and their switches. */
export function createApiEvents(options: ApiEventsOptions): EventDispatcher {
  const { databases, docks, consumers, baseCapabilities, live, logger } = options;
  checkDocks(docks, consumers);
  const calls = createDockCalls(docks);
  const dataDb = oneTransactionAtATime(databases.data);
  /** The switches as read just before each delivery. A handler's transaction cannot ask for them. */
  const statesOf = new WeakMap<TenantSession, DockSwitchSnapshot>();
  return createEventDispatcher({
    dataDb: {
      ...dataDb,
      // What a handler tells screens and visits leaves when its transaction is saved, and not if it fails.
      withTenant: (session, ...work) =>
        withNotices(
          () => dataDb.withTenant(session, ...work),
          (notices) => {
            for (const { tenantId, notice } of notices) live.publish(tenantId, notice);
          },
          {
            publishVisit: (notices) => {
              for (const { tenantId, visitId, notice } of notices) {
                live.publishVisit(tenantId, visitId, notice);
              }
            },
            publishPublic: (notices) => {
              for (const { tenantId, notice } of notices) live.publishPublic(tenantId, notice);
            },
            visitsEnded: (ended) => {
              for (const { tenantId, visitIds } of ended) live.recheckVisits(tenantId, visitIds);
            },
          },
        ),
    },
    consumers,
    logger,
    async listTenants() {
      const rows = await databases.jobs.withoutTenant((tx) =>
        tx
          .select({ id: control.tenants.id })
          .from(control.tenants)
          .where(ne(control.tenants.status, 'closed')),
      );
      return rows.map((r) => r.id);
    },
    async consumerStates(session) {
      const found = await loadTenantDockStates(
        databases.control,
        session,
        docks,
        baseCapabilities !== undefined ? { baseCapabilities } : {},
      );
      statesOf.set(session, found);
      return Object.fromEntries(
        Object.entries(found.states).map(([id, state]) => [id, CONSUMER_STATES[state]]),
      );
    },
    callsFor(dockId, session, tx) {
      const states = statesOf.get(session)?.states;
      if (states === undefined) throw new Error('The switches of this restaurant were not read');
      return calls.from(dockId, { session, states, caller: { kind: 'event' }, tx });
    },
    mayBegin(dockId, session, event) {
      const found = statesOf.get(session);
      const since = found?.readOnlySince[dockId];
      // An order made without internet counts from when it was made, not from when it arrived.
      if (since === undefined || (event.madeAt ?? event.sentAt) < since) return true;
      // A sender that is read-only itself was only let in to finish something.
      const sender = docks.find((d) => d.manifest.events.sends.includes(event.type));
      return found?.states[sender?.manifest.id ?? ''] === 'read_only';
    },
    ...(options.sweepMs !== undefined ? { sweepMs: options.sweepMs } : {}),
    ...(options.retryDelayMs !== undefined ? { retryDelayMs: options.retryDelayMs } : {}),
    ...(options.handlerTimeoutMs !== undefined
      ? { handlerTimeoutMs: options.handlerTimeoutMs }
      : {}),
  });
}
