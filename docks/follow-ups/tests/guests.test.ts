import { randomUUID } from 'node:crypto';
import { schemaDrift, withClient } from '@flicker/db/testing';
import { runDockMatrix } from '@flicker/dock-sdk/testing';
import { strFromU8, unzipSync } from 'fflate';
import { describe, expect, test } from 'vitest';
import * as schema from '../db/schema';
import { DAY, followUpsWorld, HOUR, NOON } from './world';

const world = followUpsWorld();
const ago = (ms: number) => new Date(NOON.getTime() - ms);
const REVIEW = 'https://reviews.example.com/test-cafe';

describe('who may do what', () => {
  test('a manager sets it up and reads the answers, a cashier sends, a waiter does neither', async () => {
    const shop = await world.restaurant();
    const cashier = { id: randomUUID(), name: 'The cashier', role: 'cashier', pin: '8264' };
    expect((await shop.owner.send('POST', '/api/staff', cashier)).status).toBe(201);
    const waiter = await shop.till('waiter');
    const till = await shop.till('waiter');
    const pin = { staffId: cashier.id, pin: cashier.pin };
    expect((await till.send('POST', '/api/staff-session', pin)).status).toBeLessThan(300);
    const rules = {
      ...{ id: randomUUID(), way: 'tap', mostMessages: 2, fromMinute: 600, toMinute: 1200 },
      reviewUrl: null,
    };
    const only: [string, string, unknown][] = [
      ['POST', '/rules', rules],
      ['POST', '/templates', { id: randomUUID(), kind: 'birthday', active: true, words: 'Hello' }],
      ['GET', '/feedback', undefined],
      ['GET', '/results', undefined],
    ];
    for (const [method, path, body] of only) {
      expect((await till.call(method, path, body)).status, path).toBe(403);
      expect((await waiter.call(method, path, body)).status, path).toBe(403);
      expect((await shop.manager.call(method, path, body)).status, path).toBe(200);
    }
    for (const path of ['/queue', '/guests', '/stopped', '/rules', '/templates']) {
      expect((await waiter.call('GET', path)).status, path).toBe(403);
      expect((await till.call('GET', path)).status, path).toBe(200);
    }
  });

  test('a review link must be a plain https address, and hours never reach the night', async () => {
    const shop = await world.restaurant();
    const send = (changes: object) =>
      shop.owner.call('POST', '/rules', {
        ...{ id: randomUUID(), way: 'tap', mostMessages: 2, fromMinute: 600, toMinute: 1200 },
        ...{ reviewUrl: null, ...changes },
      });
    for (const wrong of [
      { reviewUrl: 'javascript:alert(1)' },
      { reviewUrl: 'http://example.com' },
      { reviewUrl: 'https://user:pass@example.com' },
      { fromMinute: 1200, toMinute: 600 },
      { toMinute: 1320 },
    ]) {
      expect((await send(wrong)).status, JSON.stringify(wrong)).toBe(400);
    }
    expect((await send({ reviewUrl: REVIEW })).status).toBe(200);
  });
});

describe('two restaurants', () => {
  test('neither sees nor changes the other', async () => {
    const [shop, other] = [await world.restaurant(), await world.restaurant()];
    const guest = await shop.newGuest({ visitedAt: ago(5 * HOUR) });
    const [one] = await shop.manager.due();
    if (!one) throw new Error('Nobody is due');
    const { messageId } = await shop.manager.open(one);
    const phone = await shop.phoneOf(guest);
    expect((await phone.post('/feedback', { rating: 2, comment: 'Cold food' })).status).toBe(200);
    const { feedback } = await shop.manager.ok('GET', '/feedback');
    await shop.stop(guest);
    const { guestId, customerId } = guest;
    expect((await other.manager.call('GET', `/guests/${guestId}`)).status).toBe(404);
    for (const path of ['/guests', '/stopped', '/feedback', '/queue']) {
      const text = JSON.stringify(await other.manager.ok('GET', path));
      expect(text).not.toMatch(new RegExp(`Meera|Cold food|${guestId}`));
    }
    const id = randomUUID();
    for (const [path, body] of [
      ['/messages', other.manager.key(one)],
      ['/messages/skip', other.manager.key(one)],
      [`/messages/${messageId}/done`, { sent: true }],
      ['/visits', { id, customerId }],
      ['/guests', { customerId }],
      [`/guests/${guestId}/birthday`, { birthday: '05-14' }],
      [`/guests/${guestId}/agree`, { id }],
      [`/guests/${guestId}/stop`, { id }],
      [`/guests/${guestId}/link`, {}],
      [`/feedback/${feedback[0].id}/seen`, {}],
    ] as const) {
      expect((await other.manager.call('POST', path, body)).status, path).toBe(404);
    }
    // The code of our guest opens nothing under their restaurant's code.
    const theirs = await other.phoneOf(await other.newGuest());
    const at = `/api/public/${theirs.link.place}/docks/follow-ups/guests/${phone.link.guest}`;
    expect((await world.get().app.request(at)).status).toBe(404);
    const back = await theirs.post('/stop', { guest: phone.link.guest });
    expect(back.status).toBe(404);
  });
});

