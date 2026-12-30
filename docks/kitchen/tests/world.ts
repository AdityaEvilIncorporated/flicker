import { randomUUID } from 'node:crypto';
import { discoverDockMigrationDirs, type Database } from '@flicker/db';
import { testDatabases, withClient } from '@flicker/db/testing';
import {
  createDockCalls,
  mountDocks,
  oneTransactionAtATime,
  type CallerIdentity,
  type DockState,
} from '@flicker/dock-sdk';
import { standInDock } from '@flicker/dock-sdk/testing';
import {
  kitchenCalls,
  menuCalls,
  ordersCalls,
  printingCalls,
  type CallInput,
  type KitchenSlip,
  type OrderLine,
  type TicketLine,
} from '@flicker/schemas';
import { fakeMenu, fakeOrders, fakePrinting } from '@flicker/schemas/testing';
import { recordActivity } from '@flicker/station/activity';
import { mountExport } from '@flicker/station/export';
import { createTestRestaurants } from '@flicker/station/testing';
import { afterAll, beforeAll, expect } from 'vitest';
import { createKitchenConsumer, createKitchenDock, createKitchenSyncKinds } from '../api/index';
import type { TicketView } from '../api/views';

/** Noon in India. */
export const NOON = new Date('2026-12-28T06:30:00Z');
type PrintInput = CallInput<(typeof printingCalls)['print']>;
const DOCKS = ['kitchen', 'menu', 'orders'] as const;

