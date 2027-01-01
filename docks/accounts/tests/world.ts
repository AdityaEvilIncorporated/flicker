import { randomUUID } from 'node:crypto';
import { discoverDockMigrationDirs } from '@flicker/db';
import { testDatabases, withClient } from '@flicker/db/testing';
import { createDockCalls, mountDocks, oneTransactionAtATime } from '@flicker/dock-sdk';
import { standInDock } from '@flicker/dock-sdk/testing';
import {
  billingCalls,
  paymentsCalls,
  shiftsCalls,
  stockCalls,
  type CallAnswer,
} from '@flicker/schemas';
import { fakeBilling, fakePayments, makeFake, yes } from '@flicker/schemas/testing';
import { mountCustomers } from '@flicker/station/customers';
import { mountExport } from '@flicker/station/export';
import { createTestRestaurants } from '@flicker/station/testing';
import { afterAll, beforeAll, expect } from 'vitest';
import { createAccountsConsumer, createAccountsDock } from '../api/index';

/** Noon in India. */
export const NOON = new Date('2026-12-28T06:30:00Z');
export const DAY = '2026-12-28';
export const MONTH = '2026-12';
export const OTHERS = ['billing', 'payments', 'shifts', 'stock'] as const;
type Role = 'owner' | 'manager' | 'waiter' | 'cashier' | 'kitchen';
type Petty = Extract<
  CallAnswer<(typeof shiftsCalls)['listPettyCash']>,
  { ok: true }
>['value']['moves'][number];
type Purchase = Extract<
  CallAnswer<(typeof stockCalls)['listPurchases']>,
  { ok: true }
>['value']['purchases'][number];

