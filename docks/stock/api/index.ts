import {
  answerCalls,
  asRead,
  defineDock,
  pageInput,
  toPage,
  type DockDefinition,
  type DockRouteDeps,
  type PageInput,
} from '@flicker/dock-sdk';
import { MAX_FILE_BYTES, MenuFileError, readMenuFile } from '@flicker/menu-import';
import { businessDate } from '@flicker/money';
import { menuCalls, recordId, stockCalls } from '@flicker/schemas';
import { AppError, readJson, type StationEnv } from '@flicker/station';
import { recordActivity } from '@flicker/station/activity';
import { tellScreens } from '@flicker/station/live';
import { can, getPrincipal, requirePermission, type Principal } from '@flicker/station/staff';
import {
  and,
  asc,
  between,
  desc,
  eq,
  gte,
  inArray,
  isNull,
  lt,
  notInArray,
  sql,
} from 'drizzle-orm';
import type { Context, Hono } from 'hono';
import type { z } from 'zod';
import * as t from '../db/schema';
import { stockManifest } from '../manifest';
import { costOf } from '../rules';
import {
  countBody,
  FILE_BYTES,
  fileInput,
  itemChange,
  itemInput,
  monthQuery,
  purchaseInput,
  reasonInput,
  recipeInput,
  wasteBody,
} from './input';
import {
  addItem,
  addItems,
  archiveItem,
  changeItem,
  itemView,
  listItems,
  saveCount,
  saveWaste,
} from './items';
import { addPurchase, listPurchases, readPurchase, suppliersOf, takeBack } from './purchases';
import { listRecipes, saveRecipe } from './recipes';
import { itemsOf, lastCounts, lastPrices, namesOf, Refused, type Act, type Place } from './store';

export { createStockConsumer, stockConsumer } from './from-orders';
export { stockSyncKinds } from './offline';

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

/**
 * One item, what people did to it, the newest first, and what orders used of it. Without any price.
 */
async function readItem(place: Place, id: string, { after, limit }: PageInput, now: Date) {
  const { tx, session } = place;
  const m = t.moves;
  const ofItem = and(eq(m.tenantId, session.tenantId), eq(m.itemId, id));
  const byOrders = inArray(m.kind, ['used', 'put_back']);
  // Hundreds of orders a day would hide everything that a person did.
  const mine = and(ofItem, notInArray(m.kind, ['used', 'put_back']));
  const item = await itemsOf(place, [id]).then(
    (found) => found.get(id),
    (err: unknown) => {
      if (err instanceof Refused) return undefined;
      throw err;
    },
  );
  if (item === undefined) throw new AppError('NOT_FOUND');
  let older;
  if (after !== undefined) {
    const [last] = await tx
      .select({ at: sql<string>`${m.at}::text` })
      .from(m)
      .where(and(mine, eq(m.id, after)));
    if (last === undefined) throw new AppError('NOT_FOUND');
    older = sql`(${m.at}, ${m.id}) < (${last.at}::timestamptz, ${after}::uuid)`;
  }
  const found = await tx
    .select()
    .from(m)
    .where(and(mine, older))
    .orderBy(desc(m.at), desc(m.id))
    .limit(limit + 1);
  const { rows, next } = toPage(found, limit);
  const midnight = new Date(`${businessDate(now)}T00:00:00+05:30`);
  const week = new Date(midnight.getTime() - 6 * 86_400_000);
  const [used] = await tx
    .select({
      today: sql<string>`coalesce(-sum(${m.amount}) FILTER (WHERE ${gte(m.at, midnight)}), 0)`,
      week: sql<string>`coalesce(-sum(${m.amount}), 0)`,
    })
    .from(m)
    .where(and(ofItem, byOrders, gte(m.at, week)));
  const names = await namesOf(
    place,
    rows.map((one) => one.byStaffId),
  );
  return {
    item: itemView(item, (await lastCounts(place, [id])).get(id)),
    used: { today: Number(used?.today ?? 0), week: Number(used?.week ?? 0) },
    moves: rows.map((one) => ({
      ...{ id: one.id, kind: one.kind, amount: one.amount, counted: one.counted },
      ...{ reason: one.reason, inCount: one.inCount, purchaseId: one.purchaseId },
      ...{ by: one.byStaffId === null ? null : (names.get(one.byStaffId) ?? null) },
      at: one.at.toISOString(),
    })),
    ...{ total: await tx.$count(m, mine), next },
  };
}

