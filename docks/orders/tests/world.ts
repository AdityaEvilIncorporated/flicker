import { randomUUID } from 'node:crypto';
import { recordActivity } from '@flicker/station/activity';
import { discoverDockMigrationDirs, type TenantSession, type Tx } from '@flicker/db';
import { testDatabases, withClient } from '@flicker/db/testing';
import {
  createDockCalls,
  defineDock,
  mountDocks,
  oneTransactionAtATime,
  type CallerIdentity,
  type DockDefinition,
  type DockState,
} from '@flicker/dock-sdk';
import { standInDock } from '@flicker/dock-sdk/testing';
import {
  kitchenCalls,
  menuCalls,
  ordersCalls,
  qrCalls,
  tablesCalls,
  type Callable,
  type ChosenItem,
  type DockCallSet,
  type OrderLine,
} from '@flicker/schemas';
import { fakeKitchen, fakeMenu, fakeQr, fakeTables } from '@flicker/schemas/testing';
import { mountCustomers } from '@flicker/station/customers';
import { mountExport } from '@flicker/station/export';
import { createDinerService } from '@flicker/station/public';
import type { StaffPrincipal } from '@flicker/station/staff';
import { createTestRestaurants } from '@flicker/station/testing';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, expect } from 'vitest';
import { createOrdersDock, ordersEventConsumer, ordersSyncKinds } from '../api/index';
import type { StaffView } from '../api/store';

/** A Monday, 12 noon in India. */
export const NOON = new Date('2026-12-28T06:30:00Z');
export const TODAY = '2026-12-28';

const ON = { approved: true, enabled: true };
type Flags = typeof ON;

