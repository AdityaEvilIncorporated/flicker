import { randomUUID } from 'node:crypto';
import { discoverDockMigrationDirs } from '@flicker/db';
import { testDatabases, withClient } from '@flicker/db/testing';
import { createDockCalls, defineDock, mountDocks, oneTransactionAtATime } from '@flicker/dock-sdk';
import { standInDock } from '@flicker/dock-sdk/testing';
import {
  billingCalls,
  ordersCalls,
  paymentsCalls,
  rewardsCalls,
  type BillSummary,
  type DockCallSet,
} from '@flicker/schemas';
import { fakeBilling, fakeOrders, fakePayments } from '@flicker/schemas/testing';
import { mountCustomers } from '@flicker/station/customers';
import { mountExport } from '@flicker/station/export';
import { createDinerService } from '@flicker/station/public';
import { createTestRestaurants } from '@flicker/station/testing';
import { afterAll, beforeAll, beforeEach, expect } from 'vitest';
import { createRewardsConsumer, createRewardsDock, type MemberView } from '../api/index';

/** Noon in India, on a Monday. */
export const NOON = new Date('2026-12-28T06:30:00Z');
/** One point for each Rs 10, worth 50 paise. */
export const RULES = {
  active: true,
  earnPaise: 1_000,
  pointPaise: 50,
  ends: { kind: 'never' } as object,
};
const OFFER = { kind: 'automatic', active: true, name: 'Ten percent off' };