describe('the page of a guest', () => {
  test('says nothing about the person, and the review link is there whatever they answer', async () => {
    const shop = await world.restaurant();
    await shop.setRules({ reviewUrl: REVIEW });
    for (const rating of [1, 5]) {
      const guest = await shop.newGuest({ name: `Guest ${rating}`, birthday: '05-14' });
      const phone = await shop.phoneOf(guest);
      const before = await phone.page();
      expect(before.headers.get('cache-control')).toMatch(/no-store/);
      const page = (await before.json()) as object;
      expect(page).toEqual({
        ...{ restaurant: expect.any(String), mayAnswer: true, gettingMessages: true },
        ...{ gifts: [], answeredToday: false, reviewUrl: REVIEW, mayAddBirthday: false },
      });
      expect((await phone.post('/feedback', { rating })).status).toBe(200);
      expect(await (await phone.page()).json()).toEqual({ ...page, answeredToday: true });
    }
  });

  test('one answer a day, and sent twice it is one', async () => {
    const shop = await world.restaurant();
    const guest = await shop.newGuest({ visitedAt: ago(5 * HOUR) });
    const [one] = await shop.manager.due();
    const messageId = one && (await shop.manager.sendIt(one));
    const phone = await shop.phoneOf(guest);
    const id = randomUUID();
    const body = { rating: 2, comment: 'The soup was cold' };
    expect((await phone.post('/feedback', body, id)).status).toBe(200);
    expect((await phone.post('/feedback', body, id)).status).toBe(200);
    expect((await phone.post('/feedback', { rating: 5 })).status).toBe(409);
    const found = await shop.manager.ok('GET', '/feedback');
    expect(found).toMatchObject({
      ...{ ratings: [0, 1, 0, 0, 0], unseen: 1 },
      feedback: [{ name: 'Meera', rating: 2, comment: 'The soup was cold', seen: false }],
    });
    expect(await shop.rows('feedback')).toMatchObject([{ message_id: messageId }]);
    await shop.manager.ok('POST', `/feedback/${id}/seen`, {});
    expect((await shop.manager.ok('GET', '/feedback')).unseen).toBe(0);
    world.clock.now = new Date(NOON.getTime() + DAY);
    expect((await phone.post('/feedback', { rating: 5 })).status).toBe(200);
  });

  test('a guest adds the birthday once, and a stranger with the address learns no day', async () => {
    const shop = await world.restaurant();
    const guest = await shop.newGuest();
    const phone = await shop.phoneOf(guest);
    const page = async () => (await (await phone.page()).json()) as { mayAddBirthday: boolean };
    expect((await page()).mayAddBirthday).toBe(true);
    for (const birthday of ['02-30', '1990-05-14', '']) {
      expect((await phone.post('/birthday', { birthday })).status).toBe(400);
    }
    expect((await phone.post('/birthday', { birthday: '05-14' })).status).toBe(200);
    expect((await phone.post('/birthday', { birthday: '05-14' })).status).toBe(200);
    expect((await phone.post('/birthday', { birthday: '05-15' })).status).toBe(409);
    expect((await page()).mayAddBirthday).toBe(false);
    expect(JSON.stringify(await page())).not.toContain('05-14');
    expect(await shop.rows('guests')).toMatchObject([{ birthday: '05-14' }]);
    const other = await world.restaurant();
    const theirs = await other.phoneOf(await other.newGuest());
    const back = await theirs.post('/birthday', { guest: phone.link.guest, birthday: '01-01' });
    expect(back.status).toBe(404);
  });

  test('a guest stops messages themselves, and staff see it', async () => {
    const shop = await world.restaurant();
    const guest = await shop.newGuest({ visitedAt: ago(5 * HOUR) });
    const phone = await shop.phoneOf(guest);
    expect((await phone.post('/stop', {})).status).toBe(200);
    expect((await phone.post('/stop', {})).status).toBe(200);
    expect(await (await phone.page()).json()).toMatchObject({ gettingMessages: false });
    expect(await shop.manager.due()).toEqual([]);
    const path = `/api/customers/${guest.customerId}`;
    expect(await (await shop.manager.send('GET', path)).json()).toMatchObject({
      messages: { agreed: false },
    });
    expect((await shop.manager.ok('GET', '/stopped')).stopped).toMatchObject([
      { name: 'Meera', by: 'guest' },
    ]);
    expect(await shop.rows('stops')).toHaveLength(1);
    // They asked for messages again at the counter.
    await shop.manager.ok('POST', `/guests/${guest.guestId}/agree`, { id: randomUUID() });
    expect((await shop.manager.ok('GET', '/stopped')).stopped).toEqual([]);
  });

  test('stopping still works when the restaurant has not paid, and is closed when it is off', async () => {
    const shop = await world.restaurant();
    const guest = await shop.newGuest();
    const other = await shop.newGuest({ name: 'Other' });
    const [phone, second] = [await shop.phoneOf(guest), await shop.phoneOf(other)];
    await world.endTrial(shop.tenantId);
    expect(await (await phone.page()).json()).toMatchObject({ mayAnswer: false });
    expect((await phone.post('/feedback', { rating: 4 })).status).toBe(403);
    expect((await phone.post('/stop', {})).status).toBe(200);
    await shop.stop(other);
    expect(await shop.rows('stops')).toHaveLength(2);
    await shop.turn(false);
    expect((await second.page()).status).toBe(403);
  });
});

