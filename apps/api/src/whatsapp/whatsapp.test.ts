import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { discoverDockMigrationDirs, openDatabase, type Database } from '@flicker/db';
import { testDatabases, withClient } from '@flicker/db/testing';
import {
  AUTOMATIC_TEXTS,
  createFollowUpsDock,
  startText,
  TEXT_KEYS,
} from '@flicker/dock-follow-ups';
import { mountDocks } from '@flicker/dock-sdk';
import { fakeRewards } from '@flicker/schemas/testing';
import { createLogger } from '@flicker/station';
import { mountCustomers } from '@flicker/station/customers';
import { createDinerService } from '@flicker/station/public';
import { createTestRestaurants } from '@flicker/station/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { createApp } from '../app';
import { createMeta, createWhatsAppDesk, createWhatsAppJob, type WhatsAppDesk } from './index';
import { readMessage } from './messages';

/**
 * The shared number, with a stand-in for Meta at the other end of the real requests. No number or
 * name here belongs to anybody.
 */
vi.setConfig({ testTimeout: 60_000 });

const cluster = testDatabases({ extraDataMigrationDirs: discoverDockMigrationDirs() });
const LINKS = 'https://order.flicker.example.com';
const [OLD, NEW] = ['100000001', '100000002'];
const ACCOUNT = '200000001';
const SECRET = 'made-up-app-secret';
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** Noon in India, on a Monday to come: a yes or no is noted with the database's own clock. */
const NOON = new Date('2035-01-01T06:30:00Z');

interface Asked {
  readonly method: string;
  readonly path: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  readonly body: any;
}
/** What Meta would answer, and everything we asked it. */
function pretendMeta() {
  const asked: Asked[] = [];
  const texts = new Map<string, string>();
  const meta = {
    asked,
    texts,
    /** The next message is refused with this code. */
    refuse: undefined as number | undefined,
    /** Called when a message arrives there, before it answers. */
    onMessage: undefined as (() => Promise<void>) | undefined,
    get messages() {
      return asked.filter((a) => a.path.endsWith('/messages'));
    },
    get templates() {
      return meta.messages.filter((a) => a.body.type === 'template');
    },
    /** What we said by ourselves, newest last. */
    get answers(): string[] {
      return meta.messages
        .filter((a) => a.body.type !== 'template')
        .map((a) => a.body.text?.body ?? a.body.interactive.body.text);
    },
    fetch: (async (input, init) => {
      const url = new URL(String(input));
      const path = url.pathname.replace('/v26.0/', '');
      const method = init?.method ?? 'GET';
      const body = init?.body === undefined ? undefined : JSON.parse(String(init.body));
      expect(url.searchParams.get('appsecret_proof')).toMatch(/^[0-9a-f]{64}$/);
      asked.push({ method, path, body });
      if (path.endsWith('/messages')) {
        await meta.onMessage?.();
        if (meta.refuse !== undefined) {
          const code = meta.refuse;
          return Response.json({ error: { code, message: 'Secret words' } }, { status: 400 });
        }
        return Response.json({ messages: [{ id: `wamid.out-${asked.length}` }] });
      }
      if (path.endsWith('/message_templates')) {
        if (method === 'POST') {
          texts.set(body.name, 'PENDING');
          return Response.json({ id: '1', status: 'PENDING', category: 'MARKETING' });
        }
        const name = url.searchParams.get('name') ?? '';
        const status = texts.get(name);
        return Response.json({
          data: status === undefined ? [] : [{ name, language: 'en', status }],
        });
      }
      if (path === OLD || path === NEW) {
        return Response.json({
          display_phone_number: path === OLD ? '+91 90000 99991' : '+91 90000 99992',
          ...{ verified_name: 'Sample Messages', platform_type: 'CLOUD_API', id: path },
        });
      }
      return Response.json({ success: true });
    }) as typeof fetch,
  };
  return meta;
}

let world: ReturnType<typeof createTestRestaurants>;
let jobs: Database;
let meta: ReturnType<typeof pretendMeta>;
let desk: WhatsAppDesk;
const clock = { now: NOON };
const off = new Set<string>();
const rewards = fakeRewards();
/** Menu is off. */
const menu = { calls: { readMenu: async () => ({ ok: false }) } };
const guestKey = randomBytes(32).toString('hex');

function deskFor(numberId: string) {
  const service = createMeta({
    ...{ businessId: ACCOUNT, numberId, token: 'made-up', appSecret: SECRET, links: LINKS },
    ...{ verifyToken: 'made-up-verify', fetch: (...args) => meta.fetch(...args) },
  });
  return createWhatsAppDesk({
    ...{
      jobs,
      control: world.databases.control,
      dataDb: world.dataDb,
      meta: service,
      guestKey,
      links: LINKS,
    },
    dockOf: async (id) =>
      off.has(id)
        ? undefined
        : () => (id: string) => (id === 'menu' ? menu : rewards).calls as never,
    logger: createLogger({ write: () => undefined }),
    now: () => clock.now,
  });
}
const sql = (text: string, values: unknown[] = []) =>
  withClient(cluster.url('postgres', 'control'), async (c) => (await c.query(text, values)).rows);
const dataSql = (text: string, values: unknown[] = []) =>
  withClient(cluster.url('postgres', 'data'), async (c) => (await c.query(text, values)).rows);

