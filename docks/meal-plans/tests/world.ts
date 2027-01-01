import { randomUUID } from 'node:crypto';
import { discoverDockMigrationDirs } from '@flicker/db';
import { testDatabases, withClient } from '@flicker/db/testing';
import { mountDocks } from '@flicker/dock-sdk';
import { standInDock } from '@flicker/dock-sdk/testing';
import { paymentsCalls } from '@flicker/schemas';
import { fakePayments } from '@flicker/schemas/testing';
import { mountCustomers } from '@flicker/station/customers';
import { mountExport } from '@flicker/station/export';
import { createDinerService } from '@flicker/station/public';
import { createTestRestaurants } from '@flicker/station/testing';
import { afterAll, beforeAll, beforeEach, expect } from 'vitest';
import { createMealPlansDock, type GuestView } from '../api/index';

/** One in the afternoon in India. */
export const LUNCH = new Date('2026-12-28T07:30:00Z');
export const TODAY = '2026-12-28';
export const PLAN = {
  ...{ name: 'Monthly lunch', meals: 30, times: ['lunch', 'dinner'], days: 30 },
  ...{ pricePaise: 300_000, active: true },
};
type Role = 'owner' | 'manager' | 'waiter' | 'cashier' | 'kitchen';

/** Restaurants with the dock on, on the real routes and database. */
export function mealPlansWorld() {
  const cluster = testDatabases({ extraDataMigrationDirs: discoverDockMigrationDirs() });
  const clock = { now: LUNCH };
  const dock = createMealPlansDock({ now: () => clock.now });
  /** A pretend Payments, off until a test turns it on. */
  const payments = fakePayments();
  /** The sales whose cash was a mistake. */
  const undone: string[] = [];
  const besides = standInDock({
    ...{ id: 'payments', number: 4, contract: paymentsCalls },
    calls: {
      ...payments.calls,
      recordCash: (input) => {
        if (input.undoes !== undefined) undone.push(input.undoes);
        return payments.calls.recordCash(input);
      },
    },
  });
  const switches = new Map<string, boolean>();
  let world: ReturnType<typeof createTestRestaurants>;
  beforeAll(() => {
    world = createTestRestaurants(cluster);
    const diners = createDinerService({
      databases: world.databases,
      secret: 'unit-test-placeholder-only-value-not-real',
    });
    diners.mount(world.app, {
      openDocks: async ({ tenantId }) => (switches.get(tenantId) ? ['meal-plans'] : []),
    });
    mountDocks(world.app, [dock, besides], {
      diners,
      controlDb: world.databases.control,
      dataDb: world.dataDb,
      resolveSession: world.staff.resolveTenantSession,
    });
    mountCustomers(world.app, world);
    mountExport(world.app, world);
  });
  beforeEach(() => {
    clock.now = LUNCH;
    payments.otherCash.length = 0;
    undone.length = 0;
  });
  afterAll(async () => {
    await world.close();
  });

  const control = (text: string, values: unknown[]) =>
    withClient(cluster.url('postgres', 'control'), (c) => c.query(text, values));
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
    if (dockId === 'meal-plans') switches.set(tenantId, flags.approved && flags.enabled);
    await control(
      `INSERT INTO tenant_docks (tenant_id, dock_id, approved, enabled) VALUES ($1, $2, $3, $4)
       ON CONFLICT (tenant_id, dock_id) DO UPDATE SET approved = $3, enabled = $4`,
      [tenantId, dockId, flags.approved, flags.enabled],
    );
  };

  type Sender = Pick<
    Awaited<ReturnType<ReturnType<typeof createTestRestaurants>['restaurant']>>['owner'],
    'send'
  >;
  function as(person: Sender) {
    const call = async (method: string, path: string, body?: unknown) => {
      const res = await person.send(method, `/api/docks/meal-plans${path}`, body);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      return { status: res.status, body: (await res.json()) as any };
    };
    const ok = async (path: string, body: object) => {
      const res = await call('POST', path, body);
      expect(res.status, `${path} ${JSON.stringify(res.body)}`).toBe(200);
      return res.body;
    };
    const get = async (path: string) => {
      const res = await call('GET', path);
      expect(res.status, `${path} ${JSON.stringify(res.body)}`).toBe(200);
      return res.body;
    };
    const refused = async (path: string, body: object): Promise<string> => {
      const res = await call('POST', path, body);
      expect(res.status, `${path} ${JSON.stringify(res.body)}`).toBe(409);
      return res.body.refusal.reason;
    };
    const mealBody = (guestId: string, more: object = {}) => ({
      ...{ id: randomUUID() as string, guestId, time: 'lunch' },
      ...more,
    });
    return {
      ...{ send: person.send, call, ok, get, refused, mealBody },
      guest: async (id: string): Promise<GuestView> => (await get(`/guests/${id}`)).guest,
      meal: async (guestId: string, more: object = {}) => {
        const body = mealBody(guestId, more);
        return { ...((await ok('/meals', body)) as { guest: GuestView }), id: body.id };
      },
    };
  }

  async function restaurant() {
    const place = await world.restaurant();
    const { tenantId } = place;
    const turn = (enabled: boolean) =>
      setSwitch(tenantId, 'meal-plans', { approved: true, enabled });
    await turn(true);
    const owner = as(place.owner);

    const till = async (role: Role = 'cashier') => {
      const extra = role === 'cashier' || role === 'kitchen';
      const device = await place.till(extra ? 'waiter' : role, `Till ${randomUUID()}`);
      if (extra) {
        const hired = { id: randomUUID(), name: `The ${role}`, role, pin: '8264' };
        expect((await place.owner.send('POST', '/api/staff', hired)).status).toBe(201);
        const pin = { staffId: hired.id, pin: hired.pin };
        expect((await device.send('POST', '/api/staff-session', pin)).status).toBe(201);
      }
      return as(device);
    };
    const plan = async (more: object = {}) => {
      const body = { id: randomUUID() as string, ...PLAN, ...more };
      await owner.ok('/plans', body);
      return body;
    };
    /** Somebody new. All names made up. */
    const newGuest = async (more: object = { name: 'Meera' }) => {
      const id = randomUUID();
      const added = await place.owner.send('POST', '/api/customers', { id, ...more });
      expect(added.status).toBeLessThan(300);
      const { guest } = await owner.ok('/guests', { id: randomUUID(), customerId: id });
      return guest as GuestView;
    };
    const sale = (guestId: string, of: { id: string; pricePaise: number }, more: object = {}) => ({
      ...{ id: randomUUID() as string, guestId, planId: of.id, pricePaise: of.pricePaise },
      ...{ paidHow: 'upi', firstDay: clock.now.toISOString().slice(0, 10) },
      ...more,
    });
    /** A guest who paid for a plan today. */
    const sold = async (terms: object = {}, person?: object, more: object = {}) => {
      const offer = await plan(terms);
      const { guestId, customerId } = await newGuest(person);
      const body = sale(guestId, offer, more);
      await owner.ok('/passes', body);
      return { guestId, customerId, passId: body.id, planId: offer.id };
    };
    /** A manager's PIN on this person's screen, for this one record. */
    const approve = async (at: Sender, recordId: string, amountPaise?: number) => {
      const id = randomUUID();
      const res = await at.send('POST', '/api/approvals', {
        ...{ id, staffId: place.people.manager, pin: world.pins.manager },
        ...{ action: 'meals.correct', recordId },
        ...(amountPaise === undefined ? {} : { amountPaise }),
      });
      expect(res.status).toBe(201);
      return id;
    };
    const deleteCustomer = async (id: string) =>
      expect((await place.owner.send('POST', `/api/customers/${id}/delete`)).status).toBe(200);
    const rows = <T extends object>(table: string) =>
      superuser<T>(`SELECT * FROM dk_meal_plans_${table} WHERE tenant_id = $1`, [tenantId]);
    /** What a phone without a sign-in gets. */
    const open = (placeCode: string, guestCode: string) =>
      world.app.request(`/api/public/${placeCode}/docks/meal-plans/guests/${guestCode}`);
    return {
      ...{ ...place, owner, turn, till, plan, newGuest, sale, sold, approve, deleteCustomer },
      ...{ rows, open },
    };
  }
  const later = (days: number, from = LUNCH) =>
    void (clock.now = new Date(from.getTime() + days * 86_400_000));
  return {
    cluster,
    clock,
    otherCash: payments.otherCash,
    undone,
    later,
    dock,
    restaurant,
    superuser,
    control,
    setSwitch,
    get: () => world,
  };
}
