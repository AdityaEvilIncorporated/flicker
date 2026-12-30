import type { TenantSession, Tx } from '@flicker/db';
import { defineDock, lockSittings, type DockRouteDeps } from '@flicker/dock-sdk';
import { ordersCalls, qrCalls, recordId } from '@flicker/schemas';
import { AppError, readJson, type StationEnv } from '@flicker/station';
import { codesForPlaces, replaceCode } from '@flicker/station/public';
import { readSettings } from '@flicker/station/settings';
import { getPrincipal, requirePermission } from '@flicker/station/staff';
import { and, eq } from 'drizzle-orm';
import type { Context, Hono } from 'hono';
import * as t from '../db/schema';
import { tablesManifest } from '../manifest';
import { offers } from './calls';
import { registerGuestRoutes } from './guests';
import {
  add,
  areInUse,
  archiveSection,
  archiveTable,
  arrange,
  editSection,
  editTable,
  endPractice,
  loadSections,
  loadTables,
  lockFloor,
  openPractice,
} from './floor';
import {
  addInput,
  billInput,
  codesInput,
  freeInput,
  guestsInput,
  layoutInput,
  mergeInput,
  moveInput,
  replaceCodeInput,
  seatInput,
  sectionInput,
  tableInput,
  versionOnly,
} from './input';
import {
  askOthers,
  factsOfFreeTable,
  factsOfParty,
  sittingsOf,
  tablesOf,
  type Live,
  type LiveFacts,
  type Others,
} from './live';
import { free, handle, markBill, merge, move, seat, setGuests, type StaffDoing } from './parties';
import { needsWaiter, notServed, owes, tileState, type OverdueAfter } from './rules';
import {
  answerWith,
  changeOnce,
  goesOnAs,
  loadParties,
  partyRecord,
  Refused,
  type Party,
} from './store';

export { tablesConsumer } from './events';
export { tablesSyncKinds } from './offline';
export type { Party } from './store';
export type { TileState } from './rules';

/** Turning the dock off names this many parties and counts the rest. */
const OPEN_LISTED = 50;

type Ctx = Context<StationEnv>;

function idParam(c: Ctx): string {
  const parsed = recordId.safeParse(c.req.param('id'));
  if (!parsed.success) throw new AppError('INVALID_RECORD_ID');
  return parsed.data.toLowerCase();
}

/** A manifest cannot limit a number, so a strange one is brought back into range here. */
async function overdueAfter(tx: Tx, session: TenantSession): Promise<OverdueAfter> {
  const settings = await readSettings(tx, session, tablesManifest);
  const inRange = (minutes: number) => Math.min(Math.max(minutes, 1), 120);
  return {
    callMinutes: inRange(settings.callOverdueMinutes),
    issueMinutes: inRange(settings.issueOverdueMinutes),
  };
}

function shown(facts: LiveFacts, now: Date, after: OverdueAfter) {
  const state = tileState(facts, now, after);
  return {
    state,
    needsMe: needsWaiter(state, facts),
    /** Null when nothing is owed, or when only a hand mark says that a bill is due. */
    owedPaise: owes(facts)?.paise ?? null,
    waitingOrders: facts.waitingOrders + facts.orders.filter((o) => o.stage === 'waiting').length,
    readyOrders: facts.orders.filter((o) => o.stage === 'ready').length,
    notServed: notServed(facts.orders).length,
    calls: facts.calls.map(({ callId, reason, openedAt, takenByStaffId }) => ({
      callId,
      reason,
      openedAt,
      takenByStaffId,
    })),
  };
}

const partyShown = (party: Party, live: Live, now: Date, after: OverdueAfter) => ({
  ...partyRecord(party),
  issues: party.issues,
  ...shown(factsOfParty(party, live), now, after),
});

