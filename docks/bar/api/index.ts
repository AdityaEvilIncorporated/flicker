import {
  answerCalls,
  defineDock,
  pageInput,
  type DockDefinition,
  type DockRouteDeps,
} from '@flicker/dock-sdk';
import { barCalls, recordId, tablesCalls } from '@flicker/schemas';
import { AppError, readJson, type StationEnv } from '@flicker/station';
import { recordActivity } from '@flicker/station/activity';
import { tellScreens } from '@flicker/station/live';
import {
  can,
  getPrincipal,
  requirePermission,
  useApproval,
  type Principal,
} from '@flicker/station/staff';
import type { Tx } from '@flicker/db';
import type { Context, Hono } from 'hono';
import type { z } from 'zod';
import { barManifest } from '../manifest';
import {
  listBills,
  listCash,
  makeBill,
  payBill,
  readBill,
  readMonth,
  sumDays,
  voidBill,
} from './bills';
import { readBottle, readBottles, saveBottles, saveCount } from './bottles';
import {
  billInput,
  bottlesInput,
  countBody,
  drinkInput,
  dryDayInput,
  monthQuery,
  nameInput,
  payInput,
  removeInput,
  roundBody,
  rulesInput,
} from './input';
import { addDryDay, archiveDrink, removeDryDay, saveDrink, saveRules } from './setup';
import {
  drinksOf,
  dryDaysFrom,
  Refused,
  refuse,
  rulesAt,
  sizesOf,
  type Act,
  type Approve,
  type Place,
} from './store';
import { addRound, closeEmpty, openItemsOf, openTabs, removeLine, renameTab } from './tabs';

export { barSyncKinds } from './offline';

/** Turning the dock off names this many tabs and counts the rest. */
const OPEN_LISTED = 50;

type Ctx = Context<StationEnv>;

function param(c: Ctx, name: string): string {
  const parsed = recordId.safeParse(c.req.param(name));
  if (!parsed.success) throw new AppError('INVALID_RECORD_ID');
  return parsed.data.toLowerCase();
}
function query<S extends z.ZodType>(c: Ctx, schema: S): z.output<S> {
  const parsed = schema.safeParse(c.req.query());
  if (!parsed.success) throw new AppError('VALIDATION_FAILED');
  return parsed.data;
}
function principalOf(c: Ctx): Principal {
  const principal = getPrincipal(c);
  if (principal === undefined) throw new AppError('UNAUTHORIZED');
  return principal;
}
function changeIdOf(c: Ctx): string {
  const id = c.get('recordId');
  if (id === undefined) throw new AppError('RECORD_ID_REQUIRED');
  return id.toLowerCase();
}

const approveBy =
  (principal: Principal, tx: Tx, at: Date): Approve =>
  async ({ approvalId, ...about }) => {
    if (can(principal.role, about.action)) return null;
    if (approvalId === null || principal.kind !== 'staff') return refuse('needs_approval');
    try {
      return (await useApproval(tx, principal, { approvalId, ...about }, at)).approvedBy;
    } catch (err) {
      if (err instanceof AppError && err.code === 'APPROVAL_REQUIRED') refuse('needs_approval');
      throw err;
    }
  };

/** What everybody who pours has to know, also without internet: what may be sold, and the tabs. */
async function readNow(place: Place, tables: readonly string[], now: Date) {
  const rules = await rulesAt(place);
  const [drinks, sizes] = [await drinksOf(place), await sizesOf(place)];
  return {
    rules: rules
      ? {
          ...{ legalAge: rules.legalAge, hours: rules.hours, taxInside: rules.taxInside },
          licence: rules.licence,
        }
      : null,
    dryDays: await dryDaysFrom(place, now),
    drinks: drinks.map(({ id, name, kind, taxBp, bottleMl }) => ({
      ...{ id, name, kind, taxBp, bottleMl },
      sizes: sizes
        .filter((one) => one.drinkId === id)
        .map((one) => ({
          ...{ id: one.id, name: one.name, ml: one.ml, pricePaise: one.pricePaise },
        })),
    })),
    tabs: await openTabs(place),
    tables,
  };
}

