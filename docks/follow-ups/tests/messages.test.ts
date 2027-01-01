import { randomUUID } from 'node:crypto';
import { describe, expect, test } from 'vitest';
import { createWhatsApp, sendDue, type WhatsAppMessage } from '../api/index';
import { DAY, followUpsWorld, HOUR, NOON } from './world';

const world = followUpsWorld();
const ago = (ms: number) => new Date(NOON.getTime() - ms);
type Shop = Awaited<ReturnType<typeof world.restaurant>>;
const kinds = async (shop: Shop) => (await shop.manager.due()).map((d) => d.kind);

describe('who is due', () => {
  test('a thank-you some hours after the visit, once, and not days later', async () => {
    const shop = await world.restaurant();
    const guest = await shop.newGuest({ visitedAt: ago(2 * HOUR) });
    expect(await shop.manager.due()).toEqual([]);
    world.clock.now = new Date(NOON.getTime() + HOUR);
    const [one] = await shop.manager.due();
    expect(one).toEqual({
      ...{ guestId: guest.guestId, kind: 'thank_you', about: '2026-12-28', name: 'Meera' },
    });
    // A second visit that day is the same thank-you.
    await shop.visit(guest, ago(HOUR));
    await shop.visit(guest, ago(4 * HOUR));
    world.clock.now = new Date(NOON.getTime() + 74 * HOUR);
    expect(await kinds(shop)).toEqual([]);
  });

  test('a win-back after so many days without a visit, but not for everybody of years ago', async () => {
    const shop = await world.restaurant();
    await shop.newGuest({ name: 'Recent', visitedAt: ago(44 * DAY) });
    const away = await shop.newGuest({ name: 'Away', visitedAt: ago(46 * DAY) });
    await shop.newGuest({ name: 'Long ago', visitedAt: ago(106 * DAY) });
    expect((await shop.manager.due()).map((d) => [d.name, d.kind])).toEqual([['Away', 'win_back']]);
    await shop.visit(away, ago(HOUR));
    expect(await shop.manager.due()).toEqual([]);
  });

  test('a birthday comes before the others, and one message a day is enough', async () => {
    const shop = await world.restaurant();
    await shop.newGuest({ birthday: '12-28', visitedAt: ago(5 * HOUR) });
    await shop.newGuest({ name: 'Tomorrow', birthday: '12-29' });
    const [one, ...others] = await shop.manager.due();
    expect(one).toMatchObject({ kind: 'birthday', about: '2026' });
    expect(others).toEqual([]);
    if (one) await shop.manager.sendIt(one);
    expect(await kinds(shop)).toEqual([]);
    world.clock.now = new Date(NOON.getTime() + DAY);
    expect((await shop.manager.due()).map((d) => d.kind)).toEqual(['birthday', 'thank_you']);
  });

  test('nothing while a message is switched off, or nothing was ever switched on', async () => {
    const shop = await world.restaurant({ on: [] });
    await shop.newGuest({ visitedAt: ago(5 * HOUR), birthday: '12-28' });
    expect(await shop.manager.ok('GET', '/queue')).toMatchObject({ active: false, due: [] });
    await shop.setTemplate('thank_you');
    expect(await kinds(shop)).toEqual(['thank_you']);
    await shop.setTemplate('thank_you', { active: false });
    expect(await kinds(shop)).toEqual([]);
  });

  test('guests who did not agree never hide the others, however many there are', async () => {
    const shop = await world.restaurant();
    const visitedAt = ago(5 * HOUR);
    await shop.newGuest({ visitedAt });
    const { tenantId } = shop;
    await world.superuser(
      `WITH new AS (INSERT INTO customers (tenant_id, id, name)
                    SELECT $1, gen_random_uuid(), 'Somebody' FROM generate_series(1, 450) RETURNING id),
            g AS (INSERT INTO dk_follow_ups_guests (tenant_id, id, customer_id, code)
                  SELECT $1, id, id, translate(substr(md5(id::text), 1, 16), 'ilou', '0000') FROM new
                  RETURNING id)
       INSERT INTO dk_follow_ups_visits (tenant_id, id, guest_id, source, day, visited_at)
       SELECT $1, gen_random_uuid(), id, 'staff', $2, $3 FROM g`,
      [tenantId, '2026-12-28', ago(4 * HOUR)],
    );
    expect(await shop.manager.ok('GET', '/queue')).toMatchObject({
      ...{ due: [{ name: 'Meera' }], more: false },
    });
  });
});

