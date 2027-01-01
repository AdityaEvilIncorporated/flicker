import type { Tx } from '@flicker/db';
import { data } from '@flicker/db';
import {
  defineDock,
  getAllDockStates,
  type DockDefinition,
  type DockRouteDeps,
} from '@flicker/dock-sdk';
import {
  billingCalls,
  daySpan,
  menuCalls,
  NOT_STORABLE,
  ordersCalls,
  outletPrices,
  recordId,
  storable,
} from '@flicker/schemas';
import { AppError, readJson, type StationEnv } from '@flicker/station';
import { recordActivity } from '@flicker/station/activity';
import { tellScreens } from '@flicker/station/live';
import { getPrincipal, requirePermission, type Principal } from '@flicker/station/staff';
import { and, asc, count, eq, isNull, sql } from 'drizzle-orm';
import type { Context, Hono } from 'hono';
import { z } from 'zod';
import type { Comparison, OutletSales, OutletView } from '../figures';
import { outletsManifest } from '../manifest';

type Ctx = Context<StationEnv>;
const o = data.outlets;
const d = data.devices;
const s = data.staff;

/** Far more than any restaurant here has. It keeps the comparison quick. */
const MAX_OUTLETS = 50;

const id = recordId.toLowerCase();
const name = z.string().trim().min(1).max(60).refine(storable, NOT_STORABLE);
const addBody = z.strictObject({ id, name });
const renameBody = z.strictObject({ name });
const priceBody = z.strictObject({ targetId: id, prices: outletPrices.nullable() });
const leftOutBody = z.strictObject({ itemId: id, leftOut: z.boolean() });
const pushBody = z.strictObject({
  targetId: id,
  was: outletPrices,
  prices: outletPrices,
  replace: z.array(z.strictObject({ outletId: id, own: outletPrices })).max(1000),
});

/** Why nothing was saved. Throwing undoes the transaction. */
class Refused extends Error {
  constructor(readonly refusal: { readonly reason: string } & Readonly<Record<string, unknown>>) {
    super('The change was refused');
  }
}

const principalOf = (c: Ctx): Principal => {
  const principal = getPrincipal(c);
  if (principal === undefined) throw new AppError('UNAUTHORIZED');
  return principal;
};
/** The one outlet somebody belongs to. Undefined: they see all of them. */
const ownOutlet = (principal: Principal): string | undefined =>
  principal.kind === 'staff' && principal.role === 'outlet_manager'
    ? principal.device.outletId
    : undefined;

const nameKey = (text: string) => text.trim().toLowerCase();

