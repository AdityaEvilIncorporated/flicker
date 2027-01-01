import { defineSyncKind, SyncHold, type SyncKind } from '@flicker/station/offline/server';
import { tellScreens } from '@flicker/station/live';
import { deliveryManifest } from '../manifest';
import { addBody, endBody } from '../offline-bodies';
import { addDelivery, endRun } from './deliveries';
import { Refused, type Act } from './store';

type Save = Parameters<typeof defineSyncKind>[0]['save'];
type Context = Parameters<Save>[0];

async function saveOnce(
  { tx, session, record, staffId, log }: Context,
  work: (act: Act) => Promise<unknown>,
): Promise<undefined> {
  try {
    await work({
      ...{ tx, session, staffId, log, offline: true },
      ...{ changeId: record.id, at: record.madeAt, deviceId: record.deviceId },
    });
    tellScreens(session, deliveryManifest, record.id);
    return undefined;
  } catch (err) {
    if (err instanceof Refused) throw new SyncHold(err.refusal.reason);
    throw err;
  }
}

/** An app's order typed without internet, and how a run ended where there was none. */
export const deliverySyncKinds: SyncKind[] = [
  defineSyncKind({
    ...{ kind: 'delivery.add', dockId: 'delivery', permission: 'deliveries.manage', body: addBody },
    save: (context, body) => saveOnce(context, (act) => addDelivery(act, body)),
  }),
  defineSyncKind({
    ...{ kind: 'delivery.end', dockId: 'delivery', permission: 'deliveries.carry', body: endBody },
    finishes: true,
    save: (context, body) =>
      saveOnce(context, (act) => endRun(act, body, context.staffId ?? undefined)),
  }),
];
