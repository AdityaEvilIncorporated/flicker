import { randomUUID } from 'node:crypto';
import { discoverDockMigrationDirs } from '@flicker/db';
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
  type DockCallSet,
} from '@flicker/schemas';
import { fakeKitchen, fakeMenu, fakeOrders, fakeTables } from '@flicker/schemas/testing';
import { mountExport } from '@flicker/station/export';
import { createDinerService } from '@flicker/station/public';
import type { StaffPrincipal } from '@flicker/station/staff';
import { createTestRestaurants } from '@flicker/station/testing';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, expect } from 'vitest';
import { createQrDock, createQrEventConsumer, qrSyncKinds } from '../api/index';

const ORIGIN = 'https://app.flicker.example.com';
const SECRET = 'unit-test-placeholder-only-value-not-real';
const EXTRA_PINS = { cashier: '4826', waiter2: '3915', kitchen: '5042' } as const;

export const callerDock = defineDock({
  manifest: {
    id: 'caller',
    number: 9997,
    name: 'Caller',
    screens: [],
    tables: [],
    capabilities: { provides: [], requires: [] },
    requiresDocks: [],
    usesDocks: ['qr'],
    events: { sends: [], consumes: [] },
    settings: {},
    setupQuestions: [],
    offline: { mode: 'none', qrSupported: false },
    behaviour: { alone: 'Calls QR in tests.', whenOff: 'Stops.' },
  },
  registerRoutes: () => undefined,
  openItems: async () => [],
});