function registerRoutes(app: Hono<StationEnv>, deps: DockRouteDeps): void {
  const { dataDb } = deps;
  const maySee = requirePermission('reports.view');
  const mayPrice = requirePermission('outlets.prices');
  const mayPriceAll = requirePermission('menu.manage');
  const mayManage = requirePermission('outlets.manage');

  /** At no outlet, so that all of them can be read. Every query here still names what it may see. */
  const acrossAll = <T>(c: Ctx, work: (tx: Tx, tenantId: string) => Promise<T>): Promise<T> => {
    const { tenantId } = deps.getSession(c);
    return dataDb.withTenant({ tenantId }, (tx) => work(tx, tenantId));
  };
  const answer = async (c: Ctx, work: () => Promise<object>): Promise<Response> => {
    try {
      return c.json(await work());
    } catch (err) {
      if (err instanceof Refused) return c.json({ refusal: err.refusal }, 409);
      throw err;
    }
  };
  const changeIdOf = (c: Ctx): string => {
    const changeId = c.get('recordId');
    if (changeId === undefined) throw new AppError('RECORD_ID_REQUIRED');
    return changeId.toLowerCase();
  };

  // The outlets

  async function listOutlets(tx: Tx, tenantId: string, own?: string): Promise<OutletView[]> {
    const rows = await tx
      .select()
      .from(o)
      .where(and(eq(o.tenantId, tenantId), own === undefined ? undefined : eq(o.id, own)))
      .orderBy(asc(o.createdAt), asc(o.id));
    const devices = await tx
      .select({ outletId: d.outletId, total: count() })
      .from(d)
      .where(and(eq(d.tenantId, tenantId), isNull(d.revokedAt)))
      .groupBy(d.outletId);
    const people = await tx
      .select({ outletId: s.outletId, total: count() })
      .from(s)
      .where(and(eq(s.tenantId, tenantId), s.active))
      .groupBy(s.outletId);
    const of = (list: readonly { outletId: string | null; total: number }[], outletId: string) =>
      list.find((x) => x.outletId === outletId)?.total ?? 0;
    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      openedAt: row.createdAt.toISOString(),
      closedAt: row.closedAt?.toISOString() ?? null,
      devices: of(devices, row.id),
      people: of(people, row.id),
    }));
  }

  /** Whoever changes outlets takes turns, so that a name is never there twice and one stays open. */
  async function lockOutlets(tx: Tx, tenantId: string): Promise<OutletView[]> {
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(hashtextextended(${`outlets:${tenantId}`}, 0))`,
    );
    return listOutlets(tx, tenantId);
  }
  function checkName(outlets: readonly OutletView[], wanted: string, except?: string): void {
    const taken = outlets.some(
      (x) => x.id !== except && x.closedAt === null && nameKey(x.name) === nameKey(wanted),
    );
    if (taken) throw new Refused({ reason: 'name_taken' });
  }
  const findOutlet = (outlets: readonly OutletView[], outletId: string): OutletView => {
    const found = outlets.find((x) => x.id === outletId);
    if (found === undefined) throw new AppError('NOT_FOUND');
    return found;
  };
  const isOutlet = (tenantId: string, outletId: string) =>
    and(eq(o.tenantId, tenantId), eq(o.id, outletId));

  app.get('/', maySee, async (c) => {
    const own = ownOutlet(principalOf(c));
    return c.json({ outlets: await acrossAll(c, (tx, t) => listOutlets(tx, t, own)) });
  });

  app.post('/', mayManage, async (c) => {
    const [body, principal] = [await readJson(c, addBody), principalOf(c)];
    return answer(c, () =>
      acrossAll(c, async (tx, tenantId) => {
        const outlets = await lockOutlets(tx, tenantId);
        // Sent again: it is there already.
        if (outlets.some((x) => x.id === body.id)) return { outlets };
        checkName(outlets, body.name);
        if (outlets.length >= MAX_OUTLETS)
          throw new Refused({ reason: 'too_many', most: MAX_OUTLETS });
        await tx.insert(o).values({ tenantId, ...body });
        await recordActivity(tx, principal, { action: 'outlets.added', recordId: body.id });
        tellScreens({ tenantId }, outletsManifest, body.id);
        return { outlets: await listOutlets(tx, tenantId) };
      }),
    );
  });

  app.patch('/:id', mayManage, async (c) => {
    const [outletId, body, principal] = [
      id.parse(c.req.param('id')),
      await readJson(c, renameBody),
      principalOf(c),
    ];
    return answer(c, () =>
      acrossAll(c, async (tx, tenantId) => {
        const outlets = await lockOutlets(tx, tenantId);
        const was = findOutlet(outlets, outletId);
        if (was.name === body.name) return { outlets };
        checkName(outlets, body.name, outletId);
        await tx
          .update(o)
          .set({ name: body.name, updatedAt: sql`now()` })
          .where(isOutlet(tenantId, outletId));
        await recordActivity(tx, principal, {
          ...{ action: 'outlets.renamed', recordId: outletId },
        });
        tellScreens({ tenantId }, outletsManifest, outletId);
        return { outlets: await listOutlets(tx, tenantId) };
      }),
    );
  });

  async function requireNothingOpen(c: Ctx, outletId: string): Promise<void> {
    const open = await deps.readOpenWork(c, outletId);
    if (open.length === 0) return;
    throw new Refused({
      reason: 'still_open',
      open: open.map(({ dockId, name: dock, items, total }) => ({
        ...{ dockId, name: dock, total },
        items: items.slice(0, 5).map(({ label }) => label),
      })),
    });
  }

  /**
   * Nothing is deleted: its bills and its past stay readable. Its printed codes stop working. Only
   * once its devices are removed, because one that is offline may still hold orders and payments.
   */
  app.post('/:id/close', mayManage, async (c) => {
    const [outletId, principal] = [id.parse(c.req.param('id')), principalOf(c)];
    return answer(c, async () => {
      await acrossAll(c, async (tx, tenantId) => {
        findOutlet(await listOutlets(tx, tenantId), outletId);
      });
      await requireNothingOpen(c, outletId);
      const close = (closedAt: Date | null, log: 'outlets.closed' | undefined) =>
        acrossAll(c, async (tx, tenantId) => {
          const outlets = await lockOutlets(tx, tenantId);
          const outlet = findOutlet(outlets, outletId);
          if (closedAt !== null) {
            if (outlet.closedAt !== null) return { outlets, closed: false };
            if (outlets.filter((x) => x.closedAt === null).length === 1) {
              throw new Refused({ reason: 'last_open' });
            }
            const there = await tx
              .select({ name: d.name })
              .from(d)
              .where(and(eq(d.tenantId, tenantId), eq(d.outletId, outletId), isNull(d.revokedAt)))
              .orderBy(asc(d.name));
            if (there.length > 0) {
              throw new Refused({ reason: 'devices_there', devices: there.map((x) => x.name) });
            }
          }
          await tx
            .update(o)
            .set({ closedAt, updatedAt: sql`now()` })
            .where(isOutlet(tenantId, outletId));
          if (log !== undefined)
            await recordActivity(tx, principal, { action: log, recordId: outletId });
          tellScreens({ tenantId }, outletsManifest, outletId);
          return { outlets: await listOutlets(tx, tenantId), closed: true };
        });
      const { outlets, closed } = await close(new Date(), 'outlets.closed');
      try {
        // A guest may have ordered between the look and the closing.
        if (closed) await requireNothingOpen(c, outletId);
      } catch (err) {
        await close(null, undefined);
        throw err;
      }
      return { outlets };
    });
  });

  app.post('/:id/reopen', mayManage, async (c) => {
    const [outletId, principal] = [id.parse(c.req.param('id')), principalOf(c)];
    return answer(c, () =>
      acrossAll(c, async (tx, tenantId) => {
        const outlets = await lockOutlets(tx, tenantId);
        const outlet = findOutlet(outlets, outletId);
        if (outlet.closedAt === null) return { outlets };
        checkName(outlets, outlet.name, outletId);
        await tx
          .update(o)
          .set({ closedAt: null, updatedAt: sql`now()` })
          .where(isOutlet(tenantId, outletId));
        await recordActivity(tx, principal, { action: 'outlets.reopened', recordId: outletId });
        tellScreens({ tenantId }, outletsManifest, outletId);
        return { outlets: await listOutlets(tx, tenantId) };
      }),
    );
  });

  // Comparing

  /** Each outlet is added up by the docks that have the records, in a transaction at that outlet. */
  app.get('/compare', maySee, async (c) => {
    const { fromDay, toDay } = c.req.query();
    const span = daySpan.safeParse({ fromDay, toDay });
    if (!span.success) throw new AppError('VALIDATION_FAILED');
    const own = ownOutlet(principalOf(c));
    const all = await acrossAll(c, (tx, t) => listOutlets(tx, t, own));
    const { tenantId } = deps.getSession(c);
    const states = getAllDockStates(c);
    const works = (dockId: string) => states[dockId] === 'on' || states[dockId] === 'read_only';
    const found = [];
    for (const { id: outletId, name: outletName, closedAt } of all) {
      const sums = await dataDb.withTenant({ tenantId, outletId }, async (tx) => {
        const billed = await deps.callDock(c, 'billing', billingCalls, tx).sumBillDays(span.data);
        const ordered = await deps.callDock(c, 'orders', ordersCalls, tx).sumOrderDays(span.data);
        return {
          bills: billed.ok ? billed.value.rows : [],
          orders: ordered.ok ? ordered.value.rows : [],
        };
      });
      found.push({ outletId, name: outletName, closed: closedAt !== null, ...sums });
    }
    // A feature that is off still tells of days when it was on.
    const bills = works('billing') || found.some((x) => x.bills.length > 0);
    const orders = works('orders') || found.some((x) => x.orders.length > 0);
    const outlets = found.flatMap((x): OutletSales[] => {
      if (x.closed && x.bills.length + x.orders.length === 0) return [];
      const { outletId, name: outletName, closed } = x;
      return [
        {
          ...{ outletId, name: outletName, closed },
          salesPaise: bills
            ? x.bills.reduce((sum, row) => sum + row.totalPaise, 0)
            : x.orders.reduce((sum, row) => sum + row.amountPaise, 0),
          orders: orders ? x.orders.reduce((sum, row) => sum + row.orders, 0) : null,
          bills: bills ? x.bills.reduce((sum, row) => sum + row.bills, 0) : null,
        },
      ];
    });
    const source = bills ? 'bills' : orders ? 'orders' : null;
    return c.json({ ...span.data, source, outlets } satisfies Comparison);
  });

  // Prices

  /** A transaction at this outlet, for somebody who may work there. */
  async function atOutlet<T>(c: Ctx, work: (tx: Tx) => Promise<T>): Promise<T> {
    const outletId = id.parse(c.req.param('id'));
    const own = ownOutlet(principalOf(c));
    if (own !== undefined && own !== outletId) throw new AppError('FORBIDDEN');
    const { tenantId } = deps.getSession(c);
    return dataDb.withTenant({ tenantId, outletId }, async (tx) => {
      const [outlet] = await tx
        .select({ closedAt: o.closedAt })
        .from(o)
        .where(isOutlet(tenantId, outletId));
      if (outlet === undefined) throw new AppError('NOT_FOUND');
      if (outlet.closedAt !== null && c.req.method !== 'GET') throw new AppError('CONFLICT');
      return work(tx);
    });
  }
  /** What Menu answered. Its refusals are ours. */
  function accept<T>(
    reply:
      | { readonly ok: true; readonly value: T }
      | { readonly ok: false; readonly refusal: { readonly reason: string } },
  ): T {
    if (reply.ok) return reply.value;
    if (reply.refusal.reason === 'not_allowed') throw new AppError('FORBIDDEN');
    throw new Refused(reply.refusal);
  }

  app.get('/:id/menu', mayPrice, (c) =>
    answer(c, () =>
      atOutlet(c, async (tx) =>
        accept(await deps.callDock(c, 'menu', menuCalls, tx).readOutletMenu({})),
      ),
    ),
  );
  app.post('/:id/price', mayPrice, async (c) => {
    const body = { ...(await readJson(c, priceBody)), changeId: changeIdOf(c) };
    return answer(c, () =>
      atOutlet(c, async (tx) =>
        accept(await deps.callDock(c, 'menu', menuCalls, tx).setOutletPrice(body)),
      ),
    );
  });
  app.post('/:id/left-out', mayPrice, async (c) => {
    const body = { ...(await readJson(c, leftOutBody)), changeId: changeIdOf(c) };
    return answer(c, () =>
      atOutlet(c, async (tx) =>
        accept(await deps.callDock(c, 'menu', menuCalls, tx).setLeftOut(body)),
      ),
    );
  });

  /** Before a price goes to all outlets: who follows it, and who has their own. */
  app.get('/prices/:targetId', mayPriceAll, async (c) => {
    const targetId = id.parse(c.req.param('targetId'));
    return answer(c, () =>
      acrossAll(c, async (tx, tenantId) => {
        const { outlets: priced, ...rest } = accept(
          await deps.callDock(c, 'menu', menuCalls, tx).readOwnPrices({ targetId }),
        );
        const own = new Map(priced.map((x) => [x.outletId, x.own]));
        const outlets = (await listOutlets(tx, tenantId)).filter((x) => x.closedAt === null);
        return {
          ...rest,
          outlets: outlets.map((x) => ({
            outletId: x.id,
            name: x.name,
            own: own.get(x.id) ?? null,
          })),
        };
      }),
    );
  });
  app.post('/prices', mayPriceAll, async (c) => {
    const body = { ...(await readJson(c, pushBody)), changeId: changeIdOf(c) };
    return answer(c, () =>
      acrossAll(c, async (tx) =>
        accept(await deps.callDock(c, 'menu', menuCalls, tx).pushPrice(body)),
      ),
    );
  });
}

export const outletsDock: DockDefinition = defineDock({
  manifest: outletsManifest,
  acrossOutlets: true,
  registerRoutes,
  // An outlet is not work to finish: it goes on while this is off.
  openItems: () => Promise.resolve({ items: [], total: 0 }),
});