beforeAll(() => {
  world = createTestRestaurants(cluster);
  jobs = openDatabase(cluster.url('flicker_jobs', 'control'), { max: 4 });
  const diners = createDinerService({
    databases: world.databases,
    secret: 'unit-test-placeholder-only-value-not-real',
  });
  diners.mount(world.app, { openDocks: async () => ['follow-ups'] });
  const dock = createFollowUpsDock({
    now: () => clock.now,
    whatsApp: (id) => desk.view(id),
    answer: (...args) => desk.answer(...args),
  });
  mountDocks(world.app, [dock], {
    diners,
    controlDb: world.databases.control,
    dataDb: world.dataDb,
    resolveSession: world.staff.resolveTenantSession,
  });
  mountCustomers(world.app, world);
});
beforeEach(async () => {
  clock.now = NOON;
  off.clear();
  meta = pretendMeta();
  for (const key of TEXT_KEYS) meta.texts.set(AUTOMATIC_TEXTS[key].name, 'APPROVED');
  await sql(`UPDATE tenants SET whatsapp_limit = 0`);
  await sql(`UPDATE whatsapp_number SET number_id = NULL, phone = NULL, name = NULL, problem = NULL,
               texts = '{}', check_at = '2020-01-01', paused_until = NULL, paused_for = NULL`);
  desk = deskFor(OLD);
  await desk.check();
});
afterAll(async () => {
  await jobs.close();
  await world.close();
});

let count = 0;
async function restaurant(name: string, { limit = 100 } = {}) {
  const place = await world.restaurant();
  const { tenantId } = place;
  await sql(`UPDATE tenants SET name = $2, whatsapp_limit = $3 WHERE id = $1`, [
    ...[tenantId, name, limit],
  ]);
  await sql(
    `INSERT INTO tenant_docks (tenant_id, dock_id, approved, enabled)
     VALUES ($1, 'follow-ups', true, true)`,
    [tenantId],
  );
  const manager = await place.till('manager');
  const ok = async (method: string, path: string, body?: object) => {
    const res = await place.owner.send(method, `/api/docks/follow-ups${path}`, body);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const answer = (await res.json()) as any;
    expect(res.status, `${path} ${JSON.stringify(answer)}`).toBe(200);
    return answer;
  };
  await ok('POST', '/templates', {
    ...{ id: randomUUID(), kind: 'thank_you', active: true, afterHours: 3 },
    words: 'Hi {name}, thank you for coming to {restaurant}.',
  });
  await ok('POST', '/rules', {
    ...{ id: randomUUID(), way: 'automatic', mostMessages: 4, fromMinute: 540, toMinute: 1260 },
    reviewUrl: null,
  });
  const someone = randomUUID();
  await manager.send('POST', '/api/customers', { id: someone, name: 'Staff guest' });
  const { guest } = await ok('POST', '/guests', { customerId: someone });
  const { place: code } = await ok('POST', `/guests/${guest.guestId}/link`, {});
  const rows = (table: string) =>
    dataSql(`SELECT * FROM dk_follow_ups_${table} WHERE tenant_id = $1 ORDER BY created_at`, [
      tenantId,
    ]);
  return {
    ...{ tenantId, name, code: code as string, ok, rows, manager, till: place.till },
    replies: async () => (await rows('replies')).map((r) => r.body as string | null),
    customers: () =>
      dataSql(`SELECT * FROM customers WHERE tenant_id = $1 AND phone IS NOT NULL`, [tenantId]),
    sent: async () =>
      (await sql(`SELECT sent FROM whatsapp_counts WHERE tenant_id = $1`, [tenantId]))[0]?.sent ??
      0,
  };
}
type Shop = Awaited<ReturnType<typeof restaurant>>;

/** A change as Meta posts it. */
const change = (field: string, value: object, numberId = OLD) => ({
  object: 'whatsapp_business_account',
  entry: [
    {
      id: ACCOUNT,
      changes: [
        {
          field,
          value: {
            messaging_product: 'whatsapp',
            metadata: { display_phone_number: '919000099991', phone_number_id: numberId },
            ...value,
          },
        },
      ],
    },
  ],
});
const hear = (body: object) => desk.heard(readMessage(body, ACCOUNT, clock.now));
const seconds = (at: Date) => String(Math.floor(at.getTime() / 1000));

/** A guest's phone. */
function phone() {
  const digits = `91900000${String((count += 1)).padStart(4, '0')}`;
  const message = (content: object, { at = clock.now, numberId = OLD, id = randomUUID() } = {}) =>
    change(
      'messages',
      { messages: [{ id: `wamid.${id}`, from: digits, timestamp: seconds(at), ...content }] },
      numberId,
    );
  const text = (body: string) => ({ type: 'text', text: { body } });
  return {
    digits,
    message,
    text,
    write: (body: string, options?: Parameters<typeof message>[1]) =>
      hear(message(text(body), options)),
    answer: (wamid: string, body: string) =>
      hear(message({ ...text(body), context: { from: '919000099991', id: wamid } })),
    tap: (payload: string) =>
      hear(message({ type: 'button', button: { payload, text: 'Stop messages' } })),
    choose: (id: string) =>
      hear(
        message({
          type: 'interactive',
          interactive: { type: 'button_reply', button_reply: { id, title: 'A button' } },
        }),
      ),
    /** A line of a list. */
    pick: (id: string) =>
      hear(
        message({
          type: 'interactive',
          interactive: { type: 'list_reply', list_reply: { id, title: 'A line' } },
        }),
      ),
    start: (shop: Shop, options?: Parameters<typeof message>[1]) =>
      hear(message(text(startText(shop.name, shop.code)), options)),
  };
}
const report = (status: string, one: Asked, extra: object = {}, wamid = 'wamid.unknown') =>
  hear(
    change('messages', {
      statuses: [
        {
          ...{ id: wamid, status, timestamp: seconds(clock.now), recipient_id: one.body.to },
          ...{ biz_opaque_callback_data: one.body.biz_opaque_callback_data, ...extra },
        },
      ],
    }),
  );