function registerRoutes(app: Hono<StationEnv>, deps: DockRouteDeps, now: () => Date): void {
  const maySell = requirePermission('orders.take');
  const mayBill = requirePermission('bills.issue');
  const mayTakeMoney = requirePermission('payments.record');
  /** What is in the bottles: who pours must not count their own. */
  const mayCount = requirePermission('stock.manage');
  /** Each outlet has its own list of drinks. */
  const mayPrice = requirePermission('outlets.prices');
  const mayReport = requirePermission('reports.view');
  /** Age, hours and dry days. A manager who could change them could sell outside them. */
  const onlyOwner = requirePermission('subscription.manage');

  /** One change in one transaction. What was refused is answered with the reason. */
  async function change(
    c: Ctx,
    work: (act: Act, approve: Approve) => Promise<object>,
  ): Promise<Response> {
    const session = deps.getSession(c);
    const principal = principalOf(c);
    const changeId = changeIdOf(c);
    const at = now();
    try {
      const answer = await deps.dataDb.withTenant(session, (tx) =>
        work(
          {
            ...{ tx, session, changeId, at, offline: false },
            staffId: principal.kind === 'staff' ? principal.staffId : null,
            deviceId: principal.kind === 'staff' ? principal.device.id : null,
            log: (activity) => recordActivity(tx, principal, activity),
          },
          approveBy(principal, tx, at),
        ),
      );
      tellScreens(session, barManifest, changeId);
      return c.json(answer);
    } catch (err) {
      if (err instanceof Refused) return c.json({ refusal: err.refusal }, 409);
      throw err;
    }
  }
  const read = async (c: Ctx, work: (place: Place) => Promise<object>): Promise<Response> => {
    const session = deps.getSession(c);
    return c.json(await deps.dataDb.withTenant(session, (tx) => work({ tx, session })));
  };

  app.get('/now', maySell, (c) =>
    read(c, async (place) => {
      const listed = await deps.callDock(c, 'tables', tablesCalls, place.tx).listTables({});
      const tables = listed.ok ? listed.value.tables.filter((one) => !one.practice) : [];
      return readNow(
        place,
        tables.map((one) => one.name),
        now(),
      );
    }),
  );
  app.post('/rounds', maySell, async (c) => {
    const input = await readJson(c, roundBody);
    return change(c, (act) => addRound(act, input));
  });
  app.post('/tabs/:id/name', maySell, async (c) => {
    const id = param(c, 'id');
    const input = await readJson(c, nameInput);
    return change(c, (act) => renameTab(act, id, input));
  });
  app.post('/tabs/:id/close', maySell, (c) => {
    const id = param(c, 'id');
    return change(c, (act) => closeEmpty(act, id));
  });
  app.post('/lines/:id/remove', maySell, async (c) => {
    const id = param(c, 'id');
    const input = await readJson(c, removeInput);
    return change(c, (act, approve) => removeLine(act, approve, id, input));
  });

  app.post('/tabs/:id/bill', mayBill, async (c) => {
    const id = param(c, 'id');
    const { totalPaise } = await readJson(c, billInput);
    // Before the transaction: it is in another database.
    const business = await deps.readBusiness(c);
    return change(c, (act) => makeBill(act, business, id, totalPaise));
  });
  app.get('/bills', mayBill, (c) => {
    const page = query(c, pageInput);
    return read(c, (place) => listBills(place, page));
  });
  app.get('/bills/:id', mayBill, (c) => {
    const id = param(c, 'id');
    return read(c, (place) => readBill(place, id));
  });
  app.post('/bills/:id/pay', mayTakeMoney, async (c) => {
    const id = param(c, 'id');
    const input = await readJson(c, payInput);
    return change(c, (act) => payBill(act, id, input));
  });
  app.post('/bills/:id/void', mayBill, async (c) => {
    const id = param(c, 'id');
    const input = await readJson(c, removeInput);
    return change(c, (act, approve) => voidBill(act, approve, id, input));
  });
  app.get('/month', mayReport, (c) => {
    const { month } = query(c, monthQuery);
    return read(c, (place) => readMonth(place, month));
  });

  app.post('/drinks/:id', mayPrice, async (c) => {
    const id = param(c, 'id');
    const input = await readJson(c, drinkInput);
    return change(c, (act) => saveDrink(act, id, input));
  });
  app.post('/drinks/:id/archive', mayPrice, (c) => {
    const id = param(c, 'id');
    return change(c, (act) => archiveDrink(act, id));
  });
  app.get('/bottles', mayCount, (c) =>
    read(c, async (place) => ({ bottles: await readBottles(place) })),
  );
  app.get('/bottles/:id', mayCount, (c) => {
    const [id, page] = [param(c, 'id'), query(c, pageInput)];
    return read(c, (place) => readBottle(place, id, page));
  });
  app.post('/bottles', mayCount, async (c) => {
    const input = await readJson(c, bottlesInput);
    return change(c, (act) => saveBottles(act, input));
  });
  app.post('/counts', mayCount, async (c) => {
    const input = await readJson(c, countBody);
    return change(c, (act) => saveCount(act, input));
  });

  app.post('/rules', onlyOwner, async (c) => {
    const input = await readJson(c, rulesInput);
    return change(c, (act) => saveRules(act, input));
  });
  app.post('/dry-days', onlyOwner, async (c) => {
    const input = await readJson(c, dryDayInput);
    return change(c, (act) => addDryDay(act, input));
  });
  app.post('/dry-days/:id/remove', onlyOwner, (c) => {
    const id = param(c, 'id');
    return change(c, (act) => removeDryDay(act, id));
  });
}

/** Tests give their own clock. */
export function createBarDock({
  now = () => new Date(),
}: { readonly now?: () => Date } = {}): DockDefinition {
  return defineDock({
    manifest: barManifest,
    registerRoutes: (app, deps) => registerRoutes(app, deps, now),
    // Guests who are there can still pay and leave. Nothing more is poured.
    whenReadOnly: {
      finishes: [
        'POST /tabs/:id/name',
        'POST /tabs/:id/close',
        'POST /lines/:id/remove',
        'POST /tabs/:id/bill',
        'POST /bills/:id/pay',
        'POST /bills/:id/void',
      ],
    },
    async openItems({ session, dataDb }) {
      const { found, total } = await dataDb.withTenant(session, (tx) =>
        openItemsOf({ tx, session }, OPEN_LISTED),
      );
      return {
        items: found.map(({ id, name }) => ({ kind: 'tab', id, label: name })),
        total,
      };
    },
    offers: answerCalls(barCalls)({
      isTakingPayments: {
        staff: 'any_role',
        // The base refuses for this dock when it is not on.
        answer: async () => ({ ok: true, value: { taking: true } }),
      },
      listCash: {
        // As in Payments: Shifts tells a waiter how much cash they have on them, and nothing about others.
        staff: 'payments.collect',
        answer: async (place, input) => ({
          ok: true,
          value: { moves: await listCash(place, input) },
        }),
      },
      sumDays: {
        staff: 'reports.view',
        answer: async (place, input) => ({
          ok: true,
          value: { rows: await sumDays(place, input) },
        }),
      },
    }),
  });
}

export const barDock = createBarDock();
