import { randomUUID } from 'node:crypto';
import { discoverDockMigrationDirs } from '@flicker/db';
import { testDatabases, withClient } from '@flicker/db/testing';
import { mountDocks, oneTransactionAtATime } from '@flicker/dock-sdk';
import { standInDock } from '@flicker/dock-sdk/testing';
import { rewardsCalls } from '@flicker/schemas';
import { fakePunchCard, fakeRewards } from '@flicker/schemas/testing';
import { mountCustomers } from '@flicker/station/customers';
import { mountExport } from '@flicker/station/export';
import { createDinerService } from '@flicker/station/public';
import { createTestRestaurants } from '@flicker/station/testing';
import { afterAll, beforeAll, beforeEach, expect } from 'vitest';
import {
  createFollowUpsConsumer,
  createFollowUpsDock,
  openChat,
  type GuestView,
  type WhatsAppView,
} from '../api/index';
import { FIRST_WORDS } from '../rules';

/** Noon in India, on a Monday. */
export const NOON = new Date('2026-12-28T06:30:00Z');
export const HOUR = 3_600_000;
export const DAY = 24 * HOUR;
const TIMES = { thank_you: { afterHours: 3 }, win_back: { afterDays: 45 }, birthday: {} };
type Kind = keyof typeof TIMES;
export interface Listed {
  readonly guestId: string;
  readonly kind: Kind;
  readonly about: string;
  readonly name: string | null;
}