const later = (ms: number) => {
  clock.now = new Date(clock.now.getTime() + ms);
};

describe('one number for two restaurants', () => {
  const two = async () => {
    const [a, b] = [await restaurant('Cafe Aam'), await restaurant('Cafe Bel')];
    return { a, b, guest: phone() };
  };

  test('a start is a yes for that restaurant only, and the other learns nothing', async () => {
    const { a, b, guest } = await two();
    await guest.start(a);
    expect(await a.customers()).toHaveLength(1);
    expect(await b.customers()).toHaveLength(0);
    expect(await b.rows('replies')).toEqual([]);
    expect(meta.answers).toHaveLength(1);
    expect(meta.answers[0]).toContain('Cafe Aam');
    expect(meta.answers[0]).toContain(`${LINKS}/api/m/${a.code}-`);
    later(4 * HOUR);
    await desk.work(b.tenantId);
    expect(meta.templates).toEqual([]);
    await desk.work(a.tenantId);
    expect(meta.templates).toHaveLength(1);
    const { template } = meta.templates[0]?.body ?? {};
    expect(template.components[0].parameters[1].text).toBe('Cafe Aam');
  });

  test('a reply goes to the restaurant last opened, or to the one it answers', async () => {
    const { a, b, guest } = await two();
    await guest.start(a);
    later(4 * HOUR);
    await desk.work(a.tenantId);
    const wamid = (await a.rows('messages'))[0]?.provider_id as string;
    later(MINUTE);
    await guest.start(b);
    later(MINUTE);
    await guest.write('Are you open today?');
    expect(await b.replies()).toContain('Are you open today?');
    expect(await a.replies()).not.toContain('Are you open today?');
    await guest.answer(wamid, 'The food was great');
    expect(await a.replies()).toContain('The food was great');
    expect(await b.replies()).not.toContain('The food was great');
    // And one restaurant's people cannot read the other's through the database either.
    const seen = await world.dataDb.withTenant({ tenantId: b.tenantId }, (tx) =>
      tx.execute('SELECT body FROM dk_follow_ups_replies'),
    );
    expect(JSON.stringify(seen.rows)).not.toContain('great');
  });

  test('when it is unclear nobody gets it, and the guest is asked', async () => {
    const { a, b, guest } = await two();
    await guest.start(a);
    later(MINUTE);
    await guest.start(b);
    later(4 * HOUR);
    // The older chat wrote last.
    await desk.work(a.tenantId);
    later(MINUTE);
    await guest.write('Thank you, see you soon');
    for (const shop of [a, b])
      expect(await shop.replies()).not.toContain('Thank you, see you soon');
    const question = meta.messages.at(-1)?.body.interactive;
    const ids = question.action.buttons.map((x: { reply: { id: string } }) => x.reply.id);
    expect(ids.sort()).toEqual([`to:${a.tenantId}`, `to:${b.tenantId}`].sort());
    later(MINUTE);
    await guest.choose(`to:${a.tenantId}`);
    later(MINUTE);
    await guest.write('Thank you, see you soon');
    expect(await a.replies()).toContain('Thank you, see you soon');
    expect(await b.replies()).not.toContain('Thank you, see you soon');
    // Nobody gets to a restaurant that they never opened.
    const third = await restaurant('Cafe Chai');
    await guest.choose(`to:${third.tenantId}`);
    await guest.write('Hello there');
    expect(await third.rows('replies')).toEqual([]);
  });

  test('the stop button ends one restaurant, the second button all of them', async () => {
    const { a, b, guest } = await two();
    await guest.start(a);
    await guest.start(b);
    later(4 * HOUR);
    await desk.work(a.tenantId);
    const stop = meta.templates[0]?.body.template.components[2].parameters[0].payload as string;
    await guest.tap(stop);
    const agreed = async (shop: Shop) =>
      (await shop.ok('GET', '/guests')).guests
        .filter((g: { name: string | null }) => g.name !== 'Staff guest')
        .map((g: { messages: string }) => g.messages);
    expect(await agreed(a)).toEqual(['no']);
    expect(await agreed(b)).toEqual(['yes']);
    expect(meta.answers.at(-1)).toContain('no more messages from Cafe Aam');
    expect(meta.answers.at(-1)).not.toContain('Bel');
    await guest.choose('stop-all');
    expect(await agreed(b)).toEqual(['no']);
  });

  test('a guest cannot stop, answer or report for somebody else', async () => {
    const { a, guest } = await two();
    await guest.start(a);
    later(4 * HOUR);
    await desk.work(a.tenantId);
    const stop = meta.templates[0]?.body.template.components[2].parameters[0].payload as string;
    const stranger = phone();
    const other = await restaurant('Cafe Dal');
    await stranger.start(other);
    await stranger.tap(stop);
    expect(await a.rows('stops')).toEqual([]);
    // The stranger meant to stop something, so theirs is stopped.
    expect(await other.rows('stops')).toHaveLength(1);
    // A report with the wrong restaurant in it finds nothing there.
    const one = meta.templates[0] as Asked;
    const [, messageId] = one.body.biz_opaque_callback_data.split(':');
    await report('read', {
      ...one,
      body: { ...one.body, biz_opaque_callback_data: `${other.tenantId}:${messageId}` },
    });
    expect((await a.rows('messages'))[0]?.read_at).toBeNull();
  });

  test.each(['STOP', 'stop please', 'बंद करो'])('typing "%s" ends all of them', async (word) => {
    const { a, b, guest } = await two();
    await guest.start(a);
    await guest.start(b);
    await guest.write(word);
    later(4 * HOUR);
    for (const shop of [a, b]) {
      expect(await shop.rows('stops')).toHaveLength(1);
      await desk.work(shop.tenantId);
    }
    expect(meta.templates).toEqual([]);
    // A new start is a new yes, for that one.
    await guest.start(a);
    later(4 * HOUR);
    for (const shop of [a, b]) await desk.work(shop.tenantId);
    expect(meta.templates).toHaveLength(1);
  });

  test('offers switched off in WhatsApp itself end all of them', async () => {
    const { a, b, guest } = await two();
    await guest.start(a);
    await guest.start(b);
    const preference = {
      ...{ wa_id: guest.digits, category: 'marketing_messages', value: 'stop' },
      timestamp: seconds(clock.now),
    };
    await hear(change('user_preferences', { user_preferences: [preference] }));
    for (const shop of [a, b]) expect(await shop.rows('stops')).toHaveLength(1);
  });
});