describe('consent', () => {
  test('nobody is listed or written to without a yes, and a stop counts at once', async () => {
    const shop = await world.restaurant();
    const visitedAt = ago(5 * HOUR);
    const never = await shop.newGuest({ name: 'Never asked', agreed: false, visitedAt });
    const guest = await shop.newGuest({ visitedAt });
    const [one, ...others] = await shop.manager.due();
    expect(one?.guestId).toBe(guest.guestId);
    expect(others).toEqual([]);
    if (!one) return;
    expect(await shop.manager.cannotOpen({ ...one, guestId: never.guestId })).toBe('no_consent');
    await shop.stop(guest);
    expect(await shop.manager.due()).toEqual([]);
    expect(await shop.manager.cannotOpen(one)).toBe('no_consent');
    expect(await shop.rows('messages')).toEqual([]);
    // Opened before the stop, it cannot be opened again after it.
    const other = await shop.newGuest({ name: 'Other', visitedAt });
    const [two] = await shop.manager.due();
    if (!two) throw new Error('Nobody is due');
    await shop.manager.open(two);
    await shop.stop(other);
    expect(await shop.manager.cannotOpen(two)).toBe('no_consent');
  });

  test('a new number stops messages, and so does deleting the guest', async () => {
    const shop = await world.restaurant();
    const visitedAt = ago(5 * HOUR);
    const moved = await shop.newGuest({ visitedAt });
    const gone = await shop.newGuest({ name: 'Gone', visitedAt });
    const due = await shop.manager.due();
    expect(due).toHaveLength(2);
    const path = `/api/customers/${moved.customerId}`;
    expect((await shop.manager.send('PATCH', path, { phone: '9111100000' })).status).toBe(200);
    await shop.deleteGuest(gone);
    expect(await shop.manager.due()).toEqual([]);
    const theirs = due.find((d) => d.guestId === gone.guestId);
    const body = theirs && shop.manager.key(theirs);
    expect((await shop.manager.call('POST', '/messages', body)).status).toBe(404);
  });
});

