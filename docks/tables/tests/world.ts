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
import { ordersCalls, qrCalls, tablesCalls, type OrderStage } from '@flicker/schemas';
import { fakeOrders, fakeQr } from '@flicker/schemas/testing';
import { mountCustomers } from '@flicker/station/customers';
import { mountExport } from '@flicker/station/export';
import { recordActivity } from '@flicker/station/activity';
import { codesForPlaces } from '@flicker/station/public';
import type { StaffPrincipal } from '@flicker/station/staff';
import { createTestRestaurants } from '@flicker/station/testing';
import { afterAll, beforeAll, expect } from 'vitest';
import { createTablesDock, tablesConsumer, tablesSyncKinds } from '../api/index';

/** Any other dock, asking Tables something. */
export const callerDock = defineDock({
  manifest: {
    id: 'caller',
    number: 9998,
    name: 'Caller',
    screens: [],
    tables: [],
    capabilities: { provides: [], requires: [] },
    requiresDocks: [],
    usesDocks: ['tables'],
    events: { sends: [], consumes: [] },
    settings: {},
    setupQuestions: [],
    offline: { mode: 'none', qrSupported: false },
    behaviour: { alone: 'Calls Tables in tests.', whenOff: 'Stops.' },
  },
  registerRoutes: () => undefined,
  openItems: async () => [],
});

