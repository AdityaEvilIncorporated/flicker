import type { TenantSession } from '@flicker/db';
import {
  createDockCalls,
  loadTenantDockStates,
  oneTransactionAtATime,
  type TenantSwitches,
} from '@flicker/dock-sdk';
import { createOfflineService, type SyncKind } from '@flicker/station/offline/server';
import type { StaffServiceOptions } from '@flicker/station/staff';
import type { AppOptions } from './app';

export interface ApiOfflineOptions
  extends StaffServiceOptions, Pick<AppOptions, 'docks' | 'baseCapabilities' | 'events'> {
  readonly kinds: readonly SyncKind[];
}

/** Connects sync to the dock switches, which the station package cannot see. */
export function createApiOffline({
  docks = [],
  baseCapabilities,
  events,
  kinds,
  ...options
}: ApiOfflineOptions) {
  for (const { kind, dockId } of kinds) {
    // Otherwise every such record would be held, and nobody would know why.
    if (dockId !== undefined && !docks.some((d) => d.manifest.id === dockId)) {
      throw new Error(`Record kind ${kind} belongs to a dock that is not mounted`);
    }
  }
  const calls = createDockCalls(docks);
  /** The switches as read before the records are saved. Their transactions cannot ask for them. */
  const switchesOf = new WeakMap<TenantSession, TenantSwitches>();
  const switchesFor = (session: TenantSession) => {
    const found = switchesOf.get(session);
    if (found === undefined) throw new Error('The switches of this restaurant were not read');
    return found;
  };
  return createOfflineService({
    ...options,
    databases: { ...options.databases, data: oneTransactionAtATime(options.databases.data) },
    kinds,
    async dockStates(session: TenantSession) {
      const switches = await loadTenantDockStates(
        options.databases.control,
        session,
        docks,
        baseCapabilities !== undefined ? { baseCapabilities } : {},
      );
      switchesOf.set(session, switches);
      return Object.fromEntries(
        Object.entries(switches.states).map(([id, state]) => {
          const readOnlySince = switches.readOnlySince[id];
          return [id, readOnlySince !== undefined ? { readOnlySince } : state === 'on'];
        }),
      );
    },
    orderingStoppedAt: (session) => switchesFor(session).orderingStoppedAt,
    callsFor(dockId, session, tx, { maker, acceptedBy, madeAt }) {
      const found = switchesFor(session);
      // As they were when the record was made, so far as a dock has become read-only since.
      const states = Object.fromEntries(
        Object.entries(found.states).map(([id, state]) => {
          const since = found.readOnlySince[id];
          return [id, since !== undefined && madeAt < since ? ('on' as const) : state];
        }),
      );
      return calls.from(dockId, {
        session,
        states,
        caller: {
          kind: 'staff',
          principal: maker,
          ...(acceptedBy !== undefined ? { acceptedBy } : {}),
        },
        tx,
      });
    },
    ...(events !== undefined ? { onSaved: (tenantId) => events.wake(tenantId) } : {}),
  });
}