describe('the first message', () => {
  test('told twice it counts once, and told after a stop it changes nothing', async () => {
    const shop = await restaurant('Cafe Aam');
    const guest = phone();
    const start = guest.message(guest.text(startText(shop.name, shop.code)));
    await hear(start);
    await hear(start);
    expect(await shop.rows('visits')).toHaveLength(1);
    expect(meta.answers).toHaveLength(1);
    later(MINUTE);
    await guest.write('stop');
    await hear(start);
    await guest.start(shop, { at: new Date(clock.now.getTime() - MINUTE) });
    later(4 * HOUR);
    await desk.work(shop.tenantId);
    expect(meta.templates).toEqual([]);
  });

  test('without a code, with a wrong one, or while the restaurant may not, nothing is kept', async () => {
    const shop = await restaurant('Cafe Aam');
    const guest = phone();
    await guest.write('Hello');
    await guest.write(startText('Cafe', '0'.repeat(16)));
    off.add(shop.tenantId);
    await guest.start(shop);
    off.clear();
    await sql(`UPDATE tenants SET whatsapp_limit = 0 WHERE id = $1`, [shop.tenantId]);
    await guest.start(shop);
    expect(meta.answers).toHaveLength(4);
    expect(await shop.customers()).toEqual([]);
    expect(await sql(`SELECT 1 FROM whatsapp_chats WHERE tenant_id = $1`, [shop.tenantId])).toEqual(
      [],
    );
  });

  test('another program at the other end is answered only a few times', async () => {
    const guest = phone();
    for (let i = 0; i < 20; i += 1) await guest.write(`Hello ${i}`);
    expect(meta.answers).toHaveLength(8);
  });

  test('the control database holds no number of a guest', async () => {
    const shop = await restaurant('Cafe Aam');
    const guest = phone();
    await guest.start(shop);
    const all = await sql(`SELECT * FROM whatsapp_chats WHERE tenant_id = $1`, [shop.tenantId]);
    expect(all).toHaveLength(1);
    expect(JSON.stringify(all)).not.toContain(guest.digits.slice(2));
  });
});

