import type { TenantSession } from '@flicker/db';
import { loadTenantDockStates } from '@flicker/dock-sdk';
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
  return createOfflineService({
    ...options,
    kinds,
    async dockStates(session: TenantSession) {
      const { states } = await loadTenantDockStates(
        options.databases.control,
        session,
        docks,
        baseCapabilities !== undefined ? { baseCapabilities } : {},
      );
      return Object.fromEntries(Object.entries(states).map(([id, state]) => [id, state === 'on']));
    },
    ...(events !== undefined ? { onSaved: (tenantId) => events.wake(tenantId) } : {}),
  });
}
