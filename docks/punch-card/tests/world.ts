import { randomUUID } from 'node:crypto';
import { discoverDockMigrationDirs } from '@flicker/db';
import { testDatabases, withClient } from '@flicker/db/testing';
import {
  createDockCalls,
  mountDocks,
  oneTransactionAtATime,
  type DockState,
} from '@flicker/dock-sdk';
import { standInDock } from '@flicker/dock-sdk/testing';
import { billingCalls, ordersCalls, tablesCalls, type DockCallSet } from '@flicker/schemas';
import { fakeBilling, fakeOrders, fakeTables } from '@flicker/schemas/testing';
import { mountCustomers } from '@flicker/station/customers';
import { mountExport } from '@flicker/station/export';
import { createOfflineService } from '@flicker/station/offline/server';
import { createDinerService } from '@flicker/station/public';
import { createTestRestaurants } from '@flicker/station/testing';
import { afterAll, beforeAll, beforeEach, expect } from 'vitest';
import {
  createPunchCardDock,
  createPunchCardSyncKinds,
  type CardView,
  type WalletPasses,
} from '../api/index';

export const RULES = {
  active: true,
  stampsNeeded: 3,
  reward: 'A free filter coffee',
  minSpendPaise: null as number | null,
  rewardDays: 30 as number | null,
  theme: 'plain' as 'plain' | 'leaf' | 'spice' | 'night',
  birthday: { reward: 'A free dessert', days: 7 } as { reward: string; days: number } | null,
};
const SECRET = 'unit-test-placeholder-only-value-not-real';