describe('sending by hand', () => {
  test('gives the number and the words, and goes once', async () => {
    const shop = await world.restaurant();
    const guest = await shop.newGuest({ visitedAt: ago(5 * HOUR) });
    const queue = await shop.manager.ok('GET', '/queue');
    expect(JSON.stringify(queue)).not.toMatch(/90000/);
    const [one] = queue.due;
    const opened = await shop.manager.open(one);
    expect(opened).toMatchObject({ phone: '+919000000001', name: 'Meera' });
    expect(opened.link.guest).toMatch(/^[0-9a-z]{16}$/);
    // Opened again by somebody else before anyone said that it went: the same message.
    expect((await shop.owner.open(one)).messageId).toBe(opened.messageId);
    const after = await shop.manager.ok('GET', '/queue');
    expect(after).toMatchObject({ due: [], open: [{ messageId: opened.messageId }] });
    await shop.manager.decide(opened.messageId, true);
    await shop.manager.decide(opened.messageId, true);
    expect(await shop.manager.refused(`/messages/${opened.messageId}/done`, { sent: false })).toBe(
      'already_done',
    );
    expect(await shop.manager.cannotOpen(one)).toBe('already_done');
    expect(await shop.rows('messages')).toMatchObject([{ state: 'sent', way: 'tap' }]);
    const seen = await shop.manager.ok('GET', `/guests/${guest.guestId}`);
    expect(seen.messages).toMatchObject([{ kind: 'thank_you', state: 'sent' }]);
    const log = await world.superuser<{ action: string; details: object }>(
      `SELECT action, details FROM activity_log WHERE tenant_id = $1`,
      [shop.tenantId],
    );
    expect(log.map((l) => l.action)).toEqual(
      expect.arrayContaining(['customer.phone_shown', 'follow_ups.message_sent']),
    );
    expect(JSON.stringify(log)).not.toMatch(/Meera|90000/);
  });

  test('one that did not go comes back, and a skipped one does not', async () => {
    const shop = await world.restaurant();
    await shop.newGuest({ visitedAt: ago(5 * HOUR) });
    const [one] = await shop.manager.due();
    if (!one) throw new Error('Nobody is due');
    const { messageId } = await shop.manager.open(one);
    await shop.manager.decide(messageId, false);
    expect(await shop.manager.due()).toEqual([one]);
    await shop.manager.ok('POST', '/messages/skip', shop.manager.key(one));
    expect(await shop.manager.due()).toEqual([]);
    expect(await shop.manager.cannotOpen(one)).toBe('already_done');
  });

  test('two people at the same time begin one message', async () => {
    const shop = await world.restaurant();
    await shop.newGuest({ visitedAt: ago(5 * HOUR) });
    const [one] = await shop.manager.due();
    if (!one) throw new Error('Nobody is due');
    const all = await Promise.all([1, 2, 3, 4].map(() => shop.manager.open(one)));
    expect(new Set(all.map((a) => a.messageId)).size).toBe(1);
    expect(await shop.rows('messages')).toHaveLength(1);
  });

  test('not in quiet hours, not above the limit, and only what is due', async () => {
    const shop = await world.restaurant();
    const guest = await shop.newGuest({ visitedAt: ago(5 * HOUR) });
    const [one] = await shop.manager.due();
    if (!one) throw new Error('Nobody is due');
    // 9 in the evening in India.
    world.clock.now = new Date('2026-12-28T15:30:00Z');
    expect((await shop.manager.ok('GET', '/queue')).quiet).toBe(true);
    expect(await shop.manager.cannotOpen(one)).toBe('quiet_hours');
    world.clock.now = NOON;
    expect(await shop.manager.cannotOpen({ ...one, about: '2026-12-27' })).toBe('not_due');
    expect(await shop.manager.cannotOpen({ ...one, kind: 'win_back' })).toBe('not_due');
    await shop.setRules({ mostMessages: 1 });
    await shop.manager.sendIt(one);
    await shop.visit(guest, new Date(NOON.getTime() + 5 * DAY));
    world.clock.now = new Date(NOON.getTime() + 6 * DAY);
    expect(await shop.manager.due()).toEqual([]);
    const next = { ...one, about: '2027-01-02' };
    expect(await shop.manager.cannotOpen(next)).toBe('not_due');
    await shop.setRules({ mostMessages: 2 });
    expect(await shop.manager.due()).toMatchObject([{ about: '2027-01-02' }]);
  });
});

