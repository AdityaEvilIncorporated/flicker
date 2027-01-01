import { randomUUID } from 'node:crypto';
import { discoverDockMigrationDirs } from '@flicker/db';
import { testDatabases, withClient } from '@flicker/db/testing';
import { businessDate } from '@flicker/money';
import { mountDocks, oneTransactionAtATime } from '@flicker/dock-sdk';
import { standInDock } from '@flicker/dock-sdk/testing';
import { billingCalls, paymentsCalls, type BillSummary, type DockCallSet } from '@flicker/schemas';
import { fakeBilling, fakePayments } from '@flicker/schemas/testing';
import { mountCustomers } from '@flicker/station/customers';
import { mountExport } from '@flicker/station/export';
import { createDinerService } from '@flicker/station/public';
import { createTestRestaurants } from '@flicker/station/testing';
import { afterAll, beforeAll, beforeEach, expect } from 'vitest';
import {
  createGamesConsumer,
  createGamesDock,
  type MemberView,
  type ShownGame,
  type WinView,
} from '../api/index';

/** Noon in India, on a Monday. */
export const NOON = new Date('2026-12-28T06:30:00Z');
export const TEA = '11111111-1111-4111-8111-111111111111';
export const MEAL = '22222222-2222-4222-8222-222222222222';
/** One card in ten wins a meal, and two a tea. */
export const SCRATCH = {
  ...{ kind: 'scratch', active: true, budgetPaise: 1_000_000, prizeDays: 30 },
  prizes: [
    { id: MEAL, name: 'A free meal', costPaise: 30_000, chance: 100 },
    { id: TEA, name: 'A free tea', costPaise: 2_000, chance: 200 },
  ],
};
export const STREAK = {
  ...{ kind: 'streak', active: true, budgetPaise: 1_000_000, prizeDays: 30 },
  ...{ prize: { id: TEA, name: 'A free dosa', costPaise: 8_000 }, every: 'week', times: 3 },
};
export const REFERRAL = {
  ...{ kind: 'referral', active: true, budgetPaise: 1_000_000, prizeDays: 30, mostFriends: 2 },
  guestPrize: { id: TEA, name: 'A free thali', costPaise: 15_000 },
  friendPrize: { id: MEAL, name: 'A free lassi', costPaise: 5_000 },
};

