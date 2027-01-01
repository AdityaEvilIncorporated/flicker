import { randomUUID } from 'node:crypto';
import { discoverDockMigrationDirs } from '@flicker/db';
import { testDatabases, withClient } from '@flicker/db/testing';
import { createDockCalls, defineDock, mountDocks, oneTransactionAtATime } from '@flicker/dock-sdk';
import { standInDock } from '@flicker/dock-sdk/testing';
import {
  billingCalls,
  ordersCalls,
  paymentsCalls,
  qrCalls,
  type OrderLine,
} from '@flicker/schemas';
import { fakeBilling, fakeOrders, fakeQr } from '@flicker/schemas/testing';
import { mountExport } from '@flicker/station/export';
import { createOfflineService } from '@flicker/station/offline/server';
import { createTestRestaurants } from '@flicker/station/testing';
import type { StaffPrincipal } from '@flicker/station/staff';
import { afterAll, beforeAll, expect } from 'vitest';
import {
  createPaymentsDock,
  paymentsConsumer,
  paymentsSyncKinds,
  type BillMoney,
} from '../api/index';

/** Noon in India. */
export const NOON = new Date('2026-12-28T06:30:00Z');
type Role = 'owner' | 'manager' | 'waiter' | 'cashier' | 'kitchen';

/** Restaurants with Payments on, on the real routes and database, beside pretend bills and orders. */
export function paymentsWorld() {
  const cluster = testDatabases({ extraDataMigrationDirs: discoverDockMigrationDirs() });
  const clock = { now: NOON };
  const dock = createPaymentsDock({ now: () => clock.now });
  const [billing, orders, qr] = [fakeBilling(), fakeOrders(), fakeQr()];
  const docks = [
    dock,
    standInDock({ id: 'billing', number: 3, contract: billingCalls, calls: billing.calls }),
    standInDock({ id: 'orders', number: 2, contract: ordersCalls, calls: orders.calls }),
    standInDock({ id: 'qr', number: 8, contract: qrCalls, calls: qr.calls }),
  ];
  const caller = standInDock({ id: 'caller', number: 90, contract: {}, calls: {} });
  const asker = defineDock({
    ...caller,
    manifest: { ...caller.manifest, usesDocks: ['payments'] },
  });
  const linked = createDockCalls([...docks, asker]);
  const ON = { caller: 'on', payments: 'on', billing: 'on', orders: 'on', qr: 'on' } as const;

  let world: ReturnType<typeof createTestRestaurants>;
  let db: ReturnType<typeof oneTransactionAtATime>;
  beforeAll(() => {
    world = createTestRestaurants(cluster);
    db = oneTransactionAtATime(world.dataDb);
    mountDocks(world.app, docks, {
      controlDb: world.databases.control,
      dataDb: world.dataDb,
      resolveSession: world.staff.resolveTenantSession,
    });
    mountExport(world.app, world);
    createOfflineService({
      databases: { control: world.databases.control, data: db },
      auth: { readSession: async () => null, endSession: async () => undefined },
      secret: 'unit-test-placeholder-only-value-not-real',
      kinds: paymentsSyncKinds,
      dockStates: async () => ({ payments: true, billing: true, orders: true, qr: true }),
      callsFor: (dockId, session, tx, { maker }) =>
        linked.from(dockId, {
          ...{ session, db, tx, states: ON },
          caller: { kind: 'staff', principal: maker },
        }),
    }).mount(world.app);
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
  function as(person: Sender) {
    const call = async (method: string, path: string, body?: unknown, recordId?: string) => {
      const res = await person.send(method, `/api/docks/payments${path}`, body, recordId);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      return { status: res.status, headers: res.headers, body: (await res.json()) as any };
    };
    const ok = async (path: string, body: object, recordId?: string): Promise<BillMoney> => {
      const res = await call('POST', path, body, recordId);
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      return res.body.bill;
    };
    const refused = async (path: string, body: object, recordId?: string) => {
      const res = await call('POST', path, body, recordId);
      expect(res.status, JSON.stringify(res.body)).toBe(409);
      return res.body.refusal;
    };
    const get = async (path: string) => {
      const res = await call('GET', path);
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      return res.body;
    };
    return {
      ...{ send: person.send, call, ok, refused, get },
      read: async (billId: string): Promise<BillMoney> => (await get(`/bills/${billId}`)).bill,
      pay: (billId: string, amountPaise: number, changes: object = {}, recordId?: string) =>
        ok('/payments', payment(billId, amountPaise, changes), recordId),
      reverse: (paymentId: string, approvalId: string | null = null, recordId?: string) =>
        ok(`/payments/${paymentId}/reverse`, { reason: 'Wrong amount', approvalId }, recordId),
    };
  }

  async function restaurant() {
    const place = await world.restaurant();
    const { tenantId } = place;
    for (const id of ['payments', 'billing', 'orders', 'qr']) {
      await setSwitch(tenantId, id, { approved: true, enabled: true });
    }
    const pins = {
      cashier: { id: randomUUID(), pin: '8264' },
      kitchen: { id: randomUUID(), pin: '9357' },
    };
    for (const role of ['cashier', 'kitchen'] as const) {
      const { id, pin } = pins[role];
      const body = { id, name: `The ${role}`, role, pin };
      expect((await place.owner.send('POST', '/api/staff', body)).ok).toBe(true);
    }
    const till = async (role: Role = 'cashier') => {
      const extra = role === 'cashier' || role === 'kitchen';
      const device = await place.till(extra ? 'waiter' : role, `Till ${randomUUID()}`);
      if (extra) {
        const { id: staffId, pin } = pins[role];
        const res = await device.send('POST', '/api/staff-session', { staffId, pin });
        expect(res.status).toBeLessThan(300);
      }
      return { ...as(device), deviceId: device.id };
    };
    const approve = async (at: Sender, recordId: string, amountPaise: number) => {
      const id = randomUUID();
      const res = await at.send('POST', '/api/approvals', {
        ...{ id, recordId, amountPaise, action: 'payments.reverse' },
        ...{ staffId: place.people.manager, pin: world.pins.manager },
      });
      expect(res.status).toBe(201);
      return id;
    };
    /** Without internet: whoever is signed in on this device now makes payments with this. */
    const offline = async (at: Sender) => {
      const { pass } = (await (await at.send('POST', '/api/offline/start', {})).json()) as {
        pass: string;
      };
      return async (billId: string, amountPaise: number, changes: object = {}) => {
        const body = { ...given(amountPaise), billId, ...changes };
        const record = {
          ...{ id: randomUUID(), kind: 'payments.payment.take', pass },
          ...{ madeAt: new Date().toISOString(), body: JSON.stringify(body) },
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
    /** What Billing would send. */
    const billEvent = (what: 'issued' | 'changed', recordId: string) =>
      db.withTenant({ tenantId }, async (tx) => {
        const handler = paymentsConsumer.handlers.get(`billing.bill.${what}`);
        const event = { id: randomUUID(), type: `billing.bill.${what}`, recordId };
        await handler?.({
          ...{ tx, session: { tenantId }, event: event as never, mayBegin: true },
          callDock: ((id: string) =>
            ({ billing: billing.calls, orders: orders.calls, qr: qr.calls })[id]) as never,
        });
      });
    const events = async () =>
      (
        await superuser<{ record_id: string }>(
          `SELECT record_id FROM events WHERE tenant_id = $1 AND type = 'payments.bill.paid' ORDER BY sent_at`,
          [tenantId],
        )
      ).map((e) => e.record_id);
    /** A bill of Rs 500, or as told. */
    const bill = (changes: Parameters<typeof billing.setBill>[0] | object = {}) =>
      billing.setBill({ billId: randomUUID(), outletId: place.outletId, ...changes });
    return {
      ...{ ...place, till, approve, offline, billEvent, events, bill },
      money: as(place.owner),
      ask: linked.from('caller', {
        ...{ session: { tenantId }, states: ON, caller: { kind: 'event' }, db },
      })('payments', paymentsCalls),
      /** As another dock asks while somebody uses it. */
      askAs: (who: {
        staffId: string;
        deviceId: string;
        role: StaffPrincipal['role'];
        outletId?: string;
      }) =>
        linked.from('caller', {
          ...{ session: { tenantId, outletId: who.outletId }, states: ON, db },
          caller: {
            kind: 'staff',
            principal: {
              ...{ kind: 'staff', tenantId, staffId: who.staffId, role: who.role },
              device: { id: who.deviceId },
            } as StaffPrincipal,
          },
        })('payments', paymentsCalls),
      turn: (dockId: string, enabled: boolean) =>
        setSwitch(tenantId, dockId, { approved: true, enabled }),
    };
  }

  return {
    cluster,
    clock,
    dock,
    billing,
    orders,
    qr,
    restaurant,
    superuser,
    setSwitch,
    get: () => world,
  };
}

const given = (amountPaise: number) => ({
  ...{ method: 'cash', amountPaise, tenderedPaise: null, reference: null, shareIndex: null },
});
/** Cash, and exactly what is to pay. */
export const payment = (billId: string, amountPaise: number, changes: object = {}) => ({
  ...{ billId, ...given(amountPaise), duePaise: amountPaise, more: false },
  ...changes,
});

export const orderLine = (linePaise: number): OrderLine => ({
  ...{ lineId: randomUUID(), itemId: null, categoryId: null, name: 'Thali', variantName: null },
  ...{ choices: [], parts: [], amount: { unit: 'piece', count: 1 }, unitPaise: linePaise },
  ...{ linePaise, taxClass: 'gst_5', note: null, course: null, hold: false },
});