describe('the automatic way', () => {
  const account = {
    phoneNumberId: '1000001',
    templates: { thank_you: { name: 'thank_you', language: 'en' } },
  };
  /** Stands in for WhatsApp: nothing leaves this process. */
  const pretend = (answer: () => { ok: true; id: string } | { ok: false; problem: string }) => {
    const got: WhatsAppMessage[] = [];
    return {
      got,
      send: async (message: WhatsAppMessage) => {
        got.push(message);
        return answer();
      },
    };
  };
  const run = (shop: Shop, whatsApp: ReturnType<typeof pretend>) =>
    sendDue({
      ...{ dataDb: world.get().dataDb, session: { tenantId: shop.tenantId }, account, whatsApp },
      now: () => world.clock.now,
    });
  const automatic = { way: 'automatic' };

  test('stays locked until WhatsApp is connected', async () => {
    const shop = await world.restaurant();
    const rules = {
      ...{ id: randomUUID(), mostMessages: 4, fromMinute: 540, toMinute: 1260, reviewUrl: null },
      ...automatic,
    };
    expect(await shop.owner.refused('/rules', rules)).toBe('not_connected');
    expect(await shop.owner.ok('GET', '/rules')).toMatchObject({
      ...{ connected: false, rules: { way: 'tap' } },
    });
    world.connected.add(shop.tenantId);
    expect((await shop.owner.ok('POST', '/rules', rules)).rules.way).toBe('automatic');
  });

  test('sends what is due once, only to who agreed, and only in the hours', async () => {
    const shop = await world.restaurant();
    world.connected.add(shop.tenantId);
    const whatsApp = pretend(() => ({ ok: true, id: 'wamid.made-up' }));
    await shop.newGuest({ visitedAt: ago(5 * HOUR) });
    await shop.newGuest({ name: 'No', agreed: false, visitedAt: ago(5 * HOUR) });
    // No approved text for this kind.
    await shop.newGuest({ name: 'Birthday', birthday: '12-28' });
    expect(await run(shop, whatsApp)).toEqual({ sent: 0, failed: 0 });
    await shop.setRules(automatic);
    world.clock.now = new Date('2026-12-28T15:30:00Z');
    expect(await run(shop, whatsApp)).toEqual({ sent: 0, failed: 0 });
    world.clock.now = NOON;
    const both = await Promise.all([run(shop, whatsApp), run(shop, whatsApp)]);
    expect(both.reduce((n, r) => n + r.sent, 0)).toBe(1);
    await run(shop, whatsApp);
    expect(whatsApp.got).toMatchObject([{ to: '+919000000001', name: 'Meera' }]);
    expect(whatsApp.got[0]?.page).toMatch(/^[0-9a-z]{16}\/[0-9a-z]{16}$/);
    expect(await shop.rows('messages')).toMatchObject([
      { state: 'sent', way: 'automatic', provider_id: 'wamid.made-up' },
    ]);
  });

  test('a failed or lost one is never tried again', async () => {
    const shop = await world.restaurant();
    world.connected.add(shop.tenantId);
    await shop.setRules(automatic);
    await shop.newGuest({ visitedAt: ago(5 * HOUR) });
    const whatsApp = pretend(() => ({ ok: false, problem: 'no_answer' }));
    expect(await run(shop, whatsApp)).toEqual({ sent: 0, failed: 1 });
    expect(await run(shop, whatsApp)).toEqual({ sent: 0, failed: 0 });
    await shop.newGuest({ name: 'Lost', visitedAt: ago(5 * HOUR) });
    const crash = { got: [], send: () => Promise.reject(new Error('The server stopped')) };
    await expect(run(shop, crash as never)).rejects.toThrow('stopped');
    world.clock.now = new Date(NOON.getTime() + HOUR / 2);
    expect(await run(shop, whatsApp)).toEqual({ sent: 0, failed: 0 });
    expect(whatsApp.got).toHaveLength(1);
    const problems = (await shop.rows<{ problem: string }>('messages')).map((m) => m.problem);
    expect(problems.sort()).toEqual(['lost', 'no_answer']);
  });

  test('asks Meta as it wants to be asked, and keeps nothing of its words', async () => {
    const asked: { url: string; init: RequestInit }[] = [];
    let answer = Response.json({ messages: [{ id: 'wamid.1' }] });
    const whatsApp = createWhatsApp({
      ...{ accessToken: 'placeholder', version: 'v0.0' },
      fetch: async (url, init) => {
        asked.push({ url: String(url), init: init ?? {} });
        return answer;
      },
    });
    const message = {
      ...{ phoneNumberId: '1000001', to: '+919000000001', name: 'Meera', page: 'a/b' },
      template: { name: 'thank_you', language: 'en' },
    };
    expect(await whatsApp.send(message)).toEqual({ ok: true, id: 'wamid.1' });
    expect(asked[0]?.url).toBe('https://graph.facebook.com/v0.0/1000001/messages');
    expect(JSON.parse(String(asked[0]?.init.body))).toMatchObject({
      ...{ messaging_product: 'whatsapp', to: '919000000001', type: 'template' },
      template: { name: 'thank_you', language: { code: 'en' } },
    });
    answer = Response.json(
      { error: { code: 131026, message: 'No account for 919000000001' } },
      { status: 400 },
    );
    expect(await whatsApp.send(message)).toEqual({ ok: false, problem: 'meta_131026' });
    answer = new Response('<html>', { status: 502 });
    expect(await whatsApp.send(message)).toEqual({ ok: false, problem: 'http_502' });
  });
});
