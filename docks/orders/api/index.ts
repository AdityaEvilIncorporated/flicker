import type { TenantSession, Tx } from '@flicker/db';
import {
  defineDock,
  getAllDockStates,
  toPage,
  type DockDefinition,
  type DockRouteDeps,
} from '@flicker/dock-sdk';
import { businessDate } from '@flicker/money';
import {
  menuCalls,
  qrCalls,
  recordId,
  tablesCalls,
  type Channel,
  type OrderLine,
  type OrderPlace,
} from '@flicker/schemas';
import { AppError, readJson, type StationEnv } from '@flicker/station';
import { getCustomers } from '@flicker/station/customers';
import { readSettings } from '@flicker/station/settings';
import { can, getPrincipal, requirePermission, type Principal } from '@flicker/station/staff';
import { and, asc, count, desc, eq, isNotNull, isNull, sql } from 'drizzle-orm';
import type { Context, Hono } from 'hono';
import * as t from '../db/schema';
import { ordersManifest } from '../manifest';
import { approveBy, ordersOffer, whoIs } from './calls';
import {
  addLinesInput,
  cancelInput,
  letterInput,
  listInput,
  newOrder,
  paidInput,
  paidTogetherInput,
  placeInput,
  stageInput,
  toTypedOrderLine,
  type MenuLine,
  type TypedLine,
} from './input';
import { chooseLetter, letterOf, nextNumber } from './numbers';
import {
  addLines,
  beginOrder,
  cancelLine,
  cancelOrder,
  confirmPlace,
  findSent,
  markPaid,
  markPaidTogether,
  placeDraft,
  setStage,
  type Act,
} from './orders';
import { registerPreorderRoutes } from './preorders';
import { registerOrdersDinerRoutes, registerOrdersPublicRoutes } from './public';
import type { SentLine } from './rules';
import {
  findOrder,
  Refused,
  refuse,
  tokenOf,
  toStaffViews,
  withContents,
  type Order,
} from './store';
import { forgetOldWatchers } from './watch';

/** Turning the dock off lists this many open orders and counts the rest. */
const OPEN_ORDERS_LISTED = 50;

type Ctx = Context<StationEnv>;

function param(c: Ctx, name: string): string {
  const parsed = recordId.safeParse(c.req.param(name));
  if (!parsed.success) throw new AppError('INVALID_RECORD_ID');
  return parsed.data.toLowerCase();
}

function principalOf(c: Ctx): Principal {
  const principal = getPrincipal(c);
  if (principal === undefined) throw new AppError('UNAUTHORIZED');
  return principal;
}

/** A line as it was sent, to tell a repeat from another line. A menu item has no price yet. */
function asSent(line: MenuLine | TypedLine): SentLine {
  if ('typed' in line) return toTypedOrderLine(line);
  const { lineId, itemId, amount, note, course, hold } = line;
  return { lineId, itemId, amount, note, course, hold };
}

