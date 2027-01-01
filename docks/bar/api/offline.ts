import { defineSyncKind, SyncHold, type SyncKind } from '@flicker/station/offline/server';
import { countBody, roundBody } from '../offline-bodies';
import { saveCount } from './bottles';
import { Refused, type Act } from './store';
import { addRound } from './tabs';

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

/** Drinks poured and bottles counted without internet, as of the time at which that was. */
export const barSyncKinds: SyncKind[] = [
  defineSyncKind({
    ...{ kind: 'bar.round', dockId: 'bar', permission: 'orders.take', body: roundBody },
    // The one thing a manager can accept is a price that changed meanwhile: the guest was told the
    // old one. Hours, dry days and a tab that was paid already stay as they are.
    save: (context, body) => saveOnce(context, (act) => addRound(act, body, context.accepted)),
  }),
  defineSyncKind({
    ...{ kind: 'bar.count', dockId: 'bar', permission: 'stock.manage', body: countBody },
    save: (context, body) => saveOnce(context, (act) => saveCount(act, body)),
  }),
];