/** Restaurants with the dock on, on the real routes and database, beside pretend docks. */
export function rewardsWorld() {
  const cluster = testDatabases({ extraDataMigrationDirs: discoverDockMigrationDirs() });
  const clock = { now: NOON };
  const now = () => clock.now;
  /** Who may sell prepaid credit. */
  const sellers = new Set<string>();
  const dock = createRewardsDock({ now, mayHaveCredit: (tenantId) => sellers.has(tenantId) });
  const consumer = createRewardsConsumer({ now });
  let [orders, billing, payments] = [fakeOrders(), fakeBilling(), fakePayments()];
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
      ...{ id: 'payments', number: 4, contract: paymentsCalls },
      calls: ofNow(paymentsCalls, () => payments.calls),
    }),
  ];
  const caller = standInDock({ id: 'caller', number: 90, contract: {}, calls: {} });
  const asker = defineDock({
    ...caller,
    manifest: { ...caller.manifest, usesDocks: ['rewards'] },
  });
  const linked = createDockCalls([...docks, asker]);

  let world: ReturnType<typeof createTestRestaurants>;
  let db: ReturnType<typeof oneTransactionAtATime>;
  beforeAll(() => {
    world = createTestRestaurants(cluster);
    db = oneTransactionAtATime(world.dataDb);
    const diners = createDinerService({
      databases: world.databases,
      secret: 'unit-test-placeholder-only-value-not-real',
    });
    diners.mount(world.app, { openDocks: async () => ['rewards'] });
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
    [orders, billing, payments] = [fakeOrders(), fakeBilling(), fakePayments()];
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
  /** What one person does with rewards. */
  function as(person: Sender) {
    const call = async (method: string, path: string, body?: unknown) => {
      const res = await person.send(method, `/api/docks/rewards${path}`, body);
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
    const pickBody = (subtotalPaise: number, what: object, about: object = {}) => ({
      ...{ id: randomUUID(), subtotalPaise, what },
      ...about,
    });
    return {
      ...{ send: person.send, call, ok, refused },
      guest: async (customerId: string): Promise<MemberView> =>
        (await ok('POST', '/guests/find', { customerId })).guest,
      /** Notes whose bill it was. */
      note: async (
        customerId: string,
        billId: string,
      ): Promise<{ visitId: string; guest: MemberView }> =>
        ok('POST', '/visits', { id: randomUUID(), customerId, billId }),
      choices: (subtotalPaise: number, about: object = {}) =>
        ok('POST', '/choices', { subtotalPaise, ...about }),
      pick: async (subtotalPaise: number, what: object, about: object = {}) =>
        (await ok('POST', '/picks', pickBody(subtotalPaise, what, about))).pick as Pick_,
      cannotPick: (subtotalPaise: number, what: object, about: object = {}) =>
        refused('/picks', pickBody(subtotalPaise, what, about)),
    };
  }
  type Person = ReturnType<typeof as>;
  interface Pick_ {
    readonly pickId: string;
    readonly name: string;
    readonly type: 'percent' | 'amount';
    readonly value: number;
    readonly amountPaise: number;
    readonly subtotalPaise: number;
  }

  async function restaurant({
    rules = {},
    docks: on = ['billing', 'payments', 'orders'],
  }: { rules?: object | null; docks?: string[] } = {}) {
    const place = await world.restaurant();
    const { tenantId } = place;
    const turn = (dockId: string, enabled: boolean) =>
      setSwitch(tenantId, dockId, { approved: true, enabled });
    for (const dockId of ['rewards', ...on]) await turn(dockId, true);
    const owner = as(place.owner);
    const setRules = (changes: object = {}) =>
      owner.ok('POST', '/points', { id: randomUUID(), ...RULES, ...changes });
    if (rules !== null) await setRules(rules);
    /** A new offer, or new terms for the one that is named. */
    const offer = async (terms: object, offerId: string = randomUUID()): Promise<string> => {
      const body = { id: randomUUID(), ...OFFER, ...terms };
      await owner.ok('POST', `/offers/${offerId}`, body);
      return offerId;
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
    const approve = async (
      at: Pick<Person, 'send'>,
      recordId: string,
      about: object = { action: 'stamps.take_back' },
    ): Promise<string> => {
      const id = randomUUID();
      const res = await at.send('POST', '/api/approvals', {
        ...{ id, recordId, ...about },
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
      const { billId } = billing.setBill({ billId: randomUUID(), totalPaise, ...changes });
      if (paid) payments.paid.add(billId);
      const paidPaise = paid ? totalPaise : 0;
      payments.bills.set(billId, {
        ...{ number: 'A/2627/1', isVoid: false, totalPaise, paidPaise, onAccountPaise: 0 },
      });
      return billId;
    };
    const changeBill = async (billId: string, changes: Partial<BillSummary>) => {
      billing.setBill({ billId, ...changes });
      await tell('billing.bill.changed', billId);
    };
    /** A bill that takes the place of another. */
    const correct = async (from: string, totalPaise: number, pick?: Pick_): Promise<string> => {
      const before = billing.bills.get(from);
      const billId = randomUUID();
      const replaces = [from, ...(before?.replaces ?? [])];
      if (pick !== undefined) expect(await putOn(pick, billId, replaces)).toBe('ok');
      billing.setBill({ billId, totalPaise, replaces });
      billing.setBill({ billId: from, isVoid: true, replacedBy: billId });
      payments.paid.add(billId);
      await tell('billing.bill.changed', from);
      await tell('billing.bill.issued', billId);
      return billId;
    };

    const source = {
      ...{ session: { tenantId }, db },
      states: { caller: 'on', rewards: 'on', billing: 'on', payments: 'on', orders: 'on' },
    } as const;
    /** What Follow-ups asks by itself, with the message that tells the guest. */
    const asServer = linked.from('caller', { ...source, caller: { kind: 'event' } })(
      ...(['rewards', rewardsCalls] as const),
    );
    const endGift = (code: string) => asServer.endGift({ changeId: randomUUID(), code });
    const give = (customerId: string, changes: object = {}) =>
      asServer.giveGift({
        ...{ changeId: randomUUID(), customerId, name: '20% off', lastDay: '2027-01-11' },
        ...{ discount: { type: 'percent', value: 20 }, mostPaise: null, minSpendPaise: null },
        ...changes,
      });
    /** The code of a new gift. */
    const giveCode = async (customerId: string, changes: object = {}): Promise<string> => {
      const answer = await give(customerId, changes);
      if (!answer.ok) throw new Error(answer.refusal.reason);
      return answer.value.code;
    };
    const ask = linked.from('caller', {
      ...source,
      caller: {
        kind: 'staff',
        principal: {
          ...{ kind: 'staff', tenantId, staffId: cashier.id, role: 'cashier' },
          ...{ name: cashier.name, device: { id: randomUUID() } },
        } as never,
      },
    })('rewards', rewardsCalls);
    /** What Billing asks while it saves a bill. `ok`, or why not. */
    const putOn = async (
      pick: Pick_,
      billId: string,
      replaces: string[] = [],
      changes: object = {},
    ): Promise<string> => {
      const answer = await ask.useOffer({
        ...{ changeId: randomUUID(), pickId: pick.pickId, billId, replaces, orderIds: [] },
        ...{ subtotalPaise: pick.subtotalPaise },
        discount: { type: pick.type, value: pick.value },
        ...changes,
      });
      return answer.ok ? 'ok' : answer.refusal.reason;
    };
    /** Makes a paid bill with this offer on it, as Billing does. */
    const billWith = async (pick: Pick_, about: { paid?: boolean } = {}): Promise<string> => {
      const billId = randomUUID();
      expect(await putOn(pick, billId)).toBe('ok');
      bill(pick.subtotalPaise - pick.amountPaise, { billId, ...about });
      await tell('billing.bill.issued', billId);
      return billId;
    };
    const rows = <T extends object>(table: string) =>
      superuser<T>(`SELECT * FROM dk_rewards_${table} WHERE tenant_id = $1`, [tenantId]);
    const link = async (customerId: string): Promise<{ place: string; guest: string }> =>
      owner.ok('POST', `/guests/${(await owner.guest(customerId)).memberId}/link`, {});
    /** What a phone without a sign-in gets. */
    const open = (placeCode: string, guestCode: string) =>
      world.app.request(`/api/public/${placeCode}/docks/rewards/guests/${guestCode}`);
    return {
      ...place,
      ...{ owner, turn, setRules, offer, till, newGuest, deleteGuest, approve, tell },
      ...{ bill, changeBill, correct, putOn, billWith, give, giveCode, endGift, rows, link, open },
    };
  }

  return {
    ...{ cluster, clock, dock, sellers, restaurant, superuser, setSwitch },
    get: () => world,
    billing: () => billing,
    payments: () => payments,
    orders: () => orders,
  };
}