function registerRoutes(app: Hono<StationEnv>, deps: DockRouteDeps, now: () => Date): void {
  /** Waiters, cashiers, managers and owners. */
  const mayLook = requirePermission('orders.take');
  const mayServe = requirePermission('tables.serve');
  const mayManage = requirePermission('tables.manage');

  const others = (c: Ctx, tx: Tx): Others => ({
    orders: deps.callDock(c, 'orders', ordersCalls, tx),
    qr: deps.callDock(c, 'qr', qrCalls, tx),
  });

  /**
   * One change, saved whole and once, or not at all. The locks come first: the sittings it is about,
   * or the floor plan.
   */
  async function save<T extends object>(
    c: Ctx,
    locks: { readonly sittings: readonly string[] } | 'floor',
    request: unknown,
    work: (doing: StaffDoing, others: Others) => Promise<T>,
  ): Promise<Response> {
    const session = deps.getSession(c);
    const principal = getPrincipal(c);
    const changeId = c.get('recordId');
    if (principal === undefined || changeId === undefined) throw new AppError('UNAUTHORIZED');
    try {
      const { answer, repeat } = await deps.dataDb.withTenant(session, async (tx) => {
        if (locks === 'floor') await lockFloor(tx, session);
        else await lockSittings(tx, session, locks.sittings);
        const asked = [c.req.method, c.req.path, request];
        return changeOnce(tx, session, { changeId, request: asked }, () =>
          work({ tx, session, principal, changeId }, others(c, tx)),
        );
      });
      if (repeat) c.header('X-Idempotent-Replay', 'true');
      return c.json(answer);
    } catch (err) {
      if (err instanceof Refused) return c.json({ refusal: err.refusal }, 409);
      throw err;
    }
  }

  // The floor

  app.get('/', mayLook, async (c) => {
    const session = deps.getSession(c);
    const floor = await deps.dataDb.withTenant(session, async (tx) => {
      const sections = await loadSections(tx, session);
      const tables = await loadTables(tx, session, 'with_practice');
      const parties = await loadParties(tx, session, 'here_now');
      const live = await askOthers(others(c, tx), {
        sittingIds: parties.flatMap(sittingsOf),
        placeIds: tables.map((x) => x.id),
      });
      const after = await overdueAfter(tx, session);
      const at = now();
      const views = parties.map((party) => partyShown(party, live, at, after));
      const sittingAt = new Map(views.flatMap((v) => v.tables.map((x) => [x.tableId, v] as const)));
      return {
        sections,
        tables: tables.map((table) => {
          const party = sittingAt.get(table.id);
          if (party !== undefined) {
            const { state, needsMe, sittingId } = party;
            return { ...table, state, needsMe, sittingId };
          }
          const { state, needsMe, waitingOrders, calls } = shown(
            factsOfFreeTable(table.id, live),
            at,
            after,
          );
          return { ...table, state, needsMe, sittingId: null, waitingOrders, calls };
        }),
        sittings: views,
        /** Docks this person may not ask: what they know is missing here. */
        unknown: live.unknown,
      };
    });
    return c.json(floor);
  });

  /** One party, also after it left. A merged sitting gives the one it joined. */
  app.get('/sittings/:id', mayLook, async (c) => {
    const session = deps.getSession(c);
    const id = idParam(c);
    const sitting = await deps.dataDb.withTenant(session, async (tx) => {
      const sittingId = await goesOnAs(tx, session, id);
      const [party] = sittingId === undefined ? [] : await loadParties(tx, session, { sittingId });
      if (party === undefined) throw new AppError('NOT_FOUND');
      const live = await askOthers(others(c, tx), {
        sittingIds: sittingsOf(party),
        // Whoever sits there now is somebody else.
        placeIds: party.endedAt === null ? tablesOf(party) : [],
      });
      const view = partyShown(party, live, now(), await overdueAfter(tx, session));
      return { ...view, unknown: live.unknown };
    });
    return c.json({ sitting });
  });

  // Parties

  app.post('/sittings', mayServe, async (c) => {
    const { id: sittingId, tableIds, guests } = await readJson(c, seatInput);
    return save(c, { sittings: [sittingId] }, { tableIds, guests }, async (doing) => {
      await seat(doing, { sittingId, tableIds, guests });
      return answerWith(doing, sittingId);
    });
  });

  app.post('/sittings/:id/move', mayServe, async (c) => {
    const id = idParam(c);
    const input = await readJson(c, moveInput);
    return save(c, { sittings: [id] }, input, async (doing) => {
      await move(doing, id, input);
      return answerWith(doing, id);
    });
  });

  app.post('/sittings/:id/merge', mayServe, async (c) => {
    const id = idParam(c);
    const input = await readJson(c, mergeInput);
    return save(c, { sittings: [id, input.into] }, input, async (doing, docks) => {
      await merge(doing, docks, id, input.into);
      return answerWith(doing, input.into);
    });
  });

  app.post('/sittings/:id/handle', mayServe, async (c) => {
    const id = idParam(c);
    return save(c, { sittings: [id] }, null, async (doing) => {
      await handle(doing, id);
      return answerWith(doing, id);
    });
  });

  app.put('/sittings/:id/guests', mayServe, async (c) => {
    const id = idParam(c);
    const input = await readJson(c, guestsInput);
    return save(c, { sittings: [id] }, input, async (doing) => {
      await setGuests(doing, id, input.guests);
      return answerWith(doing, id);
    });
  });

  app.put('/sittings/:id/bill', mayServe, async (c) => {
    const id = idParam(c);
    const input = await readJson(c, billInput);
    return save(c, { sittings: [id] }, input, async (doing, docks) => {
      await markBill(doing, docks, id, input.bill);
      return answerWith(doing, id);
    });
  });

  app.post('/sittings/:id/free', mayServe, async (c) => {
    const id = idParam(c);
    const input = await readJson(c, freeInput);
    return save(c, { sittings: [id] }, input, async (doing, docks) => {
      await free(doing, docks, id, input);
      return answerWith(doing, id);
    });
  });

  registerGuestRoutes(app, deps, { save, idParam, now });

  // Practice tables

  app.post('/practice', mayManage, (c) =>
    save(c, 'floor', null, async (doing) => ({ tables: await openPractice(doing) })),
  );

  app.post('/practice/end', mayManage, (c) =>
    save(c, 'floor', null, async (doing, docks) => {
      await endPractice(doing, docks);
      return { ended: true };
    }),
  );

  // The floor plan

  app.post('/tables', mayManage, async (c) => {
    const input = await readJson(c, addInput);
    return save(c, 'floor', input, async (doing) => {
      await add(doing, input);
      return {
        sectionIds: input.sections.map((x) => x.id),
        tableIds: input.tables.map((x) => x.id),
      };
    });
  });

  app.put('/layout', mayManage, async (c) => {
    const input = await readJson(c, layoutInput);
    return save(c, 'floor', input, async (doing) => {
      await arrange(doing, input);
      return { arranged: input.tables.length };
    });
  });

  app.put('/tables/:id', mayManage, async (c) => {
    const id = idParam(c);
    const input = await readJson(c, tableInput);
    return save(c, 'floor', input, async (doing) => {
      await editTable(doing, id, input);
      return { id, version: input.version + 1 };
    });
  });

  app.post('/tables/:id/archive', mayManage, async (c) => {
    const id = idParam(c);
    const input = await readJson(c, versionOnly);
    return save(c, 'floor', input, async (doing, docks) => {
      await archiveTable(doing, docks, id, input.version);
      return { id };
    });
  });

  app.put('/sections/:id', mayManage, async (c) => {
    const id = idParam(c);
    const input = await readJson(c, sectionInput);
    return save(c, 'floor', input, async (doing) => {
      await editSection(doing, id, input);
      return { id, version: input.version + 1 };
    });
  });

  app.post('/sections/:id/archive', mayManage, async (c) => {
    const id = idParam(c);
    const input = await readJson(c, versionOnly);
    return save(c, 'floor', input, async (doing) => {
      await archiveSection(doing, id, input.version);
      return { id };
    });
  });

  // Printed codes. The base makes each only once, so a repeat needs nothing more.

  app.post('/codes', mayManage, async (c) => {
    const session = deps.getSession(c);
    const { tableIds } = await readJson(c, codesInput);
    const codes = await deps.dataDb.withTenant(session, async (tx) => {
      await lockFloor(tx, session);
      if (!(await areInUse(tx, session, tableIds))) throw new AppError('NOT_FOUND');
      return codesForPlaces(tx, session, tableIds);
    });
    return c.json({
      codes: codes.map(({ id, placeId, code }) => ({ codeId: id, tableId: placeId, code })),
    });
  });

  app.post('/tables/:id/code', mayManage, async (c) => {
    const session = deps.getSession(c);
    const principal = getPrincipal(c);
    if (principal === undefined) throw new AppError('UNAUTHORIZED');
    const tableId = idParam(c);
    const { codeId } = await readJson(c, replaceCodeInput);
    const code = await deps.dataDb.withTenant(session, async (tx) => {
      await lockFloor(tx, session);
      if (!(await areInUse(tx, session, [tableId]))) throw new AppError('NOT_FOUND');
      return replaceCode(tx, principal, { placeId: tableId, codeId });
    });
    return c.json({ code: { codeId: code.id, tableId, code: code.code } });
  });
}

