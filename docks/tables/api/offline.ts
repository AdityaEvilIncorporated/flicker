import { lockSittings } from '@flicker/dock-sdk';
import { ordersCalls, qrCalls } from '@flicker/schemas';
import { AppError } from '@flicker/station';
import { defineSyncKind, SyncHold, type SyncContext } from '@flicker/station/offline/server';
import {
  offlineFree,
  offlineMerge,
  offlineMove,
  offlineSeat,
  type TableRef,
} from '../offline-bodies';
import { sittingsOf, tablesOf, type Others } from './live';
import {
  free,
  markBill,
  merge,
  move,
  sameTables,
  seatFromDevice,
  type DeviceDoing,
} from './parties';
import {
  answerWith,
  changeOnce,
  goesOnAs,
  loadParties,
  refuse,
  Refused,
  type Party,
} from './store';

/**
 * What a device may save without internet and send later: seating, moving, joining and freeing. The
 * rules are those of the routes. What others did meanwhile is never undone: a record that no longer
 * fits waits for a manager, and one that says what is true already changes nothing.
 */

const doingOf = ({ tx, session, record, staffId, log }: SyncContext): DeviceDoing => ({
  tx,
  session,
  changeId: record.id,
  at: record.madeAt,
  staffId,
  log,
});
const othersOf = ({ callDock }: SyncContext): Others => ({
  orders: callDock('orders', ordersCalls),
  qr: callDock('qr', qrCalls),
});
const idsOf = (tables: readonly TableRef[]) => tables.map((x) => x.tableId);

/** The device's names for what the routes refuse in other ways. */
const HELD_AS: Readonly<Record<string, string>> = {
  NOT_FOUND: 'missing_record',
  FORBIDDEN: 'not_allowed',
};

/**
 * Saves it once, also if the same change reached the route and only its answer was lost: `request`
 * is what the route remembers it by. What would be refused with internet waits for a manager.
 */
async function saveOnce(
  context: SyncContext,
  sittings: readonly string[],
  request: { readonly path: string; readonly body: object },
  answersFor: string,
  work: () => Promise<void>,
): Promise<void> {
  const { tx, session, record } = context;
  try {
    await lockSittings(tx, session, sittings);
    const asked = ['POST', `/api/docks/tables/sittings${request.path}`, request.body];
    await changeOnce(tx, session, { changeId: record.id, request: asked }, async () => {
      await work();
      return answerWith(context, (await goesOnAs(tx, session, answersFor)) ?? answersFor);
    });
  } catch (err) {
    if (err instanceof Refused) throw new SyncHold(err.refusal.reason);
    const reason = err instanceof AppError ? HELD_AS[err.code] : undefined;
    if (reason !== undefined) throw new SyncHold(reason);
    throw err;
  }
}

/** The party as it is now, or as the one it joined. */
async function partyNow({ tx, session }: SyncContext, sittingId: string): Promise<Party> {
  const goesOn = await goesOnAs(tx, session, sittingId);
  const [party] = goesOn === undefined ? [] : await loadParties(tx, session, { sittingId: goesOn });
  if (party === undefined) throw new SyncHold('missing_record');
  return party;
}

/**
 * Others were seated there since the device looked, and are one party with them now. Freeing or moving
 * the party of before would send them away, so this waits, also when a manager accepts.
 */
function holdIfOthersJoined(party: Party, shown: readonly string[]): void {
  if (sittingsOf(party).some((id) => !shown.includes(id))) throw new SyncHold('others_joined');
}

export const tablesSyncKinds = [
  defineSyncKind({
    kind: 'tables.sitting.seat',
    dockId: 'tables',
    permission: 'tables.serve',
    body: offlineSeat,
    async save(context, { table: { tableId }, guests }) {
      const sittingId = context.record.id;
      let taken = false;
      const body = { tableIds: [tableId], guests };
      await saveOnce(context, [sittingId], { path: '', body }, sittingId, async () => {
        ({ taken } = await seatFromDevice(doingOf(context), { sittingId, tableId, guests }));
      });
      return taken ? { review: 'table_taken' } : undefined;
    },
  }),

  defineSyncKind({
    kind: 'tables.sitting.move',
    dockId: 'tables',
    permission: 'tables.serve',
    finishes: true,
    body: offlineMove,
    async save(context, { sittingId, sittings, from: fromTables, to: toTables }) {
      const [from, to] = [idsOf(fromTables), idsOf(toTables)];
      const request = { path: `/${sittingId}/move`, body: { from, to } };
      await saveOnce(context, [sittingId], request, sittingId, async () => {
        const party = await partyNow(context, sittingId);
        const now = tablesOf(party);
        // Somebody else moved them the same way.
        if (party.sittingId === sittingId && party.endedAt === null && sameTables(now, to)) return;
        if (party.sittingId === sittingId) holdIfOthersJoined(party, sittings);
        // A manager has seen that they were moved elsewhere, and says that this is where they sit.
        await move(doingOf(context), sittingId, { from: context.accepted ? now : from, to });
      });
      return undefined;
    },
  }),

  defineSyncKind({
    kind: 'tables.sitting.merge',
    dockId: 'tables',
    permission: 'tables.serve',
    finishes: true,
    body: offlineMerge,
    async save(context, { sittingId, into }) {
      const request = { path: `/${sittingId}/merge`, body: { into } };
      await saveOnce(context, [sittingId, into], request, into, async () => {
        const [joining, staying] = [
          await partyNow(context, sittingId),
          await partyNow(context, into),
        ];
        // Joined already, whichever of the two went on.
        if (joining.sittingId === staying.sittingId && sittingId !== into) return;
        await merge(doingOf(context), othersOf(context), sittingId, into);
      });
      return undefined;
    },
  }),

  defineSyncKind({
    kind: 'tables.sitting.free',
    dockId: 'tables',
    permission: 'tables.serve',
    finishes: true,
    body: offlineFree,
    async save(context, { sittingId, sittings, tables, unservedOk, paid }) {
      const request = { path: `/${sittingId}/free`, body: { unservedOk } };
      await saveOnce(context, [sittingId], request, sittingId, async () => {
        const party = await partyNow(context, sittingId);
        // Two people cleared the same table. Whoever sits there now is somebody else.
        if (party.endedAt !== null) return;
        if (party.sittingId === sittingId) holdIfOthersJoined(party, sittings);
        if (party.sittingId === sittingId && !context.accepted) {
          // They were moved meanwhile, so the empty table that the waiter saw may not mean they left.
          if (!sameTables(tablesOf(party), idsOf(tables))) refuse('changed_by_someone');
        }
        const [doing, others] = [doingOf(context), othersOf(context)];
        if (paid && party.sittingId === sittingId && party.bill === 'due') {
          // Only the waiter's own mark is settled like this. An order is paid where the order is.
          await markBill(doing, others, sittingId, 'paid');
        }
        await free(doing, others, sittingId, {
          unservedOk: unservedOk || context.accepted,
        });
      });
      return undefined;
    },
  }),
];