describe('sending', () => {
  const due = async (shop: Shop, guests: number) => {
    const people = Array.from({ length: guests }, phone);
    for (const one of people) await one.start(shop);
    later(4 * HOUR);
    return people;
  };

  test('two servers at once keep to the limit, and nobody gets two', async () => {
    // Three answers to the three who start, and then two.
    const shop = await restaurant('Cafe Aam', { limit: 5 });
    await due(shop, 3);
    await Promise.all([desk.work(shop.tenantId), deskFor(OLD).work(shop.tenantId)]);
    await desk.work(shop.tenantId);
    expect(meta.templates).toHaveLength(2);
    expect(new Set(meta.templates.map((m) => m.body.to)).size).toBe(2);
    expect(await shop.sent()).toBe(5);
    expect(await desk.view(shop.tenantId)).toMatchObject({ limit: 5, sent: 5, stuck: false });
  });

  test('a stop while the message waits wins', async () => {
    const shop = await restaurant('Cafe Aam');
    const people = await due(shop, 2);
    meta.onMessage = async () => {
      meta.onMessage = undefined;
      const first = meta.templates[0]?.body.to;
      await people.find((p) => p.digits !== first)?.write('STOP');
    };
    await desk.work(shop.tenantId);
    expect(meta.templates).toHaveLength(1);
  });

  test('no money at Meta stops it for all, and it goes on later', async () => {
    const [a, b] = [await restaurant('Cafe Aam'), await restaurant('Cafe Bel')];
    await due(a, 2);
    const before = await a.sent();
    meta.refuse = 131042;
    await desk.work(a.tenantId);
    expect(meta.templates).toHaveLength(1);
    expect(await a.sent()).toBe(before);
    expect(await desk.whoMaySend()).toEqual([]);
    expect(await desk.view(b.tenantId)).toMatchObject({ stuck: true });
    meta.refuse = undefined;
    later(HOUR + MINUTE);
    expect((await desk.whoMaySend()).sort()).toEqual([a.tenantId, b.tenantId].sort());
    await desk.work(a.tenantId);
    expect(meta.templates).toHaveLength(3);
    expect(await desk.view(a.tenantId)).toMatchObject({ stuck: false });
  });

  test('reports come late, twice and in any order, and before our own note', async () => {
    const shop = await restaurant('Cafe Aam');
    await due(shop, 1);
    await desk.work(shop.tenantId);
    const [one] = meta.templates as [Asked];
    const message = async () => (await shop.rows('messages'))[0];
    const wamid = (await message())?.provider_id as string;
    await report('read', one, {}, wamid);
    await report('delivered', one, {}, wamid);
    await report('failed', one, { errors: [{ code: 131026 }] }, wamid);
    await report('read', one, {}, wamid);
    expect(await message()).toMatchObject({ undelivered_at: null, state: 'sent' });
    expect((await message())?.read_at).not.toBeNull();
  });

  test('a report that the guest wants no offers stops this restaurant', async () => {
    const shop = await restaurant('Cafe Aam');
    await due(shop, 1);
    await desk.work(shop.tenantId);
    await report(
      'failed',
      meta.templates[0] as Asked,
      { errors: [{ code: 131050 }] },
      (await shop.rows('messages'))[0]?.provider_id as string,
    );
    expect(await shop.rows('stops')).toHaveLength(1);
  });

  test('the whole round by itself, and nothing without a limit', async () => {
    const [shop, none] = [await restaurant('Cafe Aam'), await restaurant('Cafe Bel')];
    await due(shop, 1);
    await due(none, 1);
    await sql(`UPDATE tenants SET whatsapp_limit = 0 WHERE id = $1`, [none.tenantId]);
    const job = createWhatsAppJob({ desk, logger: createLogger({ write: () => undefined }) });
    await job.runOnce();
    await job.runOnce();
    await job.stop();
    const names = meta.templates.map((m) => m.body.template.components[0].parameters[1].text);
    expect(names).toEqual(['Cafe Aam']);
  });
});

describe('a yes of the guest holds only for what it was given', () => {
  /** What staff do on the restaurant's own screens. */
  const staff = async (shop: Shop, change?: { phone: string }) => {
    const [customer] = await shop.customers();
    const id = customer?.id as string;
    if (change !== undefined) {
      const res = await shop.manager.send('PATCH', `/api/customers/${id}`, change);
      expect(res.status).toBe(200);
    }
    const guest = (await shop.ok('POST', '/guests/find', { customerId: id })).guest;
    const path = `/api/docks/follow-ups/guests/${guest.guestId}/agree`;
    expect((await shop.manager.send('POST', path, { id: randomUUID() })).status).toBe(200);
  };
  const sends = async (shop: Shop) => {
    const before = meta.templates.length;
    later(4 * HOUR);
    await desk.work(shop.tenantId);
    return meta.templates.slice(before).map((m) => m.body.to as string);
  };

  test('after STOP a yes that staff save brings no automatic message, a new start does', async () => {
    const shop = await restaurant('Cafe Aam');
    const guest = phone();
    const first = new Date(clock.now.getTime() - MINUTE);
    await guest.start(shop);
    await guest.write('STOP', { at: new Date(clock.now.getTime() + 1000) });
    await staff(shop);
    // One from before the stop, that is told only now.
    await guest.start(shop, { at: first });
    expect(await sends(shop)).toEqual([]);
    clock.now = new Date(NOON.getTime() + HOUR);
    await guest.start(shop);
    expect(await sends(shop)).toEqual([guest.digits]);
  });

  test('a new number never gets what the old one asked for', async () => {
    const shop = await restaurant('Cafe Aam');
    const [old, other] = [phone(), phone()];
    await old.start(shop);
    await staff(shop, { phone: `+${other.digits}` });
    expect(await sends(shop)).toEqual([]);
    clock.now = new Date(NOON.getTime() + HOUR);
    await other.start(shop);
    expect(await sends(shop)).toEqual([other.digits]);
  });

  test('a second yes from staff takes nothing away', async () => {
    const shop = await restaurant('Cafe Aam');
    const guest = phone();
    await guest.start(shop);
    await staff(shop);
    expect(await sends(shop)).toEqual([guest.digits]);
  });
});