/** Restaurants with people signed in, on the real routes and database. Orders and QR are stand-ins. */
export function tablesWorld(more: { readonly ordersDock?: DockDefinition } = {}) {
  const cluster = testDatabases({ extraDataMigrationDirs: discoverDockMigrationDirs() });
  const clock: { now: Date | undefined } = { now: undefined };
  const dock = createTablesDock({ now: () => clock.now ?? new Date() });
  const orders = fakeOrders();
  const qr = fakeQr();
  const docks = [
    dock,
    more.ordersDock ??
      standInDock({ id: 'orders', number: 2, contract: ordersCalls, calls: orders.calls }),
    standInDock({ id: 'qr', number: 8, contract: qrCalls, calls: qr.calls }),
    callerDock,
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
    mountCustomers(world.app, world);
  });
  afterAll(async () => {
    await world.close();
  });

  const superuser = <T extends object>(text: string, values: unknown[] = []) =>
    withClient(
      cluster.url('postgres', 'data'),
      async (c) => (await c.query<T & Record<string, unknown>>(text, values)).rows,
    );
  const setSwitch = (tenantId: string, dockId: string, state: 'on' | 'off' | 'not_approved') =>
    withClient(cluster.url('postgres', 'control'), (c) =>
      c.query(
        `INSERT INTO tenant_docks (tenant_id, dock_id, approved, enabled)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (tenant_id, dock_id) DO UPDATE SET approved = $3, enabled = $4`,
        [tenantId, dockId, state !== 'not_approved', state === 'on'],
      ),
    );

  type Sender = Pick<
    Awaited<ReturnType<ReturnType<typeof createTestRestaurants>['restaurant']>>['owner'],
    'send'
  >;
  /** What one person does with the floor. */
  function as(person: Sender) {
    async function call(method: string, path: string, body?: unknown, recordId?: string) {
      const res = await person.send(method, `/api/docks/tables${path}`, body, recordId);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      return { status: res.status, headers: res.headers, body: (await res.json()) as any };
    }
    const ok = async (method: string, path: string, body?: unknown, recordId?: string) => {
      const res = await call(method, path, body, recordId);
      expect(res.status, `${method} ${path} ${JSON.stringify(res.body)}`).toBe(200);
      return res.body;
    };
    /** The change must be refused, and says why. */
    const refused = async (method: string, path: string, body?: unknown) => {
      const res = await call(method, path, body);
      expect(res.status, JSON.stringify(res.body)).toBe(409);
      return res.body.refusal;
    };
    const floor = () => ok('GET', '');
    const table = async (id: string) =>
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (await floor()).tables.find((x: any) => x.id === id);
    const state = async (id: string): Promise<string> => (await table(id)).state;
    const seat = async (tableIds: string[], guests: number | null = null): Promise<string> => {
      const id = randomUUID();
      await ok('POST', '/sittings', { id, tableIds, guests });
      return id;
    };
    const free = (sittingId: string, body: object = {}) =>
      call('POST', `/sittings/${sittingId}/free`, body);
    return { ...person, call, ok, refused, floor, table, state, seat, free };
  }

  async function restaurant(on: readonly ('orders' | 'qr')[] = []) {
    const place = await world.restaurant();
    await setSwitch(place.tenantId, 'tables', 'on');
    for (const id of on) await setSwitch(place.tenantId, id, 'on');
    const owner = as(place.owner);
    /** New tables with these names. */
    const add = async (...names: string[]): Promise<string[]> => {
      const tables = names.map((name) => ({ id: randomUUID(), name, sectionId: null, seats: 4 }));
      await owner.ok('POST', '/tables', { id: randomUUID(), tables });
      return tables.map((x) => x.id);
    };
    /** A phone that scanned this table's code. */
    const scan = async (tableId: string): Promise<string> => {
      const session = { tenantId: place.tenantId };
      const [code] = await world.dataDb.withTenant(session, (tx) =>
        codesForPlaces(tx, session, [tableId]),
      );
      const visitId = randomUUID();
      await superuser(
        `INSERT INTO diner_visits (tenant_id, id, code_id, place_id, token_hash, started_at, expires_at)
         VALUES ($1, $2, $3, $4, 'x', now(), now() + interval '12 hours')`,
        [place.tenantId, visitId, code?.id, tableId],
      );
      return visitId;
    };
    const visitsOpen = async (): Promise<string[]> =>
      (
        await superuser<{ id: string }>(
          `SELECT id FROM diner_visits WHERE tenant_id = $1 AND ended_at IS NULL`,
          [place.tenantId],
        )
      ).map((v) => v.id);
    const events = async (type: string): Promise<string[]> =>
      (
        await superuser<{ record_id: string }>(
          `SELECT record_id FROM events WHERE tenant_id = $1 AND type = $2 ORDER BY sent_at`,
          [place.tenantId, type],
        )
      ).map((e) => e.record_id);
    const till = async (role: 'manager' | 'waiter') => {
      const device = await place.till(role);
      return { ...as(device), id: device.id };
    };
    /** A manager's PIN on this person's screen. */
    const approve = async (person: Sender, sittingId: string, amountPaise?: number) => {
      const id = randomUUID();
      const res = await person.send('POST', '/api/approvals', {
        id,
        staffId: place.people.manager,
        pin: world.pins.manager,
        action: 'tables.close_unpaid',
        recordId: sittingId,
        ...(amountPaise !== undefined ? { amountPaise } : {}),
      });
      expect(res.status).toBe(201);
      return id;
    };
    const waiterCaller: CallerIdentity = {
      kind: 'staff',
      principal: {
        kind: 'staff',
        tenantId: place.tenantId,
        role: 'waiter',
        staffId: place.people.waiter,
        name: 'The waiter',
        sessionId: randomUUID(),
        device: {
          tenantId: place.tenantId,
          id: randomUUID(),
          outletId: place.outletId,
          name: 'Till',
          billSeries: 'A',
          idleLockMinutes: 15,
          kitchenScreen: false,
        },
      },
    };
    /** Asks Tables as another dock does. */
    const calls = (caller: CallerIdentity = { kind: 'event' }, state: DockState = 'on') =>
      createDockCalls(docks).from('caller', {
        session: { tenantId: place.tenantId },
        states: { caller: 'on', tables: state },
        caller,
        db: oneTransactionAtATime(world.dataDb),
      })('tables', tablesCalls);
    const diner = (visitId: string, placeId: string): CallerIdentity => ({
      kind: 'diner',
      visit: { tenantId: place.tenantId, visitId, placeId },
    });
    /** Delivers an event to Tables, as the base does. */
    const deliver = async (type: string, recordId: string) => {
      const session = { tenantId: place.tenantId };
      const handler = tablesConsumer.handlers.get(type);
      if (handler === undefined) throw new Error('Tables does not listen to this');
      await oneTransactionAtATime(world.dataDb).withTenant(session, (tx) =>
        handler({
          tx,
          session,
          event: { id: randomUUID(), type, recordId, sentAt: new Date() },
          mayBegin: true,
          callDock: createDockCalls(docks).from('tables', {
            session,
            states: { tables: 'on', orders: 'on', qr: 'on' },
            caller: { kind: 'event' },
            tx,
          }),
        }),
      );
    };
    let offlineTill: Promise<string> | undefined;
    /** Hands over a record that a waiter's device saved without internet, as the base does. */
    const sync = async (
      what: 'seat' | 'move' | 'merge' | 'free',
      body: object,
      {
        id = randomUUID(),
        accepted = false,
        madeAt = new Date(),
      }: { id?: string; accepted?: boolean; madeAt?: Date } = {},
    ) => {
      const deviceId = await (offlineTill ??= place.till('waiter', 'Offline').then((x) => x.id));
      const { principal } = waiterCaller as { principal: StaffPrincipal };
      const maker = { ...principal, device: { ...principal.device, id: deviceId } };
      return oneTransactionAtATime(world.dataDb).withTenant(
        { tenantId: place.tenantId },
        async (tx) => {
          const kind = tablesSyncKinds.find((k) => k.kind === `tables.sitting.${what}`);
          if (kind === undefined) throw new Error(`No such kind: ${what}`);
          const session = { tenantId: place.tenantId };
          const result = await kind.save(
            {
              tx,
              session,
              record: { id, madeAt, deviceId },
              staffId: place.people.waiter,
              accepted,
              mayBegin: true,
              docks: { tables: true, orders: true, qr: true },
              allowedBy: async () => undefined,
              log: (activity) => recordActivity(tx, maker, activity),
              callDock: createDockCalls(docks).from('tables', {
                session,
                states: { tables: 'on', orders: 'on', qr: 'on' },
                caller: { kind: 'staff', principal: maker },
                tx,
              }),
            },
            kind.body.parse(body),
          );
          return result?.review ?? 'saved';
        },
      );
    };
    return {
      ...place,
      owner,
      sync,
      add,
      scan,
      visitsOpen,
      events,
      till,
      approve,
      waiterCaller,
      calls,
      diner,
      deliver,
    };
  }

  /** An accepted order in the stand-in for Orders. */
  async function order(
    sittingId: string,
    tableId: string,
    { stage = 'accepted', paise = 10_000 }: { stage?: OrderStage; paise?: number } = {},
  ): Promise<string> {
    const orderId = randomUUID();
    const answer = await orders.calls.takeOrder({
      changeId: randomUUID(),
      orderId,
      channel: 'dine_in',
      place: { kind: 'table', placeId: tableId, name: 'T', sittingId },
      note: null,
      lines: [
        {
          lineId: randomUUID(),
          itemId: null,
          categoryId: null,
          name: 'Masala Dosa',
          variantName: null,
          choices: [],
          parts: [],
          amount: { unit: 'piece', count: 1 },
          unitPaise: paise,
          linePaise: paise,
          taxClass: null,
          note: null,
          course: null,
          hold: false,
        },
      ],
    });
    expect(answer.ok).toBe(true);
    orders.setStage(orderId, stage);
    return orderId;
  }

  return {
    cluster,
    clock,
    dock,
    orders,
    qr,
    order,
    as,
    restaurant,
    superuser,
    setSwitch,
    get: () => world,
  };
}