describe('visits from other docks', () => {
  test('come with points and stamps, and go when they are taken back', async () => {
    const shop = await world.restaurant();
    const guest = await shop.newGuest();
    const { customerId } = guest;
    const [visitId, stampId] = [randomUUID(), randomUUID()];
    const at = ago(5 * HOUR).toISOString();
    world.rewards.visits.set(visitId, { customerId, at, counts: true });
    world.punchCard.stamps.set(stampId, { customerId, at, counts: true });
    await shop.tell('rewards.visit.changed', visitId);
    await shop.tell('rewards.visit.changed', visitId);
    await shop.tell('punch-card.stamp.changed', stampId);
    expect(await shop.rows('visits')).toHaveLength(2);
    expect(await shop.manager.due()).toHaveLength(1);
    world.rewards.visits.set(visitId, { customerId, at, counts: false });
    await shop.tell('rewards.visit.changed', visitId);
    expect(await shop.manager.due()).toHaveLength(1);
    world.punchCard.stamps.set(stampId, { customerId, at, counts: false });
    await shop.tell('punch-card.stamp.changed', stampId);
    expect(await shop.manager.due()).toEqual([]);
  });

  test('nothing for a deleted guest, one that is not there, or while nothing may begin', async () => {
    const shop = await world.restaurant();
    const gone = await shop.newGuest();
    await shop.deleteGuest(gone);
    const visit = { at: NOON.toISOString(), counts: true };
    const [one, two] = [randomUUID(), randomUUID()];
    world.rewards.visits.set(one, { ...visit, customerId: gone.customerId });
    await shop.tell('rewards.visit.changed', one);
    world.rewards.visits.set(two, { ...visit, customerId: (await shop.newGuest()).customerId });
    await shop.tell('rewards.visit.changed', two, false);
    await shop.tell('rewards.visit.changed', randomUUID());
    expect(await shop.rows('visits')).toEqual([]);
  });
});