describe('staff answer', () => {
  const begin = async (limit = 100) => {
    const shop = await restaurant('Cafe Aam', { limit });
    const guest = phone();
    await guest.start(shop);
    later(MINUTE);
    await guest.write('Are you open today?');
    const { chats } = await shop.ok('GET', '/chats');
    const path = `/chats/${chats[0].customerId}`;
    const say = (words: string, id: string = randomUUID()) =>
      shop.manager.send('POST', `/api/docks/follow-ups${path}/answers`, { id, words });
    const reason = async (words = 'Yes') => {
      const res = await say(words);
      expect(res.status).toBe(409);
      return ((await res.json()) as { refusal: { reason: string } }).refusal.reason;
    };
    return { shop, guest, chats, path, say, reason };
  };

  test('with the name of the restaurant on it, once, and no number reaches the screen', async () => {
    const { shop, guest, chats, path, say } = await begin();
    expect(chats).toMatchObject([{ words: 'Are you open today?', unseen: 1, isStop: false }]);
    const sent = await shop.sent();
    const id = randomUUID();
    for (let i = 0; i < 2; i += 1) expect((await say('Yes, until 11.', id)).status).toBe(200);
    expect(meta.answers.at(-1)).toBe('*Cafe Aam*\nYes, until 11.');
    expect(meta.messages.at(-1)?.body.to).toBe(guest.digits);
    expect(meta.answers.filter((a) => a.includes('until 11'))).toHaveLength(1);
    expect(await shop.sent()).toBe(sent + 1);
    const chat = await shop.ok('GET', path);
    expect(chat.lines).toMatchObject([
      { from: 'guest', kind: 'start' },
      { from: 'guest', words: 'Are you open today?' },
      { from: 'staff', words: 'Yes, until 11.', state: 'sent' },
    ]);
    expect(JSON.stringify([chat, chats])).not.toContain(guest.digits.slice(2));
    await shop.ok('POST', `${path}/seen`, { replies: [chat.lines[1].id] });
    expect((await shop.ok('GET', '/chats')).chats).toMatchObject([{ unseen: 0 }]);
  });

  test('a reply to that answer finds its restaurant', async () => {
    const { shop, guest, say } = await begin();
    await say('Yes, until 11.');
    const wamid = (await shop.rows('answers'))[0]?.provider_id as string;
    const other = await restaurant('Cafe Bel');
    later(MINUTE);
    await guest.start(other);
    await guest.answer(wamid, 'Then keep us a table');
    expect(await shop.replies()).toContain('Then keep us a table');
    expect(await other.replies()).not.toContain('Then keep us a table');
  });

  test('not a day later, not after a stop, and again when the guest writes', async () => {
    const { shop, guest, path, reason, say } = await begin();
    later(24 * HOUR);
    expect(await shop.ok('GET', path)).toMatchObject({ until: null });
    expect(await reason()).toBe('chat_closed');
    await guest.write('Hello?');
    expect((await say('Yes')).status).toBe(200);
    later(MINUTE);
    await guest.write('STOP');
    expect(await shop.ok('GET', path)).toMatchObject({ until: null });
    expect(await reason()).toBe('chat_closed');
    expect((await shop.ok('GET', '/chats')).chats).toMatchObject([{ isStop: true, words: 'STOP' }]);
  });

  test('not to a newer number of the guest', async () => {
    const { shop, path, reason } = await begin();
    const customerId = path.split('/').at(-1);
    const change = { phone: `+${phone().digits}` };
    const changed = await shop.manager.send('PATCH', `/api/customers/${customerId}`, change);
    expect(changed.status).toBe(200);
    const { guests } = await shop.ok('GET', '/guests');
    const guest = guests.find((g: { customerId: string }) => g.customerId === customerId);
    const agree = `/api/docks/follow-ups/guests/${guest.guestId}/agree`;
    expect((await shop.manager.send('POST', agree, { id: randomUUID() })).status).toBe(200);
    expect(await reason()).toBe('chat_closed');
  });

  test('only so many until the guest writes, and within the limit of the month', async () => {
    const many = await begin();
    for (let i = 0; i < 20; i += 1) expect((await many.say(`Answer ${i}`)).status).toBe(200);
    expect(await many.reason()).toBe('many_answers');
    const few = await begin(1);
    const before = meta.messages.length;
    const chat = (await (await few.say('Yes')).json()) as { lines: object[] };
    expect(chat.lines.at(-1)).toMatchObject({ from: 'staff', state: 'failed' });
    expect(await few.shop.rows('answers')).toMatchObject([{ state: 'failed', problem: 'limit' }]);
    expect(meta.messages).toHaveLength(before);
  });

  test('one that WhatsApp refuses costs nothing and is shown as not sent', async () => {
    const { shop, say } = await begin();
    const sent = await shop.sent();
    meta.refuse = 131047;
    const chat = (await (await say('Yes')).json()) as { lines: object[] };
    expect(chat.lines.at(-1)).toMatchObject({ state: 'failed' });
    expect(await shop.sent()).toBe(sent);
    expect(JSON.stringify(await shop.rows('answers'))).not.toContain('Secret words');
    // What became of it, and the words, stay as they are, also for somebody at the database.
    for (const set of [`state = 'sent'`, `body = 'Other words'`, `begun_at = now()`]) {
      await expect(
        dataSql(`UPDATE dk_follow_ups_answers SET ${set} WHERE tenant_id = $1`, [shop.tenantId]),
      ).rejects.toMatchObject({ code: '42501' });
    }
  });

  test('another restaurant and a waiter get nothing', async () => {
    const { shop, chats, path } = await begin();
    const other = await restaurant('Cafe Bel');
    expect((await other.ok('GET', '/chats')).chats).toEqual([]);
    const at = `/api/docks/follow-ups${path}`;
    const words = { id: randomUUID(), words: 'Yes' };
    const before = meta.messages.length;
    expect((await other.manager.send('GET', at)).status).toBe(404);
    expect((await other.manager.send('POST', `${at}/answers`, words)).status).toBe(404);
    const seen = { replies: [randomUUID()] };
    expect((await other.manager.send('POST', `${at}/seen`, seen)).status).toBe(200);
    expect(meta.messages).toHaveLength(before);
    expect(chats).toHaveLength(1);
    const waiter = await shop.till('waiter');
    for (const url of ['/api/docks/follow-ups/chats', at]) {
      expect((await waiter.send('GET', url)).status).toBe(403);
    }
    expect((await waiter.send('POST', `${at}/answers`, words)).status).toBe(403);
  });
});