/** Restaurants with the dock on, on the real routes and database, beside pretend docks. */
export function gamesWorld() {
  const cluster = testDatabases({ extraDataMigrationDirs: discoverDockMigrationDirs() });
  const clock = { now: NOON, drawn: 0 };
  const now = () => clock.now;
  const dock = createGamesDock({ now, draw: () => clock.drawn });
  const consumer = createGamesConsumer({ now });
  let [billing, payments] = [fakeBilling(), fakePayments()];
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
      ...{ id: 'billing', number: 3, contract: billingCalls },
      calls: ofNow(billingCalls, () => billing.calls),
    }),
    standInDock({
      ...{ id: 'payments', number: 4, contract: paymentsCalls },
      calls: ofNow(paymentsCalls, () => payments.calls),
    }),
  ];

  let world: ReturnType<typeof createTestRestaurants>;
  let db: ReturnType<typeof oneTransactionAtATime>;
  beforeAll(() => {
    world = createTestRestaurants(cluster);
    db = oneTransactionAtATime(world.dataDb);
    const diners = createDinerService({
      databases: world.databases,
      secret: 'unit-test-placeholder-only-value-not-real',
    });
    diners.mount(world.app, { openDocks: async () => ['games'] });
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
    [billing, payments] = [fakeBilling(), fakePayments()];
    clock.now = NOON;
    clock.drawn = 0;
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
    flags: { approved: boolean; enabled: boolean },
  ) =>
    withClient(cluster.url('postgres', 'control'), async (c) => {
      await c.query(
        `INSERT INTO tenant_docks (tenant_id, dock_id, approved, enabled)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (tenant_id, dock_id) DO UPDATE SET approved = $3, enabled = $4`,
        [tenantId, dockId, flags.approved, flags.enabled],
      );
    });

  type Sender = Pick<
    Awaited<ReturnType<ReturnType<typeof createTestRestaurants>['restaurant']>>['owner'],
    'send'
  >;
  /** What one person does with games. */
  function as(person: Sender) {
    const call = async (method: string, path: string, body?: unknown) => {
      const res = await person.send(method, `/api/docks/games${path}`, body);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      return { status: res.status, headers: res.headers, body: (await res.json()) as any };
    };
    const ok = async (method: string, path: string, body?: unknown) => {
      const res = await call(method, path, body);
      expect(res.status, `${method} ${path} ${JSON.stringify(res.body)}`).toBe(200);
      return res.body;
    };
    /** The change must be refused, and says why. */
    const refused = async (path: string, body: unknown): Promise<string> => {
      const res = await call('POST', path, body);
      expect(res.status, JSON.stringify(res.body)).toBe(409);
      return res.body.refusal.reason;
    };
    return {
      ...{ send: person.send, call, ok, refused },
      guest: async (customerId: string): Promise<MemberView> =>
        (await ok('POST', '/find', { customerId })).guest,
      /** Gives out the card of a bill, and answers with its code. */
      card: async (billId: string): Promise<string> =>
        (await ok('POST', '/cards', { id: randomUUID(), bill: { billId } })).card.code,
      /** What the card with this code won. */
      prizeOf: async (card: string): Promise<WinView | null> =>
        (await ok('POST', '/find', { card })).card.prize,
      /** Notes whose bill it was. */
      note: async (customerId: string, billId: string, more: object = {}): Promise<MemberView> =>
        (await ok('POST', '/visits', { id: randomUUID(), customerId, bill: { billId }, ...more }))
          .guest,
      give: (winId: string) => ok('POST', `/wins/${winId}/give`, { id: randomUUID() }),
      games: async (): Promise<ShownGame[]> => (await ok('GET', '/games')).games,
    };
  }
  type Person = ReturnType<typeof as>;

  async function restaurant({ docks: on = ['billing', 'payments'] }: { docks?: string[] } = {}) {
    const place = await world.restaurant();
    const { tenantId } = place;
    const turn = (dockId: string, enabled: boolean) =>
      setSwitch(tenantId, dockId, { approved: true, enabled });
    for (const dockId of ['games', ...on]) await turn(dockId, true);
    const owner = as(place.owner);
    /** A new game, or a change to the one that is named. */
    const play = async (game: object, gameId: string = randomUUID()): Promise<string> => {
      await owner.ok('POST', '/games', { id: randomUUID(), gameId, ...game });
      return gameId;
    };

    const cashier = { id: randomUUID(), name: 'The cashier', role: 'cashier', pin: '8264' };
    expect((await place.owner.send('POST', '/api/staff', cashier)).status).toBe(201);
    const till = async (role: 'owner' | 'manager' | 'waiter' | 'cashier' = 'cashier') => {
      const device = await place.till(role === 'cashier' ? 'waiter' : role, `Till ${randomUUID()}`);
      if (role === 'cashier') {
        const pin = { staffId: cashier.id, pin: cashier.pin };
        expect((await device.send('POST', '/api/staff-session', pin)).status).toBeLessThan(300);
      }
      return { ...as(device), deviceId: device.id };
    };
    /** Somebody new. All names made up. */
    const newGuest = async (name = 'Meera'): Promise<string> => {
      const id = randomUUID();
      expect((await place.owner.send('POST', '/api/customers', { id, name })).status).toBe(201);
      return id;
    };
    const deleteGuest = async (customerId: string) => {
      const res = await place.owner.send('POST', `/api/customers/${customerId}/delete`);
      expect(res.status).toBe(200);
    };
    /** A manager's PIN on this person's screen, for this record. */
    const approve = async (at: Pick<Person, 'send'>, recordId: string): Promise<string> => {
      const id = randomUUID();
      const res = await at.send('POST', '/api/approvals', {
        ...{ id, recordId, action: 'stamps.take_back' },
        ...{ staffId: place.people.manager, pin: world.pins.manager },
      });
      expect(res.status).toBe(201);
      return id;
    };

    /** What Billing and Payments would send. */
    const tell = (type: string, recordId: string, mayBegin = true) =>
      db.withTenant({ tenantId }, async (tx) => {
        await consumer.handlers.get(type)?.({
          ...{ tx, session: { tenantId }, mayBegin },
          event: { id: randomUUID(), type, recordId } as never,
          callDock: ((id: string) =>
            ({ billing: billing.calls, payments: payments.calls })[id]) as never,
        });
      });
    /** A bill of so much, paid unless told. */
    const bill = (
      totalPaise: number,
      { paid = true, ...changes }: Partial<BillSummary> & { paid?: boolean } = {},
    ): string => {
      const { billId } = billing.setBill({
        ...{ billId: randomUUID(), totalPaise, day: businessDate(clock.now) },
        ...changes,
      });
      if (paid) payments.paid.add(billId);
      return billId;
    };
    const changeBill = async (billId: string, changes: Partial<BillSummary>) => {
      billing.setBill({ billId, ...changes });
      await tell('billing.bill.changed', billId);
    };
    /** A bill that takes the place of another. */
    const correct = async (from: string, totalPaise: number): Promise<string> => {
      const replaces = [from, ...(billing.bills.get(from)?.replaces ?? [])];
      const billId = bill(totalPaise, { replaces });
      billing.setBill({ billId: from, isVoid: true, replacedBy: billId });
      await tell('billing.bill.changed', from);
      return billId;
    };
    const rows = <T extends object>(table: string) =>
      superuser<T>(`SELECT * FROM dk_games_${table} WHERE tenant_id = $1`, [tenantId]);
    const link = async (customerId: string): Promise<{ place: string; guest: string }> =>
      owner.ok('POST', `/guests/${(await owner.guest(customerId)).memberId}/link`, {});
    const placeCode = async (): Promise<string> => {
      const [row] = await superuser<{ code: string }>(
        `SELECT code FROM public_codes WHERE tenant_id = $1 LIMIT 1`,
        [tenantId],
      );
      return row?.code ?? '';
    };
    /** What a phone without a sign-in gets. */
    const open = (placeOf: string, path: string) =>
      world.app.request(`/api/public/${placeOf}/docks/games/${path}`);
    return {
      ...place,
      ...{ owner, turn, play, till, newGuest, deleteGuest, approve, tell },
      ...{ bill, changeBill, correct, rows, link, open, placeCode },
    };
  }

  return {
    ...{ cluster, clock, dock, restaurant, superuser, setSwitch },
    get: () => world,
    billing: () => billing,
    payments: () => payments,
  };
}