describe('guests from a file', () => {
  const row = (phone: string, changes: object = {}) => ({
    ...{ id: randomUUID(), consentId: randomUUID(), phone, agreed: false, ...changes },
  });
  test('only a yes in the file is a yes, and it never undoes a stop', async () => {
    const shop = await world.restaurant();
    const stopped = await shop.newGuest();
    await shop.stop(stopped);
    const rows = [
      row('9000000001', { agreed: true, name: 'Another name' }),
      row('9222200001', { agreed: true, name: 'Arjun', birthday: '12-28' }),
      row('9222200002', { name: 'Kiran' }),
    ];
    const upload = { rows };
    const counts = { added: 2, known: 0, stopped: 1, failed: 0 };
    expect(await shop.manager.ok('POST', '/upload', upload)).toEqual(counts);
    // Sent again after no answer: nobody is there twice, and nobody agrees twice.
    await shop.manager.ok('POST', '/upload', upload);
    const { guests, total } = await shop.manager.ok('GET', '/guests');
    expect(total).toBe(3);
    const by = Object.fromEntries(
      guests.map((g: { name: string; messages: string }) => [g.name, g.messages]),
    );
    expect(by).toEqual({ Meera: 'no', Arjun: 'yes', Kiran: 'never' });
    expect(await shop.manager.due()).toMatchObject([{ name: 'Arjun', kind: 'birthday' }]);
  });

  test('a yes needs the place where it was given, and nothing is saved without', async () => {
    const shop = await world.restaurant();
    const rows = [row('9333300001', { agreed: true })];
    expect((await shop.owner.call('POST', '/upload', { rows })).status).toBe(400);
    expect(await shop.rows('guests')).toEqual([]);
  });
});

describe('results', () => {
  test('count what followed each message', async () => {
    const shop = await world.restaurant();
    const [back, stopped] = [
      await shop.newGuest({ visitedAt: ago(5 * HOUR) }),
      await shop.newGuest({ name: 'Arjun', visitedAt: ago(5 * HOUR) }),
    ];
    for (const one of await shop.manager.due()) await shop.manager.sendIt(one);
    await (await shop.phoneOf(stopped)).post('/stop', {});
    await (await shop.phoneOf(back)).post('/feedback', { rating: 5 });
    // The same day is the same visit.
    await shop.visit(back, new Date(NOON.getTime() + HOUR));
    world.clock.now = new Date(NOON.getTime() + 10 * DAY);
    const thanks = async () =>
      (await shop.manager.ok('GET', '/results?days=30')).results.find(
        (r: { kind: string }) => r.kind === 'thank_you',
      );
    expect(await thanks()).toMatchObject({ sent: 2, cameBack: 0, answered: 1, stopped: 1 });
    await shop.visit(back, new Date(NOON.getTime() + 8 * DAY));
    expect(await thanks()).toMatchObject({ cameBack: 1 });
    expect((await shop.manager.call('GET', '/results?days=7')).status).toBe(400);
  });
});