describe('the assistant', () => {
  const topics = [
    { id: randomUUID(), title: 'Opening hours', words: 'Every day from 8 am to 11 pm.' },
    { id: randomUUID(), title: 'Parking', words: 'Behind the house.' },
  ];
  const [hours] = topics;
  const begin = async ({ active = true, limit = 100 } = {}) => {
    const shop = await restaurant('Cafe Aam', { limit });
    await shop.ok('POST', '/assistant', { id: randomUUID(), active, topics });
    const guest = phone();
    await guest.start(shop);
    later(MINUTE);
    const before = meta.messages.length;
    const said = () =>
      meta.messages
        .slice(before)
        .map((m) => (m.body.text?.body ?? m.body.interactive.body.text) as string);
    const rows = () =>
      (meta.messages.at(-1)?.body.interactive?.action.sections[0].rows ?? []) as {
        id: string;
        title: string;
      }[];
    const pick = (key: string) => guest.pick(`ask:${shop.tenantId}:${key}`);
    return { shop, guest, said, rows, pick };
  };

  test('says nothing until a manager switched it on', async () => {
    const { shop, guest, said } = await begin({ active: false });
    await guest.write('Opening hours?');
    expect(said()).toEqual([]);
    const body = { id: randomUUID(), active: true, topics };
    const at = '/api/docks/follow-ups/assistant';
    const waiter = await shop.till('waiter');
    expect((await waiter.send('POST', at, body)).status).toBe(403);
    const twice = { ...body, topics: [topics[0], topics[0]] };
    expect((await shop.manager.send('POST', at, twice)).status).toBe(400);
  });

  test('knows the words of the restaurant, offers the list once, and always a person', async () => {
    const { shop, guest, said, rows } = await begin();
    await guest.write('What are your opening hours today?');
    expect(said()).toEqual([
      '*Cafe Aam*\nEvery day from 8 am to 11 pm.\n\nAnything else? Just write it here.',
    ]);
    await guest.write('Hello');
    expect(said()).toHaveLength(2);
    // Menu is off here, so it is not offered.
    expect(rows().map((r) => r.title)).toEqual([
      ...['Opening hours', 'Parking', 'My gifts and birthday', 'Ask a person'],
    ]);
    for (const row of rows()) expect(row.title.length).toBeLessThanOrEqual(24);
    await guest.write('We are six people on Sunday');
    await guest.write('Opening hours and parking?');
    expect(said()).toHaveLength(2);
    // Staff still see everything that was typed as new.
    expect((await shop.ok('GET', '/chats')).chats).toMatchObject([{ unseen: 4 }]);
  });

  test('answers what is tapped, for that restaurant', async () => {
    const { shop, guest, said, pick } = await begin();
    await guest.start(await restaurant('Cafe Bel'));
    later(MINUTE);
    await pick(hours?.id ?? '');
    expect(said().at(-1)).toContain('*Cafe Aam*\nEvery day');
    await pick('page');
    expect(said().at(-1)).toContain(`${LINKS}/api/m/${shop.code}-`);
    await pick('gone');
    expect(said().at(-1)).toContain('Choose below');
    const { chats } = await shop.ok('GET', '/chats');
    expect(chats).toMatchObject([{ unseen: 0 }]);
    const { lines } = await shop.ok('GET', `/chats/${chats[0].customerId}`);
    expect(lines.filter((l: { byItself?: boolean }) => l.byItself === true)).toHaveLength(3);
    // And nobody reaches a restaurant whose chat they never opened.
    const count = said().length;
    await phone().pick(`ask:${shop.tenantId}:page`);
    expect(said().slice(count).join()).not.toContain('/api/m/');
  });

  test('is silent while a person answers, and after STOP', async () => {
    const { shop, guest, said, pick } = await begin();
    await pick('person');
    expect(said()).toHaveLength(1);
    await guest.write('Parking?');
    expect(said()).toHaveLength(1);
    expect((await shop.ok('GET', '/chats')).chats).toMatchObject([{ unseen: 2 }]);
    later(13 * HOUR);
    await guest.write('Parking?');
    expect(said()).toHaveLength(2);
    const { chats } = await shop.ok('GET', '/chats');
    const words = { id: randomUUID(), words: 'We keep you a place.' };
    const at = `/api/docks/follow-ups/chats/${chats[0].customerId}/answers`;
    expect((await shop.manager.send('POST', at, words)).status).toBe(200);
    await guest.write('Parking?');
    expect(said()).toHaveLength(3);
    await guest.write('STOP');
    await pick('page');
    expect(said().join()).not.toContain('/api/m/');
  });

  test('answers a message once, a program only a few times, and nothing above the limit', async () => {
    const { guest, said, pick } = await begin();
    const id = randomUUID();
    await guest.write('Parking?', { id });
    await guest.write('Parking?', { id });
    expect(said()).toHaveLength(1);
    for (let i = 0; i < 12; i += 1) await pick('page');
    expect(said()).toHaveLength(8);
    const few = await begin({ limit: 1 });
    await few.guest.write('Parking?');
    expect(few.said()).toEqual([]);
  });
});