function registerRoutes(app: Hono<StationEnv>, deps: DockRouteDeps, now: () => Date): void {
  const mayTake = requirePermission('orders.take');

  /** As this dock's screens show them, with what waits for the guests of an order that came by QR. */
  const shown = (c: Ctx, tx: Tx, orders: readonly Order[]) =>
    toStaffViews(orders, deps.callDock(c, 'qr', qrCalls, tx), getAllDockStates(c)['qr'] === 'on');
  async function shownOne(c: Ctx, tx: Tx, order: Order) {
    const [view] = await shown(c, tx, [order]);
    if (view === undefined) throw new AppError('INTERNAL_ERROR');
    return view;
  }

  /** One transaction, for whoever is signed in: saved whole or not at all. */
  function inOne<T>(c: Ctx, work: (act: Act, principal: Principal) => Promise<T>): Promise<T> {
    const session = deps.getSession(c);
    const principal = principalOf(c);
    const changeId = c.get('recordId');
    if (changeId === undefined) throw new AppError('RECORD_ID_REQUIRED');
    return deps.dataDb.withTenant(session, (tx) =>
      work(
        {
          tx,
          session,
          changeId: changeId.toLowerCase(),
          at: now(),
          offline: false,
          tables: deps.callDock(c, 'tables', tablesCalls, tx),
          guests: deps.callDock(c, 'qr', qrCalls, tx),
          qrIsOn: getAllDockStates(c)['qr'] === 'on',
          ...whoIs(principal, tx),
        },
        principal,
      ),
    );
  }

  /** One change to one order, once however often it is sent. */
  async function save(
    c: Ctx,
    work: (act: Act, principal: Principal) => Promise<{ order: Order; repeat: boolean }>,
  ): Promise<Response> {
    return answer(c, async () => {
      const { order, repeat } = await inOne(c, async (act, principal) => {
        const done = await work(act, principal);
        return { order: await shownOne(c, act.tx, done.order), repeat: done.repeat };
      });
      if (repeat) c.header('X-Idempotent-Replay', 'true');
      return { order };
    });
  }

  async function answer(c: Ctx, work: () => Promise<object>): Promise<Response> {
    try {
      return c.json(await work());
    } catch (err) {
      if (err instanceof Refused) return c.json({ refusal: err.refusal }, 409);
      throw err;
    }
  }

  /** Prices what was chosen from the menu, and what staff typed when there is no menu. */
  async function priced(
    c: Ctx,
    tx: Tx,
    { channel, lines, totalPaise }: PricedRequest,
  ): Promise<readonly OrderLine[]> {
    const chosen = lines.filter((l): l is MenuLine => !('typed' in l));
    const byId = new Map<string, OrderLine>();
    if (chosen.length < lines.length) {
      // With a menu, prices come from there. Who may change prices can still type one.
      const menuIsOn = getAllDockStates(c)['menu'] === 'on';
      if (menuIsOn && !can(principalOf(c).role, 'prices.override')) refuse('use_the_menu');
    }
    if (chosen.length > 0) {
      const items = chosen.map((l) => ({
        lineId: l.lineId,
        itemId: l.itemId,
        variantId: l.variantId,
        choices: l.choices,
        amount: l.amount,
        note: l.note,
      }));
      const menu = deps.callDock(c, 'menu', menuCalls, tx);
      const found = await menu.priceItems({ channel, items, agreed: [] });
      if (!found.ok) {
        const { refusal } = found;
        if (refusal.reason === 'not_allowed') throw new AppError('FORBIDDEN');
        if (refusal.reason === 'items_refused') refuse(refusal.reason, { ...refusal });
        refuse('menu_is_off');
      }
      const extras = new Map(chosen.map((l) => [l.lineId, l]));
      for (const line of found.value.lines) {
        const { course = null, hold = false } = extras.get(line.lineId) ?? {};
        byId.set(line.lineId, { ...line, course, hold });
      }
    }
    const all = lines.map((line) => {
      const ready = 'typed' in line ? toTypedOrderLine(line) : byId.get(line.lineId);
      if (ready === undefined) throw new Error('Menu left out a line without saying so');
      return ready;
    });
    const total = all.reduce((sum, l) => sum + l.linePaise, 0);
    if (total !== totalPaise) {
      // The customer was told something else. Staff see the new prices and send it again.
      refuse('total_changed', {
        totalPaise: total,
        lines: all.map(({ lineId, linePaise }) => ({ lineId, linePaise })),
      });
    }
    return all;
  }

  /** Starts a sitting at a table where nobody is marked as seated, or joins the one there. */
  async function placeAt(
    c: Ctx,
    act: Act,
    { tableId, sittingId }: { tableId: string; sittingId: string },
  ): Promise<OrderPlace> {
    const tables = deps.callDock(c, 'tables', tablesCalls, act.tx);
    const opened = await tables.openSitting({ changeId: act.changeId, sittingId, tableId });
    if (!opened.ok) {
      const { reason } = opened.refusal;
      if (reason === 'not_allowed') throw new AppError('FORBIDDEN');
      if (reason === 'not_available') refuse('tables_is_off');
      refuse(reason === 'not_found' ? 'table_not_found' : reason);
    }
    const { sitting } = opened.value;
    const main = sitting.tables[0];
    if (main === undefined) refuse('table_closed');
    // Asked once more under the lock: it may have been freed a moment ago.
    return confirmPlace(act, {
      kind: 'table',
      placeId: main.tableId,
      name: main.name,
      sittingId: sitting.sittingId,
    });
  }

  // Reading

  /** Newest first. `open=false` gives the finished ones. */
  app.get('/orders', mayTake, async (c) => {
    const session = deps.getSession(c);
    const { after, limit, open } = listInput.parse(c.req.query());
    if (open !== 'true' && !can(principalOf(c).role, 'orders.past')) {
      throw new AppError('FORBIDDEN');
    }
    const page = await deps.dataDb.withTenant(session, async (tx) => {
      const which = and(
        eq(t.orders.tenantId, session.tenantId),
        open === 'true' ? isNull(t.orders.closedAt) : isNotNull(t.orders.closedAt),
      );
      let older;
      if (after !== undefined) {
        const [last] = await tx
          .select({ at: sql<string>`${t.orders.createdAt}::text` })
          .from(t.orders)
          .where(and(eq(t.orders.tenantId, session.tenantId), eq(t.orders.id, after)));
        if (last === undefined) throw new AppError('NOT_FOUND');
        older = sql`(${t.orders.createdAt}, ${t.orders.id}) < (${last.at}::timestamptz, ${after}::uuid)`;
      }
      const found = await tx
        .select()
        .from(t.orders)
        .where(and(which, older))
        .orderBy(desc(t.orders.createdAt), desc(t.orders.id))
        .limit(limit + 1);
      const [counted] = await tx.select({ total: count() }).from(t.orders).where(which);
      const { rows, next } = toPage(found, limit);
      const orders = await shown(c, tx, await withContents(tx, session, rows));
      // Only the two that say how money is taken: the device keeps these to work offline.
      const { counterPayFirst, kitchenAfterPayment } = await readSettings(
        tx,
        session,
        ordersManifest,
      );
      const rules = { counterPayFirst, kitchenAfterPayment };
      // A device without internet has to know whether an order waits for its payment.
      return { orders, total: counted?.total ?? 0, next, rules };
    });
    return c.json(page);
  });

  /** One order, with every stage it has been in. */
  app.get('/orders/:id', mayTake, async (c) => {
    const session = deps.getSession(c);
    const id = param(c, 'id');
    const found = await deps.dataDb.withTenant(session, async (tx) => {
      const order = await findOrder(tx, session, id);
      if (order === undefined) throw new AppError('NOT_FOUND');
      const stages = await tx
        .select({
          stage: t.stages.stage,
          staffId: t.stages.staffId,
          reachedAt: t.stages.reachedAt,
        })
        .from(t.stages)
        .where(and(eq(t.stages.tenantId, session.tenantId), eq(t.stages.orderId, id)))
        .orderBy(asc(t.stages.createdAt), asc(t.stages.id));
      // Two people may have tapped the same step.
      const reached = stages.filter((s, i) => s.stage !== stages[i - 1]?.stage);
      // What a diner typed as their name, for who may see names.
      const guestName = can(principalOf(c).role, 'customers.use') ? order.row.guestName : null;
      return { order: await shownOne(c, tx, order), stages: reached, guestName };
    });
    return c.json(found);
  });

  // Tokens

  /**
   * This device's letter, and the first number the server has not seen today. The device counts on by
   * itself from here, or from its own last number if that is higher, also without internet.
   */
  app.post('/tokens/mine', mayTake, async (c) => {
    const session = deps.getSession(c);
    const deviceId = deviceOf(c);
    const day = businessDate(now());
    return c.json(
      await deps.dataDb.withTenant(session, async (tx) => {
        const letter = await letterOf(tx, session, deviceId);
        return { day, letter, next: await nextNumber(tx, session, day, letter) };
      }),
    );
  });

  app.post('/tokens/letter', requirePermission('devices.manage'), async (c) => {
    const session = deps.getSession(c);
    const deviceId = deviceOf(c);
    const { letter } = await readJson(c, letterInput);
    const day = businessDate(now());
    return answer(c, () =>
      deps.dataDb.withTenant(session, async (tx) => {
        await chooseLetter(tx, session, deviceId, letter);
        return { day, letter, next: await nextNumber(tx, session, day, letter) };
      }),
    );
  });

  // Taking and changing orders

  app.post('/orders', mayTake, async (c) => {
    const input = await readJson(c, newOrder);
    return save(c, async (act, principal) => {
      const { id: orderId, table, ...rest } = input;
      const earlier = await findSent(act, {
        orderId,
        channel: input.channel,
        place: table === null ? null : { kind: 'table' },
        phone: input.phone,
        note: input.note,
        draft: input.draft,
        practice: input.practice,
        lines: input.lines.map(asSent),
      });
      if (earlier !== undefined) return { order: earlier, repeat: true };
      await requireCustomer(act.tx, act.session, principal, input.phone?.customerId ?? null);
      const place = table === null ? null : await placeAt(c, act, table);
      const rules = await readSettings(act.tx, act.session, ordersManifest);
      const lines = await priced(c, act.tx, input);
      return beginOrder(act, { ...rest, orderId, place, lines, accepted: false }, rules);
    });
  });

  app.post('/orders/:id/place', mayTake, async (c) => {
    const id = param(c, 'id');
    const { token } = await readJson(c, placeInput);
    return save(c, async (act) =>
      placeDraft(act, id, token, await readSettings(act.tx, act.session, ordersManifest)),
    );
  });

  app.post('/orders/:id/lines', mayTake, async (c) => {
    const id = param(c, 'id');
    const input = await readJson(c, addLinesInput);
    return save(c, (act) =>
      addLines(
        act,
        id,
        input.lines.map(asSent),
        (order) => priced(c, act.tx, { ...input, channel: order.row.channel }),
        {
          picked: input.lines.flatMap((l) =>
            'typed' in l ? [] : [{ lineId: l.lineId, variantId: l.variantId, choices: l.choices }],
          ),
        },
      ),
    );
  });

  app.post('/orders/:id/lines/:lineId/cancel', mayTake, async (c) => {
    const orderId = param(c, 'id');
    const lineId = param(c, 'lineId');
    const { reason, approvalId } = await readJson(c, cancelInput);
    return save(c, (act, principal) =>
      cancelLine(act, { orderId, lineId, reason }, approveBy(principal, act, approvalId)),
    );
  });

  app.post('/orders/:id/cancel', mayTake, async (c) => {
    const orderId = param(c, 'id');
    const { reason, approvalId } = await readJson(c, cancelInput);
    return save(c, (act, principal) =>
      cancelOrder(act, { orderId, reason }, approveBy(principal, act, approvalId)),
    );
  });

  app.post('/orders/:id/paid', requirePermission('payments.collect'), async (c) => {
    const orderId = param(c, 'id');
    const { totalPaise } = await readJson(c, paidInput);
    return save(c, (act) => markPaid(act, { orderId, seenPaise: totalPaise }));
  });

  /** All that a table has to pay, in one step. */
  app.post('/orders/paid', requirePermission('payments.collect'), async (c) => {
    const input = await readJson(c, paidTogetherInput);
    return answer(c, async () => {
      const { orders, repeat } = await inOne(c, async (act) => {
        const done = await markPaidTogether(act, input);
        return { orders: await shown(c, act.tx, done.orders), repeat: done.repeat };
      });
      if (repeat) c.header('X-Idempotent-Replay', 'true');
      return { orders };
    });
  });

  app.post('/orders/:id/stage', async (c) => {
    const orderId = param(c, 'id');
    const { stage } = await readJson(c, stageInput);
    const { role } = principalOf(c);
    const cooking = stage === 'preparing' || stage === 'ready';
    if (!can(role, 'orders.take') && !(cooking && can(role, 'kitchen.status'))) {
      throw new AppError('FORBIDDEN');
    }
    return save(c, (act) => setStage(act, { orderId, stage }));
  });
}

