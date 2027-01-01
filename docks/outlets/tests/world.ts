import { randomUUID } from 'node:crypto';
import { data, discoverDockMigrationDirs, type Tx } from '@flicker/db';
import { testDatabases, withClient } from '@flicker/db/testing';
import { answerCalls, defineDock, mountDocks, type DockDefinition } from '@flicker/dock-sdk';
import { billingCalls, menuCalls, ordersCalls } from '@flicker/schemas';
import { fakeMenu } from '@flicker/schemas/testing';
import { mountExport } from '@flicker/station/export';
import { createTestRestaurants } from '@flicker/station/testing';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, expect } from 'vitest';
import type { OutletView } from '../figures';
import { outletsDock } from '../api/index';

export interface Day {
  readonly day: string;
  readonly bills?: number;
  readonly totalPaise?: number;
  readonly orders?: number;
  readonly amountPaise?: number;
}

const pretend = (id: string, number: number, more: Partial<DockDefinition>): DockDefinition =>
  defineDock({
    manifest: {
      ...{ id, number, name: id, screens: [], tables: [] },
      ...{ capabilities: { provides: [], requires: [] }, requiresDocks: [], usesDocks: [] },
      ...{ events: { sends: [], consumes: [] }, settings: {}, setupQuestions: [] },
      offline: { mode: 'none', qrSupported: false },
      behaviour: { alone: 'Pretends.', whenOff: 'Pretends nothing.' },
    },
    registerRoutes: () => undefined,
    openItems: async () => [],
    ...more,
  });