describe('our number', () => {
  test('is set up by itself, and a text that waits is not used', async () => {
    meta.texts.clear();
    await sql(`UPDATE whatsapp_number SET texts = '{}', check_at = '2020-01-01'`);
    await desk.check();
    const made = meta.asked.filter((a) => a.path.endsWith('message_templates') && a.body);
    expect(made.map((m) => m.body.name).sort()).toEqual(
      TEXT_KEYS.map((key) => AUTOMATIC_TEXTS[key].name).sort(),
    );
    const shop = await restaurant('Cafe Aam');
    await phone().start(shop);
    later(4 * HOUR);
    await desk.work(shop.tenantId);
    expect(meta.templates).toEqual([]);
    for (const { body } of made) meta.texts.set(body.name, 'APPROVED');
    await hear(change('message_template_status_update', { event: 'APPROVED' }));
    await desk.check();
    await desk.work(shop.tenantId);
    expect(meta.templates).toHaveLength(1);
  });

  test('can be another one tomorrow: yes, chats and links stay, and the old one is heard', async () => {
    const shop = await restaurant('Cafe Aam');
    const [guest, second] = [phone(), phone()];
    await guest.start(shop);
    await second.start(shop);
    const at = `/api/public/${shop.code}/docks/follow-ups/chat`;
    const { chat } = (await (await world.app.request(at)).json()) as { chat: { link: string } };
    expect(chat.link).not.toMatch(/9000|wa\.me/);
    const opens = async () => (await world.app.request(chat.link)).headers.get('location');
    expect(await opens()).toMatch(/^https:\/\/wa\.me\/919000099991\?text=/);

    desk = deskFor(NEW);
    // Nothing goes, and no button leads to the old one, until Meta told how the new one is.
    expect(await desk.whoMaySend()).toEqual([]);
    expect(await opens()).toBe('/');
    await desk.check();
    expect(await opens()).toMatch(/^https:\/\/wa\.me\/919000099992\?text=/);
    await second.write('stop', { numberId: OLD });
    expect(meta.messages.at(-1)?.path).toBe(`${OLD}/messages`);
    await guest.write('Hello', { numberId: OLD });
    expect(await shop.replies()).toContain('Hello');
    later(4 * HOUR);
    await desk.work(shop.tenantId);
    expect(meta.templates.map((m) => [m.path, m.body.to])).toEqual([
      [`${NEW}/messages`, guest.digits],
    ]);
  });
});

describe('what comes from Meta', () => {
  const path = '/api/whatsapp/messages';
  const app = () =>
    createApp({
      databases: world.databases,
      allowedOrigins: ['https://app.flicker.example.com'],
      logger: createLogger({ write: () => undefined }),
      whatsApp: desk,
    });
  const signed = (body: string, secret = SECRET) => ({
    method: 'POST',
    body,
    headers: {
      'content-type': 'application/json',
      'x-hub-signature-256': `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`,
    },
  });

  test('counts only with the right signature', async () => {
    const shop = await restaurant('Cafe Aam');
    const guest = phone();
    const body = JSON.stringify(guest.message(guest.text(startText(shop.name, shop.code))));
    expect((await app().request(path, signed(body, 'another'))).status).toBe(403);
    expect((await app().request(path, { ...signed(body), body: `${body} ` })).status).toBe(403);
    const bare = { method: 'POST', body, headers: { 'content-type': 'application/json' } };
    expect((await app().request(path, bare)).status).toBe(403);
    expect(await shop.customers()).toEqual([]);
    expect((await app().request(path, signed(body))).status).toBe(200);
    expect(await shop.customers()).toHaveLength(1);
    for (const odd of ['{', '[]', '{"object":"page","entry":[]}']) {
      expect((await app().request(path, signed(odd))).status).toBe(200);
    }
  });

  test('about another WhatsApp account is none of ours', async () => {
    const shop = await restaurant('Cafe Aam');
    const guest = phone();
    const ours = guest.message(guest.text(startText(shop.name, shop.code)));
    const theirs = { ...ours, entry: ours.entry.map((e) => ({ ...e, id: '200000002' })) };
    expect((await app().request(path, signed(JSON.stringify(theirs)))).status).toBe(200);
    expect(meta.messages).toEqual([]);
    expect(await shop.customers()).toEqual([]);
  });

  test('the address is confirmed only with our own word', async () => {
    const ask = (token: string) =>
      app().request(`${path}?hub.mode=subscribe&hub.verify_token=${token}&hub.challenge=12345`);
    expect((await ask('wrong')).status).toBe(403);
    expect(await (await ask('made-up-verify')).text()).toBe('12345');
  });

  test('the link in a message opens the page of the guest, and nothing else', async () => {
    const code = 'a'.repeat(16);
    const to = await app().request(`/api/m/${code}-${code}`);
    expect(to.headers.get('location')).toBe(`/#/d/follow-ups/you/${code}/${code}`);
    expect((await app().request('/api/m/https:example.com')).status).toBe(404);
  });
});