export function qrWorld(
  options: {
    readonly menuDock?: DockDefinition;
    readonly tablesDock?: DockDefinition;
    readonly ordersDock?: DockDefinition;
    /** A pretend clock for waiter calls. */
    readonly now?: () => Date;
  } = {},
) {
  const cluster = testDatabases({ extraDataMigrationDirs: discoverDockMigrationDirs() });
  const qr = createQrDock(options.now !== undefined ? { now: options.now } : {});
  const pretend = () => ({
    menu: fakeMenu(),
    tables: fakeTables(),
    orders: fakeOrders(),
    kitchen: fakeKitchen(),
  });
  let fakes = pretend();
  /** Always the pretend dock of the test that runs now. */
  const consumer = createQrEventConsumer(options.now !== undefined ? { now: options.now } : {});
  const callsOf = <S extends DockCallSet>(contract: S, id: keyof typeof fakes) =>
    Object.fromEntries(
      Object.keys(contract).map((name) => [
        name,
        (input: never) => (fakes[id].calls as Record<string, (i: never) => unknown>)[name]?.(input),
      ]),
    ) as Callable<S>;
  const docks = [
    qr,
    options.menuDock ??
      standInDock({
        id: 'menu',
        number: 1,
        contract: menuCalls,
        calls: callsOf(menuCalls, 'menu'),
      }),
    options.tablesDock ??
      standInDock({
        id: 'tables',
        number: 5,
        contract: tablesCalls,
        calls: callsOf(tablesCalls, 'tables'),
      }),
    options.ordersDock ??
      standInDock({
        id: 'orders',
        number: 2,
        contract: ordersCalls,
        calls: callsOf(ordersCalls, 'orders'),
      }),
    standInDock({
      id: 'kitchen',
      number: 6,
      contract: kitchenCalls,
      calls: callsOf(kitchenCalls, 'kitchen'),
    }),
    callerDock,
  ];

  let world: ReturnType<typeof createTestRestaurants>;
  beforeAll(() => {
    world = createTestRestaurants(cluster);
    const diners = createDinerService({
      databases: world.databases,
      secret: SECRET,
      limits: {
        visit: 10_000,
        pagesAtPlace: 10_000,
        visitsAtPlace: 10_000,
        startsAtPlace: 10_000,
        startsFromAddress: 10_000,
      },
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
      resolveLockedDevice: world.staff.requireLockedDevice,
      controlDb: world.databases.control,
      dataDb: world.dataDb,
      resolveSession: world.staff.resolveTenantSession,
      diners,
    });
    mountExport(world.app, world);
  });
  beforeEach(() => {
    fakes = pretend();
  });
  afterAll(async () => {
    await world.close();
  });

  const superuser = <T extends object>(text: string, values: unknown[] = []) =>
    withClient(
      cluster.url('postgres', 'data'),
      async (c) => (await c.query<T & Record<string, unknown>>(text, values)).rows,
    );

  const setSwitch = (
    tenantId: string,
    dockId: string,
    state: 'on' | 'off' | 'not_approved' | 'stopped',
  ) =>
    withClient(cluster.url('postgres', 'control'), async (c) => {
      await c.query(
        `INSERT INTO dock_controls (dock_id, emergency_stopped)
         VALUES ($1, $2)
         ON CONFLICT (dock_id) DO UPDATE SET emergency_stopped = $2`,
        [dockId, state === 'stopped'],
      );
      await c.query(
        `INSERT INTO tenant_docks (tenant_id, dock_id, approved, enabled)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (tenant_id, dock_id) DO UPDATE SET approved = $3, enabled = $4`,
        [tenantId, dockId, state !== 'not_approved', state === 'on'],
      );
    });

  /** What a superadmin turns off (T-083): here, or for every restaurant when `tenantId` is null. */
  const setOrdering = (tenantId: string | null, stoppedAt: Date | null) =>
    withClient(cluster.url('postgres', 'control'), (c) =>
      tenantId === null
        ? c.query(`UPDATE ordering_control SET stopped_at = $1`, [stoppedAt])
        : c.query(`UPDATE tenants SET ordering_stopped_at = $1 WHERE id = $2`, [
            stoppedAt,
            tenantId,
          ]),
    );

  const setSetting = (tenantId: string, key: string, value: unknown) =>
    withClient(cluster.url('postgres', 'data'), (c) =>
      c.query(
        `INSERT INTO dock_settings (tenant_id, dock_id, chosen)
         VALUES ($1, 'qr', jsonb_build_object($2::text, $3::jsonb))
         ON CONFLICT (tenant_id, dock_id) DO UPDATE SET chosen = dock_settings.chosen || excluded.chosen`,
        [tenantId, key, JSON.stringify(value)],
      ),
    );

  type Sender = Pick<
    Awaited<ReturnType<ReturnType<typeof createTestRestaurants>['restaurant']>>['owner'],
    'send'
  >;

  function asStaff(person: Sender) {
    async function call(method: string, path: string, body?: unknown, recordId?: string) {
      const res = await person.send(method, `/api/docks/qr${path}`, body, recordId);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      return { status: res.status, headers: res.headers, body: (await res.json()) as any };
    }
    const ok = async (method: string, path: string, body?: unknown, recordId?: string) => {
      const res = await call(method, path, body, recordId);
      expect(res.status, `${method} ${path} ${JSON.stringify(res.body)}`).toBeGreaterThanOrEqual(
        200,
      );
      expect(res.status, `${method} ${path} ${JSON.stringify(res.body)}`).toBeLessThan(300);
      return res.body;
    };
    return { ...person, call, ok };
  }

  function rawPhone() {
    const jar = new Map<string, string>();
    const request = async (method: string, path: string, body?: unknown, recordId?: string) => {
      const res = await world.app.request(path, {
        method,
        headers: {
          origin: ORIGIN,
          cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; '),
          'x-record-id': recordId ?? (body as { id?: string } | undefined)?.id ?? randomUUID(),
          ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
      for (const header of res.headers.getSetCookie()) {
        const [, name = '', value = ''] = /^([^=]+)=([^;]*)/.exec(header) ?? [];
        if (value === '') jar.delete(name);
        else jar.set(name, value);
      }
      return {
        status: res.status,
        headers: res.headers,
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        body: (await res.json().catch(() => null)) as any,
      };
    };

    const openVisit = async (code: string) => {
      const opened = await request('POST', '/api/visits', { code });
      expect(opened.status, JSON.stringify(opened.body)).toBe(201);
      const visitId: string = opened.body.visitId;
      const call = (method: string, path: string, body?: unknown, recordId?: string) =>
        request(method, `/api/visits/${visitId}/docks/qr${path}`, body, recordId);
      const ok = async (method: string, path: string, body?: unknown, recordId?: string) => {
        const res = await call(method, path, body, recordId);
        expect(res.status, `${method} ${path} ${JSON.stringify(res.body)}`).toBeGreaterThanOrEqual(
          200,
        );
        expect(res.status, `${method} ${path} ${JSON.stringify(res.body)}`).toBeLessThan(300);
        return res.body;
      };
      return { visitId, call, ok, checkVisit: () => request('GET', `/api/visits/${visitId}`) };
    };

    const readPublic = (code: string) => request('GET', `/api/public/${code}/docks/qr/place`);

    return { request, openVisit, readPublic };
  }

  async function restaurant(on: readonly ('menu' | 'tables' | 'orders' | 'kitchen')[] = ['menu']) {
    const place = await world.restaurant();
    await setSwitch(place.tenantId, 'menu', on.includes('menu') ? 'on' : 'off');
    await setSwitch(place.tenantId, 'tables', on.includes('tables') ? 'on' : 'off');
    await setSwitch(place.tenantId, 'orders', on.includes('orders') ? 'on' : 'off');
    await setSwitch(place.tenantId, 'kitchen', on.includes('kitchen') ? 'on' : 'off');
    await setSwitch(place.tenantId, 'qr', 'on');
    await setSwitch(place.tenantId, 'caller', 'on');

    const owner = asStaff(place.owner);
    const extraPeople = {
      cashier: randomUUID(),
      waiter2: randomUUID(),
      kitchen: randomUUID(),
    };
    const staffDefs = [
      { id: extraPeople.cashier, name: 'Cashier', role: 'cashier', pin: EXTRA_PINS.cashier },
      { id: extraPeople.waiter2, name: 'Waiter 2', role: 'waiter', pin: EXTRA_PINS.waiter2 },
      { id: extraPeople.kitchen, name: 'Kitchen', role: 'kitchen', pin: EXTRA_PINS.kitchen },
    ] as const;
    for (const s of staffDefs) {
      const res = await place.owner.send('POST', '/api/staff', s);
      expect(res.status).toBe(201);
    }

    const till = async (
      role: 'owner' | 'manager' | 'waiter' | 'cashier' | 'waiter2' | 'kitchen',
    ) => {
      if (role === 'owner' || role === 'manager' || role === 'waiter') {
        const d = await place.till(role);
        return { ...asStaff(d), id: d.id, staffId: place.people[role] };
      }
      const device = place.byEmail();
      const deviceId = randomUUID();
      const dRes = await device.send('POST', '/api/devices', {
        id: deviceId,
        name: `Till ${role}`,
        outletId: place.outletId,
      });
      expect(dRes.status).toBe(201);
      const sRes = await device.send('POST', '/api/staff-session', {
        staffId: extraPeople[role],
        pin: EXTRA_PINS[role],
      });
      expect(sRes.status).toBe(201);
      return { ...asStaff(device), id: deviceId, staffId: extraPeople[role] };
    };

    const createPlace = async (
      kind: 'table' | 'room' | 'outdoor',
      name: string,
      section: string | null = null,
    ) => {
      const id = randomUUID();
      const body = await owner.ok('POST', '/places', { id, kind, name, section });
      return {
        placeId: id as string,
        code: body.code.code as string,
        codeId: body.code.id as string,
        place: body.place,
      };
    };

    const approve = async (
      person: Sender,
      action: 'tables.close_unpaid' | 'orders.cancel_accepted',
      recordId: string,
      amountPaise: number,
    ) => {
      const id = randomUUID();
      const res = await person.send('POST', '/api/approvals', {
        id,
        staffId: place.people.manager,
        pin: world.pins.manager,
        action,
        recordId,
        amountPaise,
      });
      expect(res.status).toBe(201);
      return id;
    };

    const calls = (
      states: Readonly<Record<string, DockState>> = { qr: 'on', caller: 'on' },
      caller: CallerIdentity = { kind: 'event' },
    ) =>
      createDockCalls(docks).from('caller', {
        session: { tenantId: place.tenantId },
        states,
        caller,
        db: oneTransactionAtATime(world.dataDb),
      })('qr', qrCalls);

    const deliver = async (
      type:
        | `tables.sitting.${'started' | 'moved' | 'merged' | 'ended'}`
        | `orders.order.${'cancelled' | 'stage_changed' | 'marked_paid'}`
        | `kitchen.order.${'items_changed' | 'recalled'}`
        | 'menu.item.sold_out',
      recordId: string,
      states: Readonly<Record<string, DockState>> = {
        qr: 'on',
        tables: 'on',
        orders: 'on',
        menu: 'on',
      },
      sentAt = new Date(),
    ) => {
      const session = { tenantId: place.tenantId };
      const handler = consumer.handlers.get(type);
      if (handler === undefined) throw new Error(`Missing handler for ${type}`);
      await oneTransactionAtATime(world.dataDb).withTenant(session, (tx) =>
        handler({
          tx,
          session,
          event: { id: randomUUID(), type, recordId, sentAt },
          mayBegin: true,
          callDock: createDockCalls(docks).from('qr', {
            session,
            states,
            caller: { kind: 'event' },
            tx,
          }),
        }),
      );
    };

    /** Hands over a diner's order that a waiter's device read from a code. */
    const scan = (
      staffId: string,
      body: object,
      {
        id = randomUUID() as string,
        accepted = false,
        off = [] as readonly string[],
        orderingStoppedAt = null as Date | null,
      } = {},
    ) =>
      oneTransactionAtATime(world.dataDb).withTenant({ tenantId: place.tenantId }, async (tx) => {
        const [kind] = qrSyncKinds;
        if (kind === undefined) throw new Error('No such kind');
        const session = { tenantId: place.tenantId };
        const states = Object.fromEntries(
          ['qr', 'menu', 'tables', 'orders', 'kitchen'].map(
            (dock) => [dock, off.includes(dock) ? 'off' : 'on'] as const,
          ),
        );
        const saved = await kind.save(
          {
            tx,
            session,
            record: { id, madeAt: new Date(), deviceId: randomUUID() },
            staffId,
            accepted,
            mayBegin: true,
            docks: Object.fromEntries(
              Object.entries(states).map(([dock, state]) => [dock, state === 'on']),
            ),
            // A waiter may do none of what needs a manager.
            allowedBy: async () => undefined,
            orderingStoppedAt,
            log: () => Promise.resolve(),
            callDock: createDockCalls(docks).from('qr', {
              session,
              states,
              caller: {
                kind: 'staff',
                principal: {
                  kind: 'staff',
                  tenantId: place.tenantId,
                  role: 'waiter',
                  staffId,
                  name: 'The waiter',
                  sessionId: randomUUID(),
                  device: { id: randomUUID() } as StaffPrincipal['device'],
                },
              },
              tx,
            }),
          },
          kind.body.parse(body),
        );
        return saved?.review ?? 'saved';
      });

    const events = async (type: string) =>
      (
        await superuser<{ record_id: string }>(
          `SELECT record_id FROM events WHERE tenant_id = $1 AND type = $2 ORDER BY sent_at, id`,
          [place.tenantId, type],
        )
      ).map((r) => r.record_id);

    const switchDock = async (dockId: string, state: 'on' | 'off' | 'not_approved' | 'stopped') =>
      setSwitch(place.tenantId, dockId, state);

    const setting = (key: string, value: unknown) => setSetting(place.tenantId, key, value);

    return {
      ...place,
      owner,
      extraPeople,
      till,
      createPlace,
      approve,
      calls,
      deliver,
      scan,
      events,
      switchDock,
      setting,
      /** Ordering in the app, turned off by our team. */
      ordering: (stoppedAt: Date | null) => setOrdering(place.tenantId, stoppedAt),
      phone: rawPhone,
    };
  }

  return {
    cluster,
    orderingEverywhere: (stoppedAt: Date | null) => setOrdering(null, stoppedAt),
    get menu() {
      return fakes.menu;
    },
    get tables() {
      return fakes.tables;
    },
    get orders() {
      return fakes.orders;
    },
    get kitchen() {
      return fakes.kitchen;
    },
    docks,
    app: () => world.app,
    db: () => world.dataDb,
    controlDb: () => world.databases.control,
    superuser,
    setSwitch,
    restaurant,
    phone: rawPhone,
  };
}