/** Restaurants with Orders switched on, on the real routes and database, beside pretend docks. */
export function ordersWorld(realDocks: { readonly tables?: DockDefinition } = {}) {
  const cluster = testDatabases({ extraDataMigrationDirs: discoverDockMigrationDirs() });
  const clock = { now: NOON };
  const dock = createOrdersDock({ now: () => clock.now });
  const pretend = () => ({
    menu: fakeMenu(),
    tables: fakeTables(),
    kitchen: fakeKitchen(),
    qr: fakeQr(),
  });
  let fakes = pretend();
  /** Always the pretend dock of the test that runs now. */
  const calls = <S extends DockCallSet>(contract: S, id: keyof typeof fakes) =>
    Object.fromEntries(
      Object.keys(contract).map((name) => [
        name,
        (input: never) => (fakes[id].calls as Record<string, (i: never) => unknown>)[name]?.(input),
      ]),
    ) as Callable<S>;
  /** Stands for any dock that asks Orders. */
  const asker = defineDock({
    manifest: {
      id: 'asker',
      number: 901,
      name: 'Asker',
      screens: [],
      tables: [],
      capabilities: { provides: [], requires: [] },
      requiresDocks: [],
      usesDocks: ['orders'],
      events: { sends: [], consumes: [] },
      settings: {},
      setupQuestions: [],
      offline: { mode: 'none', qrSupported: false },
      behaviour: { alone: 'Asks.', whenOff: 'Does not ask.' },
    },
    registerRoutes: () => undefined,
    openItems: async () => [],
  });
  const docks = [
    dock,
    asker,
    standInDock({ id: 'menu', number: 1, contract: menuCalls, calls: calls(menuCalls, 'menu') }),
    realDocks.tables ??
      standInDock({
        id: 'tables',
        number: 5,
        contract: tablesCalls,
        calls: calls(tablesCalls, 'tables'),
      }),
    standInDock({
      id: 'kitchen',
      number: 6,
      contract: kitchenCalls,
      calls: calls(kitchenCalls, 'kitchen'),
    }),
    standInDock({ id: 'qr', number: 8, contract: qrCalls, calls: calls(qrCalls, 'qr') }),
  ];
  const linked = createDockCalls(docks);
  const allOn = Object.fromEntries(docks.map((d) => [d.manifest.id, 'on' as DockState]));

  let world: ReturnType<typeof createTestRestaurants>;
  /** As docks get it from the base. */
  let db: ReturnType<typeof oneTransactionAtATime>;
  beforeAll(() => {
    world = createTestRestaurants(cluster);
    db = oneTransactionAtATime(world.dataDb);
    const diners = createDinerService({
      databases: world.databases,
      secret: 'a-made-up-secret-for-tests-of-diner-visits',
    });
    diners.mount(world.app, {
      async openDocks(session) {
        const res = await world.databases.control.withTenant(session, (tx) =>
          tx.execute<{ dock_id: string }>(
            sql`SELECT dock_id FROM tenant_docks WHERE tenant_id = ${session.tenantId}::uuid AND approved AND enabled`,
          ),
        );
        return res.rows.map((r) => r.dock_id);
      },
    });
    mountDocks(world.app, docks, {
      diners,
      controlDb: world.databases.control,
      dataDb: world.dataDb,
      resolveSession: world.staff.resolveTenantSession,
    });
    mountCustomers(world.app, world);
    mountExport(world.app, world);
  });
  beforeEach(() => {
    fakes = pretend();
    clock.now = NOON;
  });
  afterAll(async () => {
    await world.close();
  });

  const superuser = <T extends object>(text: string, values: unknown[] = []) =>
    withClient(
      cluster.url('postgres', 'data'),
      async (c) => (await c.query<T & Record<string, unknown>>(text, values)).rows,
    );
  const setSwitch = (tenantId: string, dockId: string, flags: Flags) =>
    withClient(cluster.url('postgres', 'control'), (c) =>
      c.query(
        `INSERT INTO tenant_docks (tenant_id, dock_id, approved, enabled)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (tenant_id, dock_id) DO UPDATE SET approved = $3, enabled = $4`,
        [tenantId, dockId, flags.approved, flags.enabled],
      ),
    );

  type Sender = Awaited<
    ReturnType<ReturnType<typeof createTestRestaurants>['restaurant']>
  >['owner'];

  /** What one person does with orders. */
  function as(person: Sender) {
    const call = async (method: string, path: string, body?: unknown, recordId?: string) => {
      const res = await person.send(method, `/api/docks/orders${path}`, body, recordId);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const json = (await res.json()) as any;
      return { status: res.status, headers: res.headers, body: json };
    };
    const ok = async (path: string, body: object, recordId?: string): Promise<StaffView> => {
      const res = await call('POST', path, body, recordId);
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      return res.body.order;
    };
    const refused = async (path: string, body: object, recordId?: string) => {
      const res = await call('POST', path, body, recordId);
      expect(res.status, JSON.stringify(res.body)).toBe(409);
      return res.body.refusal;
    };
    const token = async () => {
      const res = await call('POST', '/tokens/mine', {});
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      const { day, letter, next } = res.body;
      return { day, letter, number: next };
    };
    return {
      call,
      ok,
      refused,
      token,
      /** Takes an order, with this device's next token unless it says otherwise. */
      take: async (changes: object = {}) =>
        ok('/orders', orderInput({ token: await token(), ...changes })),
      pay: (order: StaffView) =>
        ok(`/orders/${order.orderId}/paid`, { totalPaise: order.totalPaise }),
      step: (order: StaffView, stage: string) => ok(`/orders/${order.orderId}/stage`, { stage }),
      add: (order: StaffView, lines: object[], totalPaise: number, recordId?: string) =>
        ok(`/orders/${order.orderId}/lines`, { lines, totalPaise }, recordId),
      read: async (id: string): Promise<StaffView> => {
        const res = await call('GET', `/orders/${id}`);
        expect(res.status, JSON.stringify(res.body)).toBe(200);
        return res.body.order;
      },
      send: person.send,
    };
  }

  async function restaurant(others: readonly string[] = []) {
    const place = await world.restaurant();
    const { tenantId } = place;
    const on = new Set(['orders', 'asker', ...others]);
    for (const id of on) await setSwitch(tenantId, id, ON);
    const session: TenantSession = { tenantId };
    const cashierId = randomUUID();
    const added = await place.owner.send('POST', '/api/staff', {
      id: cashierId,
      name: 'The cashier',
      role: 'cashier',
      pin: '8264',
    });
    expect(added.ok).toBe(true);
    const till = async (role: 'owner' | 'manager' | 'waiter' = 'waiter', name?: string) => {
      const device = await place.till(role, name);
      return { ...as(device), deviceId: device.id };
    };
    /** Someone else's PIN on this till. */
    const signIn = async (at: { send: Sender['send'] }, staffId: string, pin: string) => {
      const res = await at.send('POST', '/api/staff-session', { staffId, pin });
      expect(res.status).toBeLessThan(300);
    };
    const approve = async (
      at: { send: Sender['send'] },
      recordId: string,
      amountPaise: number,
    ): Promise<string> => {
      const id = randomUUID();
      const res = await at.send('POST', '/api/approvals', {
        id,
        staffId: place.people.manager,
        pin: world.pins.manager,
        action: 'orders.cancel_accepted',
        recordId,
        amountPaise,
      });
      expect(res.status).toBe(201);
      return id;
    };
    const events = async (recordId: string) =>
      (
        await superuser<{ type: string }>(
          `SELECT type FROM events WHERE tenant_id = $1 AND record_id = $2 ORDER BY sent_at, id`,
          [tenantId, recordId],
        )
      ).map((e) => e.type.replace('orders.order.', ''));
    /** Asks Orders as another dock would. */
    const ask = (
      caller: CallerIdentity = { kind: 'event' },
      {
        states = {},
        tx,
        from = 'asker',
      }: { states?: Record<string, DockState>; tx?: Tx; from?: string } = {},
    ) =>
      linked.from(from, {
        session,
        states: { ...allOn, ...states },
        caller,
        db,
        ...(tx !== undefined ? { tx } : {}),
      })('orders', ordersCalls);
    /** Delivers a message from another dock, as the base does. */
    const hear = (
      type: string,
      recordId: string,
      eventId: string = randomUUID(),
      sentAt: Date = clock.now,
    ) =>
      db.withTenant(session, async (tx) => {
        const handler = ordersEventConsumer.handlers.get(type);
        if (handler === undefined) throw new Error(`Nobody listens to ${type}`);
        await handler({
          tx,
          session,
          event: { id: eventId, type, recordId, sentAt },
          mayBegin: true,
          callDock: linked.from('orders', {
            session,
            states: allOn,
            caller: { kind: 'event' },
            tx,
          }),
        });
      });
    /** Hands over a record that a device saved without internet. */
    const sync = (
      kind: string,
      deviceId: string,
      body: object,
      {
        id = randomUUID(),
        accepted = false,
        madeAt = clock.now,
        by = 'waiter',
        pin = false,
        off = [],
        tables = 'on',
      }: {
        id?: ReturnType<typeof randomUUID>;
        accepted?: boolean;
        madeAt?: Date;
        /** Who made it. */
        by?: 'waiter' | 'manager';
        /** A manager's PIN came with it. */
        pin?: boolean;
        /** Docks of this restaurant that are switched off. */
        off?: readonly string[];
        /** Whether Tables can still be asked. */
        tables?: DockState;
      } = {},
    ) =>
      db.withTenant(session, async (tx) => {
        const found = ordersSyncKinds.find((k) => k.kind === `orders.order.${kind}`);
        if (found === undefined) throw new Error(`No such kind: ${kind}`);
        const maker: StaffPrincipal = {
          kind: 'staff',
          tenantId,
          role: by,
          staffId: place.people[by],
          name: 'The waiter',
          sessionId: randomUUID(),
          device: { id: deviceId } as StaffPrincipal['device'],
        };
        const result = await found.save(
          {
            tx,
            session,
            record: { id, madeAt, deviceId },
            staffId: place.people[by],
            accepted,
            mayBegin: true,
            docks: Object.fromEntries(
              docks.map((d) => d.manifest.id).map((d) => [d, on.has(d) && !off.includes(d)]),
            ),
            // As the base does it: the maker, the PIN that came with it, or who accepted it.
            allowedBy: async () =>
              by === 'manager' || pin || accepted ? place.people.manager : undefined,
            log: (activity) => recordActivity(tx, maker, activity),
            callDock: linked.from('orders', {
              session,
              states: { ...allOn, tables },
              caller: {
                kind: 'staff',
                principal: maker,
              },
              tx,
            }),
          },
          found.body.parse(body),
        );
        return result?.review ?? 'saved';
      });
    const setting = (chosen: object) =>
      superuser(
        `INSERT INTO dock_settings (tenant_id, dock_id, chosen) VALUES ($1, 'orders', $2)`,
        [tenantId, JSON.stringify(chosen)],
      );
    return {
      ...place,
      session,
      cashierId,
      orders: as(place.owner),
      as,
      till,
      signIn,
      approve,
      events,
      ask,
      hear,
      sync,
      setting,
      turn: (dockId: string, enabled: boolean) =>
        setSwitch(tenantId, dockId, { approved: true, enabled }),
    };
  }

  return {
    cluster,
    clock,
    dock,
    docks,
    restaurant,
    superuser,
    setSwitch,
    get: () => world,
    db: () => db,
    fakes: () => fakes,
  };
}

