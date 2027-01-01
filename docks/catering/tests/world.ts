import { randomUUID } from 'node:crypto';
import { discoverDockMigrationDirs } from '@flicker/db';
import { testDatabases, withClient } from '@flicker/db/testing';
import { createDockCalls, defineDock, mountDocks, oneTransactionAtATime } from '@flicker/dock-sdk';
import { standInDock } from '@flicker/dock-sdk/testing';
import { cateringCalls } from '@flicker/schemas';
import { mountCustomers } from '@flicker/station/customers';
import { mountExport } from '@flicker/station/export';
import { createDinerService } from '@flicker/station/public';
import { createTestRestaurants } from '@flicker/station/testing';
import { afterAll, beforeAll, beforeEach, expect } from 'vitest';
import { createCateringDock, type EventView } from '../api/index';

/** Noon in India, on a Monday. */
export const NOON = new Date('2027-01-04T06:30:00Z');
export const DAY = 86_400_000;
type Role = 'owner' | 'manager' | 'cashier' | 'waiter' | 'kitchen';

export const QUOTE = {
  ...{ title: 'Mehta wedding lunch', place: 'Lotus Hall, Test Road', day: '2027-01-20' },
  ...{ minute: 780, guests: 80, terms: 'Half in advance.', validUntil: '2027-01-10' },
  lines: [
    { name: 'Veg thali', note: 'No onion for 10', count: null, unitPaise: 45_000 },
    { name: 'Live counter', note: null, count: 2, unitPaise: 350_000 },
    { name: 'Gulab jamun', note: null, count: null, unitPaise: null },
  ],
  taxClass: 'gst_5',
};
/** What QUOTE comes to. */
export const TOTAL = 4_515_000;
export const pay = (amountPaise: number, more: object = {}) => ({
  ...{ id: randomUUID(), kind: 'payment', amountPaise, way: 'upi', day: '2027-01-04', ...more },
});