/** Restaurants with the kitchen switched on, the real routes and database, and pretend other docks. */
export function kitchenWorld() {
  const cluster = testDatabases({ extraDataMigrationDirs: discoverDockMigrationDirs() });
  const clock = { now: NOON };
  const now = () => clock.now;
  const dock = createKitchenDock({ now });
  const consumer = createKitchenConsumer(now);
  const syncKinds = createKitchenSyncKinds(now);
  const [menu, orders, printing] = [fakeMenu(), fakeOrders(), fakePrinting()];
  /** Restaurants with Printing on. Every other one works without it. */
  const printers = new Set<string>();
  const others = [
    standInDock({ id: 'menu', number: 1, contract: menuCalls, calls: menu.calls }),
    standInDock({ id: 'orders', number: 2, contract: ordersCalls, calls: orders.calls }),
    standInDock({ id: 'printing', number: 7, contract: printingCalls, calls: printing.calls }),
  ];
  // Stands for whichever dock asks the kitchen.
  const caller = standInDock({ id: 'qr', number: 8, contract: {}, calls: {} });
  const asking = {
    ...caller,
    manifest: { ...caller.manifest, usesDocks: ['kitchen'] },
  };
  const calls = createDockCalls([dock, ...others, asking]);
  let world: ReturnType<typeof createTestRestaurants>;
  let dataDb: Database;
  beforeAll(() => {
    world = createTestRestaurants(cluster);
    dataDb = oneTransactionAtATime(world.dataDb);
    mountDocks(world.app, [dock, ...others], {
      controlDb: world.databases.control,
      dataDb: world.dataDb,
      resolveSession: world.staff.resolveTenantSession,
      resolveLockedScreen: async (c) => ({
        tenantId: (await world.staff.requireLockedScreen(c)).tenantId,
      }),
    });
    mountExport(world.app, world);
  });
  afterAll(async () => {
    await world.close();
  });

  const superuser = <T extends object>(text: string, values: unknown[] = []) =>
    withClient(
      cluster.url('postgres', 'data'),
      async (c) => (await c.query<T & Record<string, unknown>>(text, values)).rows,
    );
  const setSwitch = (tenantId: string, dockId: string, enabled: boolean, approved = true) =>
    withClient(cluster.url('postgres', 'control'), (c) =>
      c.query(
        `INSERT INTO tenant_docks (tenant_id, dock_id, approved, enabled) VALUES ($1, $2, $3, $4)
         ON CONFLICT (tenant_id, dock_id) DO UPDATE SET approved = $3, enabled = $4`,
        [tenantId, dockId, approved, enabled],
      ),
    );
  let seen = 0;
  const paper = () => {
    const asked = printing.asked.slice(seen).filter((a) => a.call === 'print');
    seen = printing.asked.length;
    return asked.map(({ input }) => {
      const slip = input as PrintInput & { content: KitchenSlip };
      const { mark, place, lines } = slip.content;
      return { ...slip, says: `${mark} ${place.name}: ${lines.map((l) => l.name).join(', ')}` };
    });
  };
  /** Moves the clock on. Every test begins at noon. */
  const wait = (minutes: number) => {
    clock.now = new Date(clock.now.getTime() + minutes * 60_000);
  };

  type Sender = Pick<
    Awaited<ReturnType<ReturnType<typeof createTestRestaurants>['restaurant']>>['owner'],
    'send'
  >;
  /** What one person does in the kitchen. */
  function as(person: Sender) {
    async function call(method: string, path: string, body?: unknown, recordId?: string) {
      const res = await person.send(method, `/api/docks/kitchen${path}`, body, recordId);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      return { status: res.status, headers: res.headers, body: (await res.json()) as any };
    }
    const ok = async (method: string, path: string, body?: unknown) => {
      const res = await call(method, path, body);
      expect(res.status, `${method} ${path} ${JSON.stringify(res.body)}`).toBe(200);
      return res.body;
    };
    const board = async (query = ''): Promise<TicketView[]> =>
      (await ok('GET', `/board${query}`)).tickets;
    const item = async (name: string) => {
      const found = (await board()).flatMap((k) => k.items).filter((i) => i.name === name);
      const [only] = found;
      if (only === undefined || new Set(found.map((f) => f.itemId)).size > 1) {
        throw new Error(`${found.length} items are called ${name}`);
      }
      return only;
    };
    const station = async (name: string, changes: object = {}) => {
      const id = randomUUID();
      const outputs = { screen: true, slip: false, spoken: false };
      await ok('POST', '/stations', { id, name, targetMinutes: 10, ...outputs, ...changes });
      return id;
    };
    const type = async (label: string, names: readonly (string | object)[], more: object = {}) => {
      const id = randomUUID();
      const lines = names.map((n) => typed(typeof n === 'string' ? { name: n } : n));
      await ok('POST', '/tickets', { id, to: { label }, note: null, lines, ...more });
      return { orderId: id, lineIds: lines.map((l) => l.lineId) };
    };
    const move = (to: string, items: readonly { itemId: string; state: string }[], id?: string) =>
      call(
        'POST',
        '/items/move',
        { to, items: items.map((i) => ({ itemId: i.itemId, from: i.state })) },
        id,
      );
    return { call, ok, board, item, station, type, move };
  }

  async function restaurant() {
    const place = await world.restaurant();
    for (const id of DOCKS) await setSwitch(place.tenantId, id, true);
    const cookId = randomUUID();
    const pin = '5938';
    /** Someone with the role `kitchen`, on a device of their own. */
    const cook = async () => {
      const device = place.byEmail();
      for (const res of [
        await place.owner.send('POST', '/api/staff', {
          id: cookId,
          name: 'The cook',
          role: 'kitchen',
          pin,
        }),
        await device.send('POST', '/api/devices', {
          id: randomUUID(),
          name: 'Kitchen',
          outletId: place.outletId,
        }),
        await device.send('POST', '/api/staff-session', { staffId: cookId, pin }),
      ]) {
        expect(res.ok, await res.clone().text()).toBe(true);
      }
      return as(device);
    };
    const session = { tenantId: place.tenantId };
    const printingState = (): DockState => (printers.has(place.tenantId) ? 'on' : 'unapproved');
    /** Switches Printing on, and the main station to slips. */
    const print = async (outputs: object = { screen: true, slip: true }) => {
      printers.add(place.tenantId);
      await setSwitch(place.tenantId, 'printing', true);
      await as(place.owner).ok('PATCH', `/stations/${place.tenantId}`, outputs);
    };
    /** Another dock asks the kitchen, for the restaurant itself unless a caller is given. */
    const ask = (who: CallerIdentity = { kind: 'event' }, state: DockState = 'on') =>
      calls.from('qr', {
        session,
        states: { qr: 'on', kitchen: state, printing: printingState() },
        caller: who,
        db: dataDb,
      })('kitchen', kitchenCalls);
    /** Orders says that something happened to an order. */
    const hear = (
      type: Parameters<(typeof consumer)['handlers']['get']>[0],
      orderId: string,
      { eventId = randomUUID(), mayBegin = true }: { eventId?: string; mayBegin?: boolean } = {},
    ) =>
      dataDb.withTenant(session, async (tx) => {
        const handler = consumer.handlers.get(type);
        if (handler === undefined) throw new Error(`Nobody listens to ${type}`);
        await handler({
          tx,
          session,
          event: { id: eventId, type, recordId: orderId, sentAt: clock.now },
          mayBegin,
          callDock: calls.from('kitchen', {
            session,
            states: {
              kitchen: mayBegin ? 'on' : 'read_only',
              orders: 'on',
              menu: 'on',
              printing: printingState(),
            },
            caller: { kind: 'event' },
            tx,
          }),
        });
      });
    const states = async (orderId: string) => {
      const answer = await ask().readItemStates({ orderIds: [orderId] });
      if (!answer.ok) throw new Error('The kitchen did not answer');
      return Object.fromEntries(
        answer.value.items.map((i) => [i.lineId, i.held ? 'held' : i.state]),
      );
    };
    let offlineDevice: Promise<string> | undefined;
    /**
     * Hands over a record that a device saved without internet, as the base does. Answers `saved`, or
     * what a manager should look at. Held: it throws with the reason.
     */
    const sync = async (
      what: 'ticket.add' | 'items.cook' | 'items.serve' | 'course.start' | 'order.told',
      body: object,
      {
        id = randomUUID(),
        accepted = false,
        mayBegin = true,
        madeAt = clock.now,
      }: { id?: string; accepted?: boolean; mayBegin?: boolean; madeAt?: Date } = {},
    ) => {
      const kind = syncKinds.find((k) => k.kind === `kitchen.${what}`);
      if (kind === undefined) throw new Error(`No such kind: ${what}`);
      const deviceId = await (offlineDevice ??= place.till('waiter', 'Offline').then((d) => d.id));
      const maker = {
        kind: 'staff' as const,
        tenantId: place.tenantId,
        role: 'waiter' as const,
        staffId: place.people.waiter,
        name: 'The waiter',
        sessionId: randomUUID(),
        device: {
          tenantId: place.tenantId,
          id: deviceId,
          outletId: place.outletId,
          name: 'Offline',
          billSeries: 'A',
          idleLockMinutes: 15,
          kitchenScreen: false,
        },
      };
      return dataDb.withTenant(session, async (tx) => {
        const result = await kind.save(
          {
            tx,
            session,
            record: { id, madeAt, deviceId },
            staffId: place.people.waiter,
            accepted,
            mayBegin,
            docks: { kitchen: true, orders: true, menu: true },
            allowedBy: async () => undefined,
            log: (activity) => recordActivity(tx, maker, activity),
            callDock: calls.from('kitchen', {
              session,
              states: {
                kitchen: mayBegin ? 'on' : 'read_only',
                orders: 'on',
                menu: 'on',
                printing: printingState(),
              },
              caller: { kind: 'staff', principal: maker },
              tx,
            }),
          },
          kind.body.parse(body),
        );
        return result?.review ?? 'saved';
      });
    };
    /** Which events the kitchen sent about an order, in order. */
    const sent = async (orderId: string) =>
      (
        await superuser<{ type: string }>(
          `SELECT type FROM events WHERE tenant_id = $1 AND record_id = $2 AND type LIKE 'kitchen.%'
            ORDER BY sent_at, type`,
          [place.tenantId, orderId],
        )
      ).map((e) => e.type.replace('kitchen.order.', ''));
    return { ...place, kitchen: as(place.owner), as, cook, ask, hear, states, sent, sync, print };
  }

  return {
    cluster,
    clock,
    wait,
    dock,
    consumer,
    menu,
    orders,
    printing,
    /** The slips that Printing was asked for since the last time, as `mark label: dishes`. */
    paper,
    restaurant,
    superuser,
    setSwitch,
    get: () => world,
  };
}

/** A line as staff type it. */
export const typed = (changes: object = {}) => ({
  lineId: randomUUID() as string,
  name: 'Masala Dosa',
  amount: { unit: 'piece', count: 1 },
  note: null,
  stationId: null,
  course: null,
  hold: false,
  ...changes,
});

/** A line as another dock sends it. */
export const line = (changes: Partial<TicketLine> = {}): TicketLine => ({
  lineId: randomUUID(),
  itemId: null,
  categoryId: null,
  name: 'Masala Dosa',
  variantName: null,
  choices: [],
  parts: [],
  amount: { unit: 'piece', count: 1 },
  note: null,
  course: null,
  hold: false,
  ...changes,
});

/** The same on an order, with its price. */
export const priced = (changes: Partial<TicketLine> = {}): OrderLine => {
  const { choices, ...rest } = line(changes);
  const count = rest.amount.unit === 'piece' ? rest.amount.count : 1;
  return {
    ...rest,
    choices: choices.map((c) => ({ ...c, unitPaise: 0 })),
    unitPaise: 9_000,
    linePaise: 9_000 * count,
    taxClass: 'gst_5',
  };
};