/** What was thrown away in a month, by item, and what that cost for who may see prices. */
async function readWasted(place: Place, month: string, withCost: boolean) {
  const { tx, session } = place;
  const [m, i] = [t.moves, t.items];
  const from = new Date(`${month}-01T00:00:00+05:30`);
  const [year = 0, number = 0] = month.split('-').map(Number);
  const until = `${number === 12 ? year + 1 : year}-${String((number % 12) + 1).padStart(2, '0')}`;
  const rows = await tx
    .select({
      ...{ itemId: m.itemId, name: i.name, unit: i.unit, reason: m.reason },
      amount: sql<string>`-sum(${m.amount})`,
    })
    .from(m)
    .innerJoin(i, and(eq(i.tenantId, m.tenantId), eq(i.id, m.itemId)))
    .where(
      and(
        ...[eq(m.tenantId, session.tenantId), eq(m.kind, 'wasted'), gte(m.at, from)],
        lt(m.at, new Date(`${until}-01T00:00:00+05:30`)),
      ),
    )
    .groupBy(m.itemId, i.name, i.unit, m.reason)
    .orderBy(asc(sql`lower(${i.name})`), m.itemId, asc(m.reason));
  const prices = withCost ? await lastPrices(place) : undefined;
  return {
    wasted: rows.map((one) => {
      const amount = Number(one.amount);
      const paid = prices?.get(one.itemId);
      return { ...one, amount, costPaise: paid ? costOf(amount, paid) : null };
    }),
  };
}

