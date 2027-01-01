import { data, type TenantSession, type Tx } from '@flicker/db';
import { recordId } from '@flicker/schemas';
import type { EventManifest } from './consumer';

export interface NewEvent<Type extends string = string> {
  readonly type: Type;
  /** The record it is about. The receiver gets ids only, never what the record says. */
  readonly recordId: string;
  /**
   * What caused it: the request's record id (`c.get('recordId')`), or `event.id` inside a handler.
   * The same change sent again, for example by a device that was offline, adds no second event.
   * Each edit needs its own: with the record's id, the second edit would look like a repeat.
   */
  readonly changeId: string;
  /** It concerns every outlet, not only the one where it was done. */
  readonly everywhere?: boolean;
}

/**
 * Saves an event in the transaction that makes the change, so both are kept or neither is.
 * Change the record first: its row lock then keeps the events of one record in order.
 */
export async function sendEvent<const M extends EventManifest>(
  tx: Tx,
  session: TenantSession,
  manifest: M,
  event: NewEvent<M['events']['sends'][number]>,
): Promise<{ readonly repeat: boolean }> {
  if (!manifest.events.sends.includes(event.type)) {
    throw new Error(`${manifest.id} does not declare that it sends this event`);
  }
  const saved = await tx
    .insert(data.events)
    .values({
      tenantId: session.tenantId,
      type: event.type,
      recordId: recordId.parse(event.recordId),
      changeId: recordId.parse(event.changeId),
      ...(event.everywhere === true ? { outletId: null } : {}),
    })
    .onConflictDoNothing({
      target: [data.events.tenantId, data.events.type, data.events.recordId, data.events.changeId],
    })
    .returning({ id: data.events.id });
  return { repeat: saved.length === 0 };
}

/** The same event about many records, for one change that touches them all. */
export async function sendEvents<const M extends EventManifest>(
  tx: Tx,
  session: TenantSession,
  manifest: M,
  event: {
    readonly type: M['events']['sends'][number];
    readonly recordIds: readonly string[];
    readonly changeId: string;
    readonly everywhere?: boolean;
  },
): Promise<void> {
  const { type, changeId } = event;
  if (!manifest.events.sends.includes(type)) {
    throw new Error(`${manifest.id} does not declare that it sends this event`);
  }
  if (event.recordIds.length === 0) return;
  await tx
    .insert(data.events)
    .values(
      event.recordIds.map((id) => ({
        tenantId: session.tenantId,
        type,
        recordId: recordId.parse(id),
        changeId: recordId.parse(changeId),
        ...(event.everywhere === true ? { outletId: null } : {}),
      })),
    )
    .onConflictDoNothing({
      target: [data.events.tenantId, data.events.type, data.events.recordId, data.events.changeId],
    });
}