/** Restaurants with the dock on, on the real routes and database, beside a pretend Orders. */
export function punchCardWorld({ passes }: { passes?: WalletPasses } = {}) {
  const cluster = testDatabases({ extraDataMigrationDirs: discoverDockMigrationDirs() });
  const clock: { now: Date | undefined } = { now: undefined };
  const now = () => clock.now ?? new Date();
  const wallet = passes === undefined ? {} : { passes };
  const dock = createPunchCardDock({ now, ...wallet });
  let [orders, billing, tables] = [fakeOrders(), fakeBilling(), fakeTables()];
  /** Always the pretend dock of the test that runs now. */
  const ofNow = <C extends object>(contract: DockCallSet, calls: () => C) =>
    Object.fromEntries(
      Object.keys(contract).map((name) => [
        name,
        (input: never) => (calls() as Record<string, (i: never) => unknown>)[name]?.(input),
      ]),
    ) as unknown as C;
  const docks = [
    dock,
    standInDock({
      ...{ id: 'orders', number: 2, contract: ordersCalls },
      calls: ofNow(ordersCalls, () => orders.calls),
    }),
    standInDock({
      ...{ id: 'billing', number: 3, contract: billingCalls },
      calls: ofNow(billingCalls, () => billing.calls),
    }),
    standInDock({
      ...{ id: 'tables', number: 5, contract: tablesCalls },
      calls: ofNow(tablesCalls, () => tables.calls),
    }),
  ];
  const linked = createDockCalls(docks);
  const switches = new Map<string, Record<string, boolean>>();

  let world: ReturnType<typeof createTestRestaurants>;
  beforeAll(() => {
    world = createTestRestaurants(cluster);
    const db = oneTransactionAtATime(world.dataDb);
    const diners = createDinerService({ databases: world.databases, secret: SECRET });
    diners.mount(world.app, {
      openDocks: async ({ tenantId }) =>
        Object.entries(switches.get(tenantId) ?? {}).flatMap(([id, on]) => (on ? [id] : [])),
    });
    mountDocks(world.app, docks, {
      diners,
      controlDb: world.databases.control,
      dataDb: world.dataDb,
      resolveSession: world.staff.resolveTenantSession,
    });
    mountCustomers(world.app, world);
    mountExport(world.app, world);
    createOfflineService({
      databases: { control: world.databases.control, data: db },
      auth: { readSession: async () => null, endSession: async () => undefined },
      secret: SECRET,
      kinds: createPunchCardSyncKinds({ now, ...wallet }),
      dockStates: async ({ tenantId }) => switches.get(tenantId) ?? {},
      callsFor: (dockId, session, tx, { maker, acceptedBy }) =>
        linked.from(dockId, {
          session,
          states: Object.fromEntries(
            Object.entries(switches.get(session.tenantId) ?? {}).map(([id, on]) => [
              id,
              (on ? 'on' : 'off') as DockState,
            ]),
          ),
          caller: {
            kind: 'staff',
            principal: maker,
            ...(acceptedBy !== undefined ? { acceptedBy } : {}),
          },
          db,
          tx,
        }),
    }).mount(world.app);
  });
  beforeEach(() => {
    [orders, billing, tables] = [fakeOrders(), fakeBilling(), fakeTables()];
    clock.now = undefined;
  });
  afterAll(async () => {
    await world.close();
  });

  const superuser = <T extends object>(text: string, values: unknown[] = []) =>
    withClient(
      cluster.url('postgres', 'data'),
      async (c) => (await c.query<T & Record<string, unknown>>(text, values)).rows,
    );
  const setSwitch = async (
    tenantId: string,
    dockId: string,
    flags: { approved: boolean; enabled: boolean },
  ) => {
    switches.set(tenantId, {
      ...switches.get(tenantId),
      [dockId]: flags.approved && flags.enabled,
    });
    await withClient(cluster.url('postgres', 'control'), (c) =>
      c.query(
        `INSERT INTO tenant_docks (tenant_id, dock_id, approved, enabled)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (tenant_id, dock_id) DO UPDATE SET approved = $3, enabled = $4`,
        [tenantId, dockId, flags.approved, flags.enabled],
      ),
    );
  };

  type Sender = Pick<
    Awaited<ReturnType<ReturnType<typeof createTestRestaurants>['restaurant']>>['owner'],
    'send'
  >;

  /** What one person does with punch cards. */
  function as(person: Sender) {
    const call = async (method: string, path: string, body?: unknown, recordId?: string) => {
      const res = await person.send(method, `/api/docks/punch-card${path}`, body, recordId);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      return { status: res.status, headers: res.headers, body: (await res.json()) as any };
    };
    const ok = async (method: string, path: string, body?: unknown, recordId?: string) => {
      const res = await call(method, path, body, recordId);
      expect(res.status, `${method} ${path} ${JSON.stringify(res.body)}`).toBe(200);
      return res.body;
    };
    /** The change must be refused, and says why. */
    const refused = async (path: string, body: unknown): Promise<string> => {
      const res = await call('POST', path, body);
      expect(res.status, JSON.stringify(res.body)).toBe(409);
      return res.body.refusal.reason;
    };
    const stampBody = (cardId: string, about: object) => ({
      id: randomUUID(),
      card: { cardId },
      ...about,
    });
    return {
      send: person.send,
      call,
      ok,
      refused,
      stampBody,
      card: async (cardId: string): Promise<CardView> => (await ok('GET', `/cards/${cardId}`)).card,
      /** For a bill number, or for an order when `about` names one. */
      stamp: async (
        cardId: string,
        about: object = { reference: `B-${randomUUID().slice(0, 8)}` },
      ): Promise<{ card: CardView; earned: string[]; id: string }> => {
        const body = stampBody(cardId, about);
        return { ...(await ok('POST', '/stamps', body)), id: body.id };
      },
      use: (rewardId: string, id: string = randomUUID()) =>
        call('POST', `/rewards/${rewardId}/use`, { id, personConfirmed: true }),
    };
  }
  type Person = ReturnType<typeof as>;

  async function restaurant({
    rules = {},
    orders: withOrders = false,
    billing: withBilling = false,
    tables: withTables = false,
  }: {
    rules?: Partial<typeof RULES> | null;
    orders?: boolean;
    billing?: boolean;
    tables?: boolean;
  } = {}) {
    const place = await world.restaurant();
    const { tenantId } = place;
    const turn = (dockId: string, enabled: boolean) =>
      setSwitch(tenantId, dockId, { approved: true, enabled });
    await turn('punch-card', true);
    if (withOrders) await turn('orders', true);
    if (withBilling) await turn('billing', true);
    if (withTables) await turn('tables', true);
    const owner = as(place.owner);
    const setRules = (changes: object = {}) =>
      owner.ok('POST', '/rules', { id: randomUUID(), ...RULES, ...changes });
    if (rules !== null) await setRules(rules);

    const cashier = { id: randomUUID(), name: 'The cashier', role: 'cashier', pin: '8264' };
    const added = await place.owner.send('POST', '/api/staff', cashier);
    expect(added.status).toBe(201);

    const till = async (role: 'owner' | 'manager' | 'waiter' | 'cashier' = 'cashier') => {
      const device = await place.till(role === 'cashier' ? 'waiter' : role, `Till ${randomUUID()}`);
      if (role === 'cashier') {
        const pin = { staffId: cashier.id, pin: cashier.pin };
        expect((await device.send('POST', '/api/staff-session', pin)).status).toBeLessThan(300);
      }
      return { ...as(device), deviceId: device.id };
    };
    /** Somebody new, with a card. All names made up. */
    const newCard = async (more: object = { name: 'Meera' }): Promise<string> =>
      (await owner.ok('POST', '/cards', { id: randomUUID(), ...more })).card.cardId;
    const customerOf = async (cardId: string) => (await owner.card(cardId)).customerId;
    const deleteCustomer = async (cardId: string) => {
      const id = await customerOf(cardId);
      const res = await place.owner.send('POST', `/api/customers/${id}/delete`);
      expect(res.status).toBe(200);
      return id;
    };
    /** A manager's PIN on this person's screen, for taking back this record. */
    const approve = async (at: Pick<Person, 'send'>, recordId: string): Promise<string> => {
      const id = randomUUID();
      const res = await at.send('POST', '/api/approvals', {
        id,
        staffId: place.people.manager,
        pin: world.pins.manager,
        action: 'stamps.take_back',
        recordId,
      });
      expect(res.status).toBe(201);
      return id;
    };
    /** Without internet: whoever is signed in on this device now makes stamps with this. */
    const offline = async (at: Pick<Person, 'send'>) => {
      const started = await at.send('POST', '/api/offline/start', {});
      const { pass } = (await started.json()) as { pass: string };
      /** Sent again, a record is the same as before, down to its time. */
      const madeAt = new Map<string, string>();
      return async (body: object, id: string = randomUUID(), kind = 'punch-card.stamp.give') => {
        madeAt.set(id, madeAt.get(id) ?? new Date().toISOString());
        const record = {
          id,
          kind,
          madeAt: madeAt.get(id),
          pass,
          body: JSON.stringify(body),
        };
        const res = await at.send('POST', '/api/sync', { tenantId, records: [record] });
        const { results } = (await res.json()) as {
          results: { status: string; reason?: string }[];
        };
        expect(res.status, JSON.stringify(results)).toBe(200);
        const { status, reason } = results[0] ?? {};
        return reason === undefined ? status : `${status}: ${reason}`;
      };
    };
    const accept = async (at: Pick<Person, 'send'>, id: string) => {
      const res = await at.send('POST', `/api/sync/records/${id}/decide`, { decision: 'accept' });
      const { status, reason } = (await res.json()) as { status: string; reason?: string };
      return reason === undefined ? status : `${status}: ${reason}`;
    };
    /** An accepted order in the pretend Orders, for a party at a table when it names their sitting. */
    const order = async (paise = 10_000, sittingId?: string): Promise<string> => {
      const orderId = randomUUID();
      const answer = await orders.calls.takeOrder({
        changeId: randomUUID(),
        orderId,
        channel: sittingId === undefined ? 'parcel' : 'dine_in',
        place:
          sittingId === undefined
            ? null
            : { kind: 'table', placeId: randomUUID(), name: 'T1', sittingId },
        note: null,
        lines: [
          {
            lineId: randomUUID(),
            itemId: null,
            categoryId: null,
            name: 'Thali',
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
      return orderId;
    };
    const rows = <T extends object>(table: string) =>
      superuser<T>(`SELECT * FROM dk_punch_card_${table} WHERE tenant_id = $1`, [tenantId]);
    /** What a phone without a sign-in gets. */
    const open = (placeCode: string, cardCode: string) =>
      world.app.request(`/api/public/${placeCode}/docks/punch-card/cards/${cardCode}`);
    /** The manager who works only at a second outlet. */
    const openSecond = async () => as((await place.openOutlet()).manager);
    return {
      ...place,
      people: { ...place.people, cashier: cashier.id },
      owner,
      turn,
      setRules,
      till,
      newCard,
      openSecond,
      customerOf,
      deleteCustomer,
      approve,
      offline,
      accept,
      order,
      rows,
      open,
    };
  }

  return {
    cluster,
    clock,
    dock,
    restaurant,
    superuser,
    setSwitch,
    get: () => world,
    orders: () => orders,
    billing: () => billing,
    tables: () => tables,
  };
}