interface PricedRequest {
  readonly channel: Channel;
  readonly lines: readonly (MenuLine | TypedLine)[];
  readonly totalPaise: number;
}

/** Tokens belong to a shared device. An owner on their own computer gets them from the server. */
function deviceOf(c: Ctx): string {
  const principal = principalOf(c);
  if (principal.kind !== 'staff') throw new AppError('DEVICE_REQUIRED');
  return principal.device.id;
}

async function requireCustomer(
  tx: Tx,
  { tenantId }: TenantSession,
  principal: Principal,
  customerId: string | null,
): Promise<void> {
  if (customerId === null) return;
  if (!can(principal.role, 'customers.use')) throw new AppError('FORBIDDEN');
  const [customer] = await getCustomers(tx, tenantId, [customerId]);
  if (customer === undefined || customer.deleted) refuse('customer_not_found');
}

/** `now` is for tests: tokens start again each day in India. */
export function createOrdersDock({
  now = () => new Date(),
}: { readonly now?: () => Date } = {}): DockDefinition {
  return defineDock({
    manifest: ordersManifest,
    registerRoutes(app, deps) {
      registerRoutes(app, deps, now);
      registerPreorderRoutes(app, deps);
    },
    registerPublicRoutes: (app, deps) => registerOrdersPublicRoutes(app, deps),
    registerDinerRoutes: (app, deps) => registerOrdersDinerRoutes(app, deps, now),
    // Old marks of who is looking. Cheap: one indexed delete.
    onTick: ({ tx, session, now: at }) => forgetOldWatchers(tx, session, at),
    offers: ordersOffer(now),
    whenReadOnly: {
      finishes: [
        'POST /tokens/mine',
        'POST /orders/:id/place',
        'POST /orders/:id/lines/:lineId/cancel',
        'POST /orders/:id/cancel',
        'POST /orders/:id/paid',
        'POST /orders/paid',
        'POST /orders/:id/stage',
        'POST /preorders/:id/accept',
      ],
    },
    setup: {
      routes: [],
      async steps({ tx, session }) {
        const practised = and(
          eq(t.orders.tenantId, session.tenantId),
          eq(t.orders.practice, true),
          isNull(t.orders.placeId),
        );
        const [made] = await tx
          .select({ id: t.orders.id })
          .from(t.orders)
          .where(practised)
          .limit(1);
        return [
          {
            screen: 'pad/practice',
            title: 'Send a practice order',
            detail: made === undefined ? 'It is never counted' : 'Sent',
            done: made !== undefined,
            afterApproval: true,
          },
        ];
      },
    },
    async openItems({ session, dataDb }) {
      const open = and(eq(t.orders.tenantId, session.tenantId), isNull(t.orders.closedAt));
      return dataDb.withTenant(session, async (tx) => {
        const rows = await tx
          .select()
          .from(t.orders)
          .where(open)
          .orderBy(desc(t.orders.createdAt), desc(t.orders.id))
          .limit(OPEN_ORDERS_LISTED);
        const [counted] = await tx.select({ total: count() }).from(t.orders).where(open);
        return {
          items: rows.map((row) => ({
            kind: 'order',
            id: row.id,
            label:
              row.placeName ?? (row.practice ? 'Practice order' : (tokenOf(row) ?? 'Held order')),
          })),
          total: counted?.total ?? 0,
        };
      });
    },
  });
}

export const ordersDock = createOrdersDock();
export { ordersEventConsumer } from './events';
export { ordersSyncKinds } from './offline';
