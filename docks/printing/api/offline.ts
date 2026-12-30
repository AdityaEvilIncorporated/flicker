import { data } from '@flicker/db';
import {
  defineSyncKind,
  SyncHold,
  type SyncContext,
  type SyncKind,
} from '@flicker/station/offline/server';
import { and, eq } from 'drizzle-orm';
import { offlinePrinted, type OfflinePrinted } from '../offline-bodies';
import { finish, savePrinted } from './jobs';
import { BILL_RIGHT, KITCHEN_RIGHT, Refused } from './store';

/**
 * What a device printed without internet. The paper is out, so nothing about the printer or the
 * restaurant's choices can refuse it. When the same slip had come out elsewhere too, staff look: the
 * kitchen may be cooking it twice.
 */
export function createPrintingSyncKinds({
  now = () => new Date(),
}: { readonly now?: () => Date } = {}): readonly SyncKind[] {
  const save = async (
    kind: 'bill' | 'kitchen',
    { tx, session, record, staffId, log }: SyncContext,
    { takeId, ...slip }: OfflinePrinted,
  ) => {
    const work = { tx, session, now: now() };
    const twice = (yes: boolean) => (yes ? { review: 'printed_twice' } : undefined);
    if (takeId !== null) {
      const done = await finish(work, record.deviceId, { takeId, result: 'printed' });
      if (done !== undefined) return twice(done.twice);
      // Cleared away since, or never taken. What it says about the slip still holds.
    }
    const [device] = await tx
      .select({ outletId: data.devices.outletId })
      .from(data.devices)
      .where(
        and(eq(data.devices.tenantId, session.tenantId), eq(data.devices.id, record.deviceId)),
      );
    if (device === undefined) throw new SyncHold('device_removed');
    const by = { staffId, deviceId: record.deviceId };
    try {
      const done = await savePrinted(work, by, {
        ...slip,
        id: record.id,
        kind,
        outletId: device.outletId,
        // A device whose clock is ahead has not printed in the future.
        printedAt: new Date(Math.min(record.madeAt.getTime(), work.now.getTime())),
      });
      if (slip.copy) {
        await log({
          action: 'printing.copy_asked',
          recordId: slip.thingId,
          details: { kind, job: record.id },
        });
      }
      return twice(done.twice);
    } catch (err) {
      if (err instanceof Refused) throw new SyncHold(err.refusal.reason);
      throw err;
    }
  };

  return [
    defineSyncKind({
      kind: 'printing.bill.printed',
      dockId: 'printing',
      finishes: true,
      permission: BILL_RIGHT,
      body: offlinePrinted,
      save: (context, body) => save('bill', context, body),
    }),
    defineSyncKind({
      kind: 'printing.kitchen.printed',
      dockId: 'printing',
      finishes: true,
      permission: KITCHEN_RIGHT,
      body: offlinePrinted,
      save: (context, body) => save('kitchen', context, body),
    }),
  ];
}

export const printingSyncKinds = createPrintingSyncKinds();