/** Restaurants with Catering on, on the real routes and database. */
export function cateringWorld() {
  const cluster = testDatabases({ extraDataMigrationDirs: discoverDockMigrationDirs() });
  const clock = { now: NOON };
  const dock = createCateringDock({ now: () => clock.now });
  const caller = standInDock({ id: 'caller', number: 90, contract: {}, calls: {} });
  const asker = defineDock({
    ...caller,
    manifest: { ...caller.manifest, usesDocks: ['catering'] },
  });
  const linked = createDockCalls([dock, asker]);
  let world: ReturnType<typeof createTestRestaurants>;
  let db: ReturnType<typeof oneTransactionAtATime>;
  beforeAll(() => {
    world = createTestRestaurants(cluster);
    db = oneTransactionAtATime(world.dataDb);
    const diners = createDinerService({
      databases: world.databases,
      secret: 'unit-test-placeholder-only-value-not-real',
    });
    diners.mount(world.app, { openDocks: async () => ['catering'] });
    mountDocks(world.app, [dock], {
      diners,
      controlDb: world.databases.control,
      dataDb: world.dataDb,
      resolveSession: world.staff.resolveTenantSession,
    });
    mountCustomers(world.app, world);
    mountExport(world.app, world);
  });
  beforeEach(() => void (clock.now = NOON));
  afterAll(() => world.close());

  const superuser = <T extends object>(text: string, values: unknown[] = []) =>
    withClient(
      cluster.url('postgres', 'data'),
      async (c) => (await c.query<T & Record<string, unknown>>(text, values)).rows,
    );
  const control = (text: string, values: unknown[]) =>
    withClient(cluster.url('postgres', 'control'), (c) => c.query(text, values));
  const setSwitch = async (
    tenantId: string,
    dockId: string,
    flags: { approved: boolean; enabled: boolean },
  ) => {
    await control(
      `INSERT INTO tenant_docks (tenant_id, dock_id, approved, enabled) VALUES ($1, $2, $3, $4)
       ON CONFLICT (tenant_id, dock_id) DO UPDATE SET approved = $3, enabled = $4`,
      [tenantId, dockId, flags.approved, flags.enabled],
    );
  };
  const endTrial = (tenantId: string) =>
    control(
      `UPDATE tenant_docks SET trial_ends_at = now() - interval '1 day' WHERE tenant_id = $1`,
      [tenantId],
    );

  type Sender = Pick<
    Awaited<ReturnType<ReturnType<typeof createTestRestaurants>['restaurant']>>['owner'],
    'send'
  >;
  function as(person: Sender) {
    const call = async (method: string, path: string, body?: object) => {
      const id = (body as { id?: string } | undefined)?.id;
      const res = await person.send(method, `/api/docks/catering${path}`, body, id);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      return { status: res.status, body: (await res.json()) as any, headers: res.headers };
    };
    const get = async (path: string) => {
      const res = await call('GET', path);
      expect(res.status, `${path} ${JSON.stringify(res.body)}`).toBe(200);
      return res.body;
    };
    /** Any change answers with the whole event. */
    const ok = async (path: string, body: object = {}): Promise<EventView> => {
      const res = await call('POST', path, body);
      expect(res.status, `${path} ${JSON.stringify(res.body)}`).toBe(200);
      return res.body.event;
    };
    const refused = async (path: string, body: object = {}): Promise<string> => {
      const res = await call('POST', path, body);
      expect(res.status, `${path} ${JSON.stringify(res.body)}`).toBe(409);
      return res.body.refusal.reason;
    };
    return { send: person.send, call, get, ok, refused };
  }

  async function restaurant({ gstin = '08ABCDE1234F1Z5' as string | null } = {}) {
    const place = await world.restaurant();
    const { tenantId } = place;
    await setSwitch(tenantId, 'catering', { approved: true, enabled: true });
    await control(
      `INSERT INTO tenant_legal (tenant_id, id, legal_name, address, gstin, fssai)
       VALUES ($1, $2, 'Made Up Foods', '1 Test Road, Jaipur 302001', $3, '12345678901234')`,
      [tenantId, randomUUID(), gstin],
    );
    const owner = as(place.owner);
    const till = async (role: Role) => {
      const hire = role === 'cashier' || role === 'kitchen';
      const device = await place.till(hire ? 'waiter' : role, `Till ${randomUUID().slice(0, 8)}`);
      if (hire) {
        const person = { staffId: randomUUID(), pin: role === 'cashier' ? '8264' : '9143' };
        const hired = { id: person.staffId, name: `The ${role}`, role, pin: person.pin };
        expect((await place.owner.send('POST', '/api/staff', hired)).status).toBe(201);
        expect((await device.send('POST', '/api/staff-session', person)).status).toBe(201);
      }
      return as(device);
    };
    const manager = await till('manager');
    /** The manager who works only there. */
    const openSecond = async () => as((await place.openOutlet()).manager);
    let phones = 0;
    /** All names and numbers are made up. */
    const customer = async (name = 'Meera') => {
      const id = randomUUID();
      const phone = `90000${String((phones += 1)).padStart(5, '0')}`;
      const res = await place.owner.send('POST', '/api/customers', { id, name, phone });
      expect(res.status).toBe(201);
      return id;
    };
    const added = async (changes: object = {}): Promise<EventView> =>
      manager.ok('/events', {
        ...{ id: randomUUID(), versionId: randomUUID(), customerId: await customer() },
        ...{ ...QUOTE, ...changes },
      });
    const newestOf = (event: EventView) => {
      const newest = event.versions.at(-1);
      if (newest === undefined) throw new Error('missing');
      const { id, number, revision } = newest;
      return { id, number, seen: { number, revision } };
    };
    const send = (event: EventView) => {
      const { id: versionId, seen } = newestOf(event);
      return manager.ok(`/events/${event.id}/send`, { versionId, seen });
    };
    /** The customer's phone without a sign-in, on the address they were sent. */
    const phoneOf = async (event: EventView, by = manager) => {
      const res = await by.call('POST', `/events/${event.id}/link`, {});
      expect(res.status).toBe(200);
      const link = res.body as { place: string; event: string; phone: string; title: string };
      const page = async () => {
        const at = `/api/public/${link.place}/docks/catering/events/${link.event}`;
        const answer = await world.app.request(at);
        return {
          status: answer.status,
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          body: (await answer.json()) as any,
          headers: answer.headers,
        };
      };
      const post = async (path: string, body: object, id: string = randomUUID()) => {
        const headers = {
          ...{ origin: 'https://app.flicker.example.com', 'content-type': 'application/json' },
          'x-record-id': id,
        };
        const begun = await world.app.request('/api/visits', {
          ...{ method: 'POST', headers: { ...headers, 'x-record-id': randomUUID() } },
          body: JSON.stringify({ code: link.place }),
        });
        expect(begun.status).toBe(201);
        const { visitId } = (await begun.json()) as { visitId: string };
        const cookie = (begun.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
        const answer = await world.app.request(`/api/visits/${visitId}/docks/catering${path}`, {
          ...{ method: 'POST', headers: { ...headers, cookie } },
          body: JSON.stringify({ id, event: link.event, name: 'Meera Mehta', ...body }),
        });
        const said = (await answer.json()) as { refusal?: { reason: string } };
        return said.refusal?.reason ?? answer.status;
      };
      return {
        ...{ link, page, post },
        agree: (versionId: string, id?: string) => post('/agree', { versionId }, id),
        change: (versionId: string, text: string, id?: string) =>
          post('/change', { versionId, text }, id),
      };
    };
    /** Sent and agreed to. */
    const booked = async (changes: object = {}): Promise<EventView> => {
      const event = await send(await added(changes));
      expect(await (await phoneOf(event)).agree(newestOf(event).id)).toBe(200);
      return (await manager.get(`/events/${event.id}`)).event;
    };
    const rows = <T extends object>(table: string) =>
      superuser<T>(`SELECT * FROM dk_catering_${table} WHERE tenant_id = $1`, [tenantId]);
    const states = { catering: 'on', caller: 'on' } as const;
    return {
      ...{
        ...place,
        owner,
        manager,
        till,
        customer,
        added,
        newestOf,
        send,
        openSecond,
        phoneOf,
        booked,
        rows,
      },
      forget: async (customerId: string) =>
        expect((await place.owner.send('POST', `/api/customers/${customerId}/delete`)).status).toBe(
          200,
        ),
      ask: linked.from('caller', {
        ...{ session: { tenantId }, states, caller: { kind: 'event' }, db },
      })('catering', cateringCalls),
    };
  }
  return { cluster, clock, dock, restaurant, superuser, setSwitch, endTrial, get: () => world };
}