function registerRoutes(app: Hono<StationEnv>, deps: DockRouteDeps, now: () => Date): void {
  // A cook counts and says what was thrown away, and sees no price.
  const mayCount = requirePermission('stock.count');
  const mayManage = requirePermission('stock.manage');
  const mayList = requirePermission('stock.list');

  /** One change in one transaction. What was refused is answered with the reason. */
  async function change(c: Ctx, work: (act: Act) => Promise<object>): Promise<Response> {
    const session = deps.getSession(c);
    const principal = principalOf(c);
    const changeId = changeIdOf(c);
    try {
      const answer = await deps.dataDb.withTenant(session, (tx) =>
        work({
          ...{ tx, session, changeId, at: now(), offline: false },
          staffId: principal.kind === 'staff' ? principal.staffId : null,
          deviceId: principal.kind === 'staff' ? principal.device.id : null,
          log: (activity) => recordActivity(tx, principal, activity),
        }),
      );
      tellScreens(session, stockManifest, changeId);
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

  app.get('/items', mayCount, (c) => read(c, listItems));
  app.get('/items/:id', mayCount, (c) => {
    const [id, page] = [param(c, 'id'), query(c, pageInput)];
    return read(c, (place) => readItem(place, id, page, now()));
  });
  app.post('/items', mayList, async (c) => {
    const input = await readJson(c, itemInput);
    return change(c, (act) => addItem(act, input));
  });
  app.post('/items/:id', mayList, async (c) => {
    const id = param(c, 'id');
    const input = await readJson(c, itemChange);
    return change(c, (act) => changeItem(act, id, input));
  });
  app.post('/items/:id/archive', mayList, async (c) => {
    const id = param(c, 'id');
    return change(c, (act) => archiveItem(act, id));
  });

  app.post('/counts', mayCount, async (c) => {
    const input = await readJson(c, countBody);
    return change(c, (act) => saveCount(act, input));
  });
  app.post('/wasted', mayCount, async (c) => {
    const input = await readJson(c, wasteBody);
    return change(c, (act) => saveWaste(act, input));
  });
  app.get('/wasted', mayCount, (c) => {
    const { month } = query(c, monthQuery);
    const withCost = can(principalOf(c).role, 'stock.manage');
    return read(c, (place) => readWasted(place, month, withCost));
  });

  app.get('/purchases', mayManage, (c) => {
    const page = query(c, pageInput);
    return read(c, (place) => listPurchases(place, page));
  });
  app.get('/suppliers', mayManage, (c) => read(c, suppliersOf));
  app.get('/purchases/:id', mayManage, (c) => {
    const id = param(c, 'id');
    return read(c, (place) => readPurchase(place, id));
  });
  app.post('/purchases', mayManage, async (c) => {
    const input = await readJson(c, purchaseInput);
    return change(c, (act) => addPurchase(act, input));
  });
  app.post('/purchases/:id/take-back', mayManage, async (c) => {
    const id = param(c, 'id');
    const { reason } = await readJson(c, reasonInput);
    return change(c, (act) => takeBack(act, id, reason));
  });

  app.get('/recipes', mayList, (c) =>
    read(c, (place) => listRecipes(place, deps.callDock(c, 'menu', menuCalls, place.tx))),
  );
  app.post('/recipes/:id', mayList, async (c) => {
    const id = param(c, 'id');
    const { parts } = await readJson(c, recipeInput);
    return change(c, (act) =>
      saveRecipe(act, deps.callDock(c, 'menu', menuCalls, act.tx), id, parts),
    );
  });

  /** Turns the person's own file into rows of text. It saves nothing and keeps nothing. */
  app.post(
    '/file/read',
    asRead(mayList, async (c) => {
      const sent = c.get('rawBody') ?? new Uint8Array(await c.req.arrayBuffer());
      if (sent.byteLength > MAX_FILE_BYTES) throw new AppError('PAYLOAD_TOO_LARGE');
      try {
        return c.json({ rows: readMenuFile(Buffer.from(sent)) });
      } catch (err) {
        if (!(err instanceof MenuFileError)) throw err;
        return c.json({ refusal: { reason: 'bad_file', message: err.message } }, 409);
      }
    }),
  );
  app.post('/file', mayList, async (c) => {
    const { items } = await readJson(c, fileInput, FILE_BYTES);
    return change(c, (act) => addItems(act, items));
  });
}

/** Tests give their own clock. */
export function createStockDock({
  now = () => new Date(),
}: { readonly now?: () => Date } = {}): DockDefinition {
  return defineDock({
    manifest: stockManifest,
    registerRoutes: (app, deps) => registerRoutes(app, deps, now),
    largerBodies: [
      { path: '/file', maxBytes: FILE_BYTES },
      { path: '/file/read', maxBytes: MAX_FILE_BYTES },
    ],
    // A mistake can be put right. Nothing new comes in.
    whenReadOnly: { finishes: ['POST /purchases/:id/take-back'] },
    // A count or a purchase is done once it is saved.
    openItems: async () => [],
    offers: answerCalls(stockCalls)({
      listPurchases: {
        staff: 'reports.view',
        async answer({ tx, session }, { fromDay, toDay }) {
          const p = t.purchases;
          const purchases = await tx
            .select({
              ...{ purchaseId: p.id, day: p.day, supplier: p.supplier },
              ...{ billNumber: p.billNumber, totalPaise: p.totalPaise },
            })
            .from(p)
            .where(
              and(
                ...[eq(p.tenantId, session.tenantId), between(p.day, fromDay, toDay)],
                isNull(p.takenBackAt),
              ),
            )
            .orderBy(asc(p.day), asc(p.createdAt));
          return { ok: true, value: { purchases } };
        },
      },
    }),
  });
}

export const stockDock = createStockDock();