/** Restaurants with Accounts on, on the real routes and database, and the rest pretended. */
export function accountsWorld() {
  const cluster = testDatabases({ extraDataMigrationDirs: discoverDockMigrationDirs() });
  const clock = { now: NOON };
  const now = () => clock.now;
  const dock = createAccountsDock({ now });
  const consumer = createAccountsConsumer(now);
  const petty: Petty[] = [];
  const purchases: Purchase[] = [];
  const within = (span: { fromDay: string; toDay: string }) => (one: { day: string }) =>
    one.day >= span.fromDay && one.day <= span.toDay;
  const fakes = {
    billing: fakeBilling(),
    payments: fakePayments(),
    shifts: makeFake(shiftsCalls, {
      listClosedShifts: () => yes({ shifts: [] }),
      listPettyCash: (span) => yes({ moves: petty.filter(within(span)) }),
    }),
    stock: makeFake(stockCalls, {
      listPurchases: (span) => yes({ purchases: purchases.filter(within(span)) }),
    }),
  };
  const others = [
    standInDock({ id: 'billing', number: 4, contract: billingCalls, calls: fakes.billing.calls }),
    standInDock({
      ...{ id: 'payments', number: 5 },
      ...{ contract: paymentsCalls, calls: fakes.payments.calls },
    }),
    standInDock({ id: 'shifts', number: 9, contract: shiftsCalls, calls: fakes.shifts.calls }),
    standInDock({ id: 'stock', number: 10, contract: stockCalls, calls: fakes.stock.calls }),
  ];
  const linked = createDockCalls([dock, ...others]);

  let world: ReturnType<typeof createTestRestaurants>;
  let db: ReturnType<typeof oneTransactionAtATime>;
  beforeAll(() => {
    world = createTestRestaurants(cluster);
    db = oneTransactionAtATime(world.dataDb);
    mountDocks(world.app, [dock, ...others], {
      controlDb: world.databases.control,
      dataDb: world.dataDb,
      resolveSession: world.staff.resolveTenantSession,
    });
    mountCustomers(world.app, world);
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
  function as(person: Sender) {
    const call = async (
      method: string,
      path: string,
      body?: unknown,
      recordId: string = randomUUID(),
    ) => {
      const to = path.startsWith('/api/') ? path : `/api/docks/accounts${path}`;
      const res = await person.send(method, to, body, recordId);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      return { status: res.status, body: (await res.json()) as any };
    };
    const ok = async (path: string, body: object, recordId?: string) => {
      const res = await call('POST', path, body, recordId);
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      return res.body;
    };
    const refused = async (path: string, body: object, recordId?: string) => {
      const res = await call('POST', path, body, recordId);
      expect(res.status, JSON.stringify(res.body)).toBe(409);
      return res.body.refusal.reason as string;
    };
    const get = async (path: string) => {
      const res = await call('GET', path);
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      return res.body;
    };
    return { send: person.send, call, ok, refused, get };
  }

  async function restaurant() {
    const place = await world.restaurant();
    const { tenantId } = place;
    // The pretend docks know one restaurant at a time.
    petty.length = 0;
    purchases.length = 0;
    for (const id of ['accounts', ...OTHERS]) {
      await setSwitch(tenantId, id, { approved: true, enabled: true });
    }
    const pins = {
      cashier: { id: randomUUID(), pin: '8264' },
      kitchen: { id: randomUUID(), pin: '9357' },
    };
    for (const role of ['cashier', 'kitchen'] as const) {
      const body = { ...pins[role], name: `The ${role}`, role };
      expect((await place.owner.send('POST', '/api/staff', body)).ok).toBe(true);
    }
    const boss = as(place.owner);
    const till = async (role: Role = 'cashier') => {
      const extra = role === 'cashier' || role === 'kitchen';
      const device = await place.till(extra ? 'waiter' : role, `Till ${randomUUID()}`);
      if (extra) {
        const { id: staffId, pin } = pins[role];
        const res = await device.send('POST', '/api/staff-session', { staffId, pin });
        expect(res.status).toBeLessThan(300);
      }
      return { ...as(device), staffId: extra ? pins[role].id : place.people[role] };
    };
    const approve = async (at: Sender, recordId: string, amountPaise: number) => {
      const id = randomUUID();
      const res = await at.send('POST', '/api/approvals', {
        ...{ id, recordId, amountPaise, action: 'credit.over_limit' },
        ...{ staffId: place.people.manager, pin: world.pins.manager },
      });
      expect(res.status).toBe(201);
      return id;
    };
    /** A customer who may pay later. All names are made up. */
    const customer = async (name = 'Meera', limitPaise = 100_000): Promise<string> => {
      const id = randomUUID();
      const res = await boss.call('POST', '/api/customers', { id, name }, id);
      expect(res.status, JSON.stringify(res.body)).toBe(201);
      await boss.ok(`/customers/${id}`, { limitPaise });
      return id;
    };
    /** A bill that Billing and Payments both know. */
    const bill = (totalPaise: number): string => {
      const billId = randomUUID();
      const { number } = fakes.billing.setBill({ billId, totalPaise });
      fakes.payments.bills.set(billId, {
        ...{ number, totalPaise, isVoid: false, paidPaise: 0, onAccountPaise: 0 },
      });
      return billId;
    };
    const session = { tenantId };
    const states = {
      accounts: 'on',
      billing: 'on',
      payments: 'on',
      shifts: 'on',
      stock: 'on',
    } as const;
    /** Billing says that something happened to a bill. */
    const hear = (billId: string, eventId: string = randomUUID()) =>
      db.withTenant(session, async (tx) => {
        const type = 'billing.bill.changed';
        const handler = consumer.handlers.get(type);
        if (handler === undefined) throw new Error('Nobody listens');
        await handler({
          ...{ tx, session, mayBegin: true },
          event: { id: eventId, type, recordId: billId, sentAt: clock.now },
          callDock: linked.from('accounts', { session, states, caller: { kind: 'event' }, tx }),
        });
      });
    const owes = async (customerId: string): Promise<number> =>
      (await boss.get(`/customers/${customerId}`)).account.owesPaise;
    /** Another outlet: its owner there, and a manager who belongs to it. */
    const second = async () => {
      const { outletId, owner: there, manager } = await place.openOutlet();
      return {
        outletId,
        boss: as(there),
        manager: { ...as(manager), staffId: manager.staffId, deviceId: manager.id },
      };
    };
    return { ...place, second, boss, till, approve, customer, bill, hear, owes };
  }
  return { cluster, clock, dock, fakes, petty, purchases, restaurant, setSwitch, get: () => world };
}