/** Restaurants with the dock on, on the real routes and database. */
export function followUpsWorld() {
  const cluster = testDatabases({ extraDataMigrationDirs: discoverDockMigrationDirs() });
  const clock = { now: NOON };
  /** Restaurants for which the shared number may send, as the server tells it. */
  const numbers = new Map<string, Partial<WhatsAppView>>();
  const whatsApp = async (tenantId: string): Promise<WhatsAppView> => ({
    ...{ phone: '+91 90000 99999', name: 'Sample Messages', limit: 0, sent: 0, stuck: false },
    texts: { thank_you: 'approved', win_back: 'approved', birthday: 'approved' },
    ...numbers.get(tenantId),
  });
  const now = () => clock.now;
  const dock = createFollowUpsDock({ now, whatsApp });
  const consumer = createFollowUpsConsumer({ now });
  const [rewards, punchCard] = [fakeRewards(), fakePunchCard()];
  let world: ReturnType<typeof createTestRestaurants>;
  let db: ReturnType<typeof oneTransactionAtATime>;
  beforeAll(() => {
    world = createTestRestaurants(cluster);
    db = oneTransactionAtATime(world.dataDb);
    const diners = createDinerService({
      databases: world.databases,
      secret: 'unit-test-placeholder-only-value-not-real',
    });
    diners.mount(world.app, { openDocks: async () => ['follow-ups'] });
    const other = standInDock({
      ...{ id: 'rewards', number: 16, contract: rewardsCalls, calls: rewards.calls },
    });
    mountDocks(world.app, [dock, other], {
      diners,
      controlDb: world.databases.control,
      dataDb: world.dataDb,
      resolveSession: world.staff.resolveTenantSession,
    });
    mountCustomers(world.app, world);
    mountExport(world.app, world);
  });
  beforeEach(() => {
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
  const endTrial = (tenantId: string) =>
    withClient(cluster.url('postgres', 'control'), async (c) => {
      await c.query(
        `UPDATE tenant_docks SET trial_ends_at = now() - interval '1 day' WHERE tenant_id = $1`,
        [tenantId],
      );
    });

  type Sender = Pick<
    Awaited<ReturnType<ReturnType<typeof createTestRestaurants>['restaurant']>>['owner'],
    'send'
  >;
  /** What one person does with follow-ups. */
  function as(person: Sender) {
    const call = async (method: string, path: string, body?: unknown) => {
      const res = await person.send(method, `/api/docks/follow-ups${path}`, body);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      return { status: res.status, body: (await res.json()) as any };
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
    const due = async (): Promise<Listed[]> => (await ok('GET', '/queue')).due;
    const key = ({ guestId, kind, about }: Listed) => ({ id: randomUUID(), guestId, kind, about });
    return {
      ...{ send: person.send, call, ok, refused, due, key },
      open: (one: Listed) => ok('POST', '/messages', key(one)),
      cannotOpen: (one: Listed) => refused('/messages', key(one)),
      decide: (messageId: string, sent: boolean) =>
        ok('POST', `/messages/${messageId}/done`, { sent }),
      /** Opens it, and says that it went. */
      async sendIt(one: Listed): Promise<string> {
        const { messageId } = await ok('POST', '/messages', key(one));
        await ok('POST', `/messages/${messageId}/done`, { sent: true });
        return messageId;
      },
    };
  }

  async function restaurant({ on = ['thank_you', 'win_back', 'birthday'] as Kind[] } = {}) {
    const place = await world.restaurant();
    const { tenantId } = place;
    const turn = (enabled: boolean) =>
      setSwitch(tenantId, 'follow-ups', { approved: true, enabled });
    await turn(true);
    /** Rewards, which makes the codes of gifts. */
    const turnRewards = (enabled: boolean) =>
      setSwitch(tenantId, 'rewards', { approved: true, enabled });
    const owner = as(place.owner);
    const till = async (role: 'owner' | 'manager' | 'waiter') => {
      const device = await place.till(role, `Till ${randomUUID()}`);
      return { ...as(device), deviceId: device.id };
    };
    const manager = await till('manager');
    const setTemplate = (kind: Kind, changes: object = {}) =>
      owner.ok('POST', '/templates', {
        ...{ id: randomUUID(), kind, active: true, words: FIRST_WORDS[kind], ...TIMES[kind] },
        ...changes,
      });
    const setRules = (changes: object = {}) =>
      owner.ok('POST', '/rules', {
        ...{ id: randomUUID(), way: 'tap', mostMessages: 4, fromMinute: 540, toMinute: 1260 },
        ...{ reviewUrl: null, ...changes },
      });
    for (const kind of on) await setTemplate(kind);

    let phones = 0;
    /** Somebody new, who agreed unless told. All names and numbers made up. */
    const newGuest = async ({
      name = 'Meera',
      agreed = true,
      visitedAt,
      birthday,
    }: {
      name?: string;
      agreed?: boolean;
      visitedAt?: Date;
      birthday?: string;
    } = {}): Promise<GuestView> => {
      const id = randomUUID();
      const phone = `90000${String((phones += 1)).padStart(5, '0')}`;
      const res = await manager.send('POST', '/api/customers', { id, name, phone });
      expect(res.status).toBe(201);
      let { guest } = await manager.ok('POST', '/guests', { customerId: id });
      const path = `/guests/${guest.guestId}`;
      if (agreed) {
        ({ guest } = await manager.ok('POST', `${path}/agree`, { id: randomUUID() }));
      }
      if (birthday !== undefined) await manager.ok('POST', `${path}/birthday`, { birthday });
      if (visitedAt !== undefined) await visit(guest, visitedAt);
      return guest;
    };
    const visit = async ({ customerId }: Pick<GuestView, 'customerId'>, at: Date) => {
      const was = clock.now;
      clock.now = at;
      const id = randomUUID();
      await manager.ok('POST', '/visits', { id, customerId });
      clock.now = was;
      return id;
    };
    /** The guest writes to the shared number with this restaurant's code. */
    let started = 0;
    const startChat = (
      phone: string,
      at = clock.now,
      providerId = `wamid.start-${(started += 1)}`,
    ) =>
      openChat(
        world.dataDb,
        { tenantId },
        { providerId, phone: `+91${phone}`, body: 'Hi! Code: made up', at, outletId: undefined },
        clock.now,
      );
    /** As the numbers of the guests are made here. */
    const numberOf = (nth: number) => `90000${String(nth).padStart(5, '0')}`;
    const mayGoByItself = (view: Partial<WhatsAppView> = {}) =>
      numbers.set(tenantId, { limit: 100, ...view });
    const stop = ({ guestId }: Pick<GuestView, 'guestId'>) =>
      manager.ok('POST', `/guests/${guestId}/stop`, { id: randomUUID() });
    const deleteGuest = async ({ customerId }: Pick<GuestView, 'customerId'>) => {
      const res = await place.owner.send('POST', `/api/customers/${customerId}/delete`);
      expect(res.status).toBe(200);
    };
    /** What another dock would send. */
    const tell = (type: string, recordId: string, mayBegin = true) =>
      db.withTenant({ tenantId }, async (tx) => {
        await consumer.handlers.get(type)?.({
          ...{ tx, session: { tenantId }, mayBegin },
          event: { id: randomUUID(), type, recordId } as never,
          callDock: ((id: string) =>
            ({ rewards: rewards.calls, 'punch-card': punchCard.calls })[id]) as never,
        });
      });

    /** A guest's phone without a sign-in, on the address from the message. */
    const phoneOf = async ({ guestId }: Pick<GuestView, 'guestId'>) => {
      const link: { place: string; guest: string } = await manager.ok(
        'POST',
        `/guests/${guestId}/link`,
        {},
      );
      const page = () =>
        world.app.request(`/api/public/${link.place}/docks/follow-ups/guests/${link.guest}`);
      const post = async (path: string, body: object, recordId: string = randomUUID()) => {
        const headers = {
          ...{ origin: 'https://app.flicker.example.com', 'content-type': 'application/json' },
          'x-record-id': recordId,
        };
        const begun = await world.app.request('/api/visits', {
          ...{ method: 'POST', headers: { ...headers, 'x-record-id': randomUUID() } },
          body: JSON.stringify({ code: link.place }),
        });
        expect(begun.status).toBe(201);
        const { visitId } = (await begun.json()) as { visitId: string };
        const cookie = (begun.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
        return world.app.request(`/api/visits/${visitId}/docks/follow-ups${path}`, {
          method: 'POST',
          headers: { ...headers, cookie },
          body: JSON.stringify({ id: recordId, guest: link.guest, ...body }),
        });
      };
      return { link, page, post };
    };
    const rows = <T extends object>(table: string) =>
      superuser<T>(`SELECT * FROM dk_follow_ups_${table} WHERE tenant_id = $1`, [tenantId]);
    return {
      ...place,
      ...{ owner, manager, turn, turnRewards, till, setTemplate, setRules, newGuest, visit, stop },
      ...{ deleteGuest, tell, phoneOf, rows, startChat, numberOf, mayGoByItself },
    };
  }

  return {
    ...{ cluster, clock, dock, restaurant, superuser, setSwitch, endTrial },
    ...{ rewards, punchCard },
    get: () => world,
    db: () => db,
  };
}