/** The dock with pretend neighbours, who say at which outlet they were asked. */
export function outletsWorld() {
  const cluster = testDatabases({ extraDataMigrationDirs: discoverDockMigrationDirs() });
  /** What was sold at an outlet, and what is open there. */
  const days = new Map<string, readonly Day[]>();
  const open = new Map<string, string[]>();
  const menu = fakeMenu();
  const whereIs = async (tx: Tx) =>
    (await tx.execute<{ id: string | null }>(sql`SELECT app.outlet_id() AS id`)).rows[0]?.id ?? '';
  const not = () => Promise.reject(new Error('Nobody asks this here'));
  const silent = (calls: Record<string, { readonly callers: readonly string[] }>) =>
    Object.fromEntries(
      Object.entries(calls).map(([name, { callers }]) => [
        name,
        { ...(callers.includes('staff') && { staff: 'any_role' }), answer: not },
      ]),
    );
  const docks = [
    pretend('menu', 9001, {
      offers: answerCalls(menuCalls)({
        ...silent(menuCalls),
        readOutletMenu: {
          staff: 'outlets.prices',
          answer: (_: unknown, input: never) => menu.calls.readOutletMenu(input),
        },
        setOutletPrice: {
          staff: 'outlets.prices',
          answer: (_: unknown, input: never) => menu.calls.setOutletPrice(input),
        },
        setLeftOut: {
          staff: 'outlets.prices',
          answer: (_: unknown, input: never) => menu.calls.setLeftOut(input),
        },
        readOwnPrices: {
          staff: 'menu.manage',
          answer: (_: unknown, input: never) => menu.calls.readOwnPrices(input),
        },
        pushPrice: {
          staff: 'menu.manage',
          answer: (_: unknown, input: never) => menu.calls.pushPrice(input),
        },
      } as never),
    }),
    pretend('orders', 9002, {
      openItems: async ({ session }) => {
        const items = (open.get(session.outletId ?? '') ?? []).map((label) => ({
          ...{ kind: 'order', id: label, label },
        }));
        return { items, total: items.length };
      },
      offers: answerCalls(ordersCalls)({
        ...silent(ordersCalls),
        sumOrderDays: {
          staff: 'reports.view',
          answer: async ({ tx }: never, span: { fromDay: string; toDay: string }) => ({
            ok: true,
            value: {
              rows: (days.get(await whereIs(tx)) ?? [])
                .filter(
                  (x) => x.day >= span.fromDay && x.day <= span.toDay && x.orders !== undefined,
                )
                .map((x) => ({
                  ...{ day: x.day, channel: 'dine_in', orders: x.orders },
                  amountPaise: x.amountPaise ?? 0,
                })),
            },
          }),
        },
      } as never),
    }),
    pretend('billing', 9003, {
      offers: answerCalls(billingCalls)({
        ...silent(billingCalls),
        sumBillDays: {
          staff: 'reports.view',
          answer: async ({ tx }: never, span: { fromDay: string; toDay: string }) => ({
            ok: true,
            value: {
              rows: (days.get(await whereIs(tx)) ?? [])
                .filter(
                  (x) => x.day >= span.fromDay && x.day <= span.toDay && x.bills !== undefined,
                )
                .map((x) => ({
                  ...{ day: x.day, bills: x.bills, taxablePaise: x.totalPaise },
                  ...{ cgstPaise: 0, sgstPaise: 0, vatPaise: 0, roundOffPaise: 0 },
                  ...{ totalPaise: x.totalPaise, discountPaise: 0, serviceChargePaise: 0 },
                  ...{ refundedPaise: 0, chargeOffPaise: 0 },
                })),
            },
          }),
        },
      } as never),
    }),
    outletsDock,
  ];

  let world: ReturnType<typeof createTestRestaurants>;
  beforeAll(() => {
    world = createTestRestaurants(cluster);
    mountDocks(world.app, docks, {
      controlDb: world.databases.control,
      dataDb: world.dataDb,
      resolveSession: world.staff.resolveTenantSession,
    });
    mountExport(world.app, world);
  });
  afterAll(async () => {
    await world.close();
  });

  const setSwitch = (
    tenantId: string,
    dockId: string,
    flags: { approved: boolean; enabled: boolean },
  ) =>
    withClient(cluster.url('postgres', 'control'), (c) =>
      c.query(
        `INSERT INTO tenant_docks (tenant_id, dock_id, approved, enabled) VALUES ($1, $2, $3, $4)
         ON CONFLICT (tenant_id, dock_id) DO UPDATE SET approved = $3, enabled = $4`,
        [tenantId, dockId, flags.approved, flags.enabled],
      ),
    );

  type Sender = Pick<
    Awaited<ReturnType<ReturnType<typeof createTestRestaurants>['restaurant']>>['owner'],
    'send'
  >;
  /** What one person does with the outlets. */
  function as(person: Sender) {
    const call = async (method: string, path: string, body?: unknown, recordId?: string) => {
      const res = await person.send(method, `/api/docks/outlets${path}`, body, recordId);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      return { status: res.status, body: (await res.json()) as any };
    };
    const ok = async (method: string, path: string, body?: unknown) => {
      const res = await call(method, path, body);
      expect(res.status, `${method} ${path} ${JSON.stringify(res.body)}`).toBe(200);
      return res.body;
    };
    const refused = async (method: string, path: string, body?: unknown) => {
      const res = await call(method, path, body ?? (method === 'GET' ? undefined : {}));
      expect(res.status, JSON.stringify(res.body)).toBe(409);
      return res.body.refusal;
    };
    const list = async (): Promise<OutletView[]> => (await ok('GET', '')).outlets;
    return { ...person, call, ok, refused, list };
  }

  async function restaurant(on: readonly string[] = ['menu', 'orders', 'billing']) {
    const place = await world.restaurant();
    for (const id of ['outlets', ...on]) {
      await setSwitch(place.tenantId, id, { approved: true, enabled: true });
    }
    const removeDevices = () =>
      world.dataDb.withTenant({ tenantId: place.tenantId }, async (tx) => {
        await tx.update(data.devices).set({ revokedAt: new Date() });
      });
    return { ...place, boss: as(place.owner), as, removeDevices };
  }
  return {
    cluster,
    days,
    open,
    menu,
    restaurant,
    setSwitch,
    get: () => world,
    newId: () => randomUUID(),
  };
}