/** Rs 50 for one, typed by staff, or what is different about this line. */
export const typed = (name: string, unitPaise = 5_000, changes: object = {}) => ({
  lineId: randomUUID(),
  typed: { name, unitPaise, taxClass: null },
  amount: { unit: 'piece', count: 1 },
  note: null,
  ...changes,
});

/** Something from the pretend menu. */
export const chosen = (itemId: string, changes: Partial<ChosenItem> & object = {}) => ({
  lineId: randomUUID(),
  itemId,
  variantId: null,
  choices: [],
  amount: { unit: 'piece' as const, count: 1 },
  note: null,
  ...changes,
});

/** One typed tea, eaten here, no table. */
export const orderInput = (changes: object = {}) => ({
  id: randomUUID(),
  channel: 'dine_in',
  note: null,
  lines: [typed('Tea')],
  totalPaise: 5_000,
  ...changes,
});

/** A priced line, as other docks and offline devices send it. */
export const orderLine = (changes: Partial<OrderLine> = {}): OrderLine => ({
  lineId: randomUUID(),
  itemId: null,
  categoryId: null,
  name: 'Tea',
  variantName: null,
  choices: [],
  parts: [],
  amount: { unit: 'piece', count: 1 },
  unitPaise: 5_000,
  linePaise: 5_000,
  taxClass: 'gst_5',
  note: null,
  course: null,
  hold: false,
  ...changes,
});