export interface TablesOptions {
  readonly now?: () => Date;
}

export function createTablesDock({ now = () => new Date() }: TablesOptions = {}) {
  return defineDock({
    manifest: tablesManifest,
    registerRoutes: (app, deps) => registerRoutes(app, deps, now),
    offers,
    whenReadOnly: {
      finishes: [
        'POST /sittings/:id/move',
        'POST /sittings/:id/merge',
        'POST /sittings/:id/handle',
        'PUT /sittings/:id/guests',
        'PUT /sittings/:id/bill',
        'POST /sittings/:id/free',
        'POST /guests/:id/close',
        'POST /issues/:id/close',
        'POST /practice/end',
      ],
    },
    setup: {
      changeLog: 'dk_tables_changes',
      routes: [
        'GET /',
        'POST /tables',
        'PUT /tables/:id',
        'POST /tables/:id/archive',
        'POST /tables/:id/code',
        'PUT /sections/:id',
        'POST /sections/:id/archive',
        'PUT /layout',
        'POST /codes',
      ],
      async steps({ tx, session }) {
        const tables = (await loadTables(tx, session)).length;
        const practised = await tx.$count(
          t.sittings,
          and(eq(t.sittings.tenantId, session.tenantId), eq(t.sittings.practice, true)),
        );
        return [
          {
            screen: 'plan',
            title: 'Set up your tables',
            detail:
              tables === 0
                ? 'Add them as they stand on your floor'
                : `${tables} ${tables === 1 ? 'table' : 'tables'}`,
            done: tables > 0,
          },
          {
            screen: 'floor/practice',
            title: 'Practise seating a party',
            detail: practised > 0 ? 'Done' : 'On tables that are not on your floor',
            done: practised > 0,
            afterApproval: true,
          },
        ];
      },
    },
    /** Parties still at a table, the newest first. */
    async openItems({ dataDb, session }) {
      const parties = await dataDb.withTenant(session, (tx) =>
        loadParties(tx, session, 'here_now'),
      );
      return {
        items: parties
          .slice(-OPEN_LISTED)
          .reverse()
          .map((party) => ({
            kind: 'sitting',
            id: party.sittingId,
            label: party.tables.map((x) => x.name).join(', '),
          })),
        total: parties.length,
      };
    },
  });
}

export const tablesDock = createTablesDock();
