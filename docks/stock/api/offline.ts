import { defineSyncKind, SyncHold, type SyncKind } from '@flicker/station/offline/server';
import { countBody, wasteBody } from '../offline-bodies';
import { saveCount, saveWaste } from './items';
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
    return undefined;
  } catch (err) {
    if (err instanceof Refused) throw new SyncHold(err.refusal.reason);
    throw err;
  }
}

/** Counts and wastage without internet, as of the time at which somebody saved them. */
export const stockSyncKinds: SyncKind[] = [
  defineSyncKind({
    ...{ kind: 'stock.count', dockId: 'stock', permission: 'stock.count', body: countBody },
    save: (context, body) => saveOnce(context, (act) => saveCount(act, body)),
  }),
  defineSyncKind({
    ...{ kind: 'stock.waste', dockId: 'stock', permission: 'stock.count', body: wasteBody },
    save: (context, body) => saveOnce(context, (act) => saveWaste(act, body)),
  }),
];