describe('the records', () => {
  const TABLES = ['rules', 'templates', 'guests', 'visits', 'messages', 'feedback', 'stops'];
  async function full() {
    const shop = await world.restaurant();
    await shop.setRules();
    const guest = await shop.newGuest({ visitedAt: ago(5 * HOUR), birthday: '05-14' });
    const [one] = await shop.manager.due();
    if (one) await shop.manager.sendIt(one);
    const phone = await shop.phoneOf(guest);
    await phone.post('/feedback', { rating: 1, comment: 'Ask for Meera' });
    await phone.post('/stop', {});
    return { shop, guest };
  }
  test('keep what happened, and are all in the download', async () => {
    const { shop } = await full();
    for (const table of TABLES) {
      expect((await shop.rows(table)).length, table).toBeGreaterThan(0);
      for (const role of ['flicker_app', 'postgres'] as const) {
        for (const statement of [
          `UPDATE dk_follow_ups_${table} SET created_at = now() WHERE tenant_id = $1`,
          `DELETE FROM dk_follow_ups_${table} WHERE tenant_id = $1`,
        ]) {
          const run = withClient(world.cluster.url(role, 'data'), async (c) => {
            await c.query(`SELECT set_config('app.tenant_id', $1, false)`, [shop.tenantId]);
            return c.query(statement, [shop.tenantId]);
          });
          await expect(run, `${role} ${statement}`).rejects.toMatchObject({ code: '42501' });
        }
      }
    }
    await expect(
      world.superuser(`UPDATE dk_follow_ups_messages SET state = 'failed' WHERE tenant_id = $1`, [
        shop.tenantId,
      ]),
    ).rejects.toMatchObject({ code: '42501' });
    const res = await shop.owner.send('POST', '/api/export', {});
    expect(res.status).toBe(200);
    const files = unzipSync(new Uint8Array(await res.arrayBuffer()));
    for (const table of TABLES) {
      const text = strFromU8(files[`dk_follow_ups_${table}.csv`] ?? new Uint8Array());
      expect(text.trim().split('\n').length, table).toBeGreaterThan(1);
    }
  });

  test('a deleted guest leaves no birthday, no words and no page', async () => {
    const { shop, guest } = await full();
    const phone = await shop.phoneOf(guest);
    await shop.deleteGuest(guest);
    expect(await shop.rows('guests')).toMatchObject([{ birthday: null }]);
    expect(await shop.rows('feedback')).toMatchObject([{ rating: 1, comment: null }]);
    expect((await phone.page()).status).toBe(404);
    expect((await shop.manager.ok('GET', '/feedback')).feedback).toMatchObject([{ name: null }]);
    expect((await shop.manager.ok('GET', '/stopped')).stopped).toEqual([]);
  });
});

describe('the dock itself', () => {
  test('works in every state of its switch, and its records match the database', async () => {
    const shop = await world.restaurant();
    const headers = { 'x-email-session': shop.ownerKey };
    const post = (origin: string, recordId: string, body: object) => ({
      method: 'POST',
      headers: {
        ...{ ...headers, origin },
        ...{ 'content-type': 'application/json', 'x-record-id': recordId },
      },
      body: JSON.stringify(body),
    });
    const problems = await runDockMatrix({
      dock: world.dock,
      controlDb: world.get().databases.control,
      dataDb: world.get().dataDb,
      tenantId: shop.tenantId,
      hasOpenItems: false,
      resolveSession: async (c) =>
        c.req.header('x-email-session') === undefined
          ? { tenantId: shop.tenantId }
          : world.get().staff.resolveTenantSession(c),
      setDockControl: (dockId, stopped) =>
        withClient(world.cluster.url('postgres', 'control'), async (c) => {
          await c.query(
            `INSERT INTO dock_controls (dock_id, emergency_stopped) VALUES ($1, $2)
             ON CONFLICT (dock_id) DO UPDATE SET emergency_stopped = $2`,
            [dockId, stopped],
          );
        }),
      setTenantDock: world.setSwitch,
      probeWrite: async (app, origin, id) => {
        await world.superuser(
          `INSERT INTO customers (tenant_id, id, name) VALUES ($1, $2, 'Meera') ON CONFLICT DO NOTHING`,
          [shop.tenantId, id],
        );
        return app.request('/api/docks/follow-ups/guests', post(origin, id, { customerId: id }));
      },
      probeRead: (app) => app.request('/api/docks/follow-ups/guests', { headers }),
      probeSearch: (app, origin, recordId) =>
        app.request(
          '/api/docks/follow-ups/guests/find',
          post(origin, recordId, { customerId: randomUUID() }),
        ),
      readContains: async (res, id) => {
        const { guests } = (await res.json()) as { guests: { customerId: string }[] };
        return guests.some((g) => g.customerId === id);
      },
    });
    expect(problems).toEqual([]);
    const drift = await withClient(world.cluster.url('postgres', 'data'), (c) =>
      schemaDrift(c, [
        ...[schema.rules, schema.templates, schema.guests, schema.visits, schema.messages],
        ...[schema.feedback, schema.stops],
      ]),
    );
    expect(drift).toEqual([]);
  });
});
