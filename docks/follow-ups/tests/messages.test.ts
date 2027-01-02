import { randomUUID } from 'node:crypto';
import { describe, expect, test } from 'vitest';
import {
  sendDue,
  type AutomaticAnswer,
  type AutomaticMessage,
  type GuestView,
  type Outbox,
} from '../api/index';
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
  /** Stands in for WhatsApp: nothing leaves this process. */
  const pretend = (
    answer: (message: AutomaticMessage) => AutomaticAnswer | Promise<AutomaticAnswer> = (m) => ({
      ...{ ok: true, id: `wamid.${m.id}` },
    }),
    limit = 100,
  ) => {
    const got: AutomaticMessage[] = [];
    const counts = { sent: 0 };
    const outbox: Outbox = {
      texts: ['thank_you', 'birthday', 'thank_you_gift', 'offer'],
      restaurant: 'Sample Cafe',
      reserve: async () => counts.sent < limit && (counts.sent += 1) > 0,
      giveBack: async () => void (counts.sent -= 1),
      send: async (message) => {
        got.push(message);
        return answer(message);
      },
    };
    return { got, counts, outbox };
  };
  const run = (shop: Shop, { outbox }: ReturnType<typeof pretend>, mayGoOn?: () => boolean) =>
    sendDue({
      ...{ dataDb: world.get().dataDb, session: { tenantId: shop.tenantId }, outbox },
      rewards: () => world.rewards.calls,
      now: () => world.clock.now,
      ...(mayGoOn !== undefined ? { mayGoOn } : {}),
    });
  const automatic = { way: 'automatic' };
  /** A restaurant that sends by itself, and guests who came and opened its chat. */
  const open = async (guests = 1) => {
    const shop = await world.restaurant();
    shop.mayGoByItself();
    await shop.setRules(automatic);
    const people: GuestView[] = [];
    for (let i = 1; i <= guests; i += 1) {
      people.push(await shop.newGuest({ name: `Guest ${i}`, agreed: false }));
      await shop.startChat(shop.numberOf(i), ago(5 * HOUR));
    }
    return { shop, people };
  };
  const nothing = { sent: 0, failed: 0, texts: [] };

  test('stays locked until we opened it for the restaurant', async () => {
    const shop = await world.restaurant();
    const rules = {
      ...{ id: randomUUID(), mostMessages: 4, fromMinute: 540, toMinute: 1260, reviewUrl: null },
      ...automatic,
    };
    expect(await shop.owner.refused('/rules', rules)).toBe('not_connected');
    shop.mayGoByItself({ phone: null });
    expect(await shop.owner.refused('/rules', rules)).toBe('not_connected');
    shop.mayGoByItself();
    expect(await shop.owner.ok('GET', '/rules')).toMatchObject({
      ...{ rules: { way: 'tap' }, whatsApp: { limit: 100 } },
    });
    expect((await shop.owner.ok('POST', '/rules', rules)).rules.way).toBe('automatic');
  });

  test('sends what is due once, only to who opened the chat, and only in the hours', async () => {
    const shop = await world.restaurant();
    shop.mayGoByItself();
    const whatsApp = pretend();
    await shop.newGuest({ visitedAt: ago(5 * HOUR) });
    await shop.startChat(shop.numberOf(1), ago(5 * HOUR));
    // Agreed with the staff, and never wrote to us: only staff may write to them.
    await shop.newGuest({ name: 'Staff only', visitedAt: ago(5 * HOUR) });
    await shop.newGuest({ name: 'No', agreed: false, visitedAt: ago(5 * HOUR) });
    expect(await run(shop, whatsApp)).toEqual(nothing);
    await shop.setRules(automatic);
    world.clock.now = new Date('2026-12-28T15:30:00Z');
    expect(await run(shop, whatsApp)).toEqual(nothing);
    world.clock.now = NOON;
    const both = await Promise.all([run(shop, whatsApp), run(shop, whatsApp)]);
    expect(both.reduce((n, r) => n + r.sent, 0)).toBe(1);
    await run(shop, whatsApp);
    expect(whatsApp.got).toMatchObject([
      { to: '+919000000001', fills: ['Meera', 'Sample Cafe'], text: 'thank_you' },
    ]);
    expect(whatsApp.got[0]?.page).toMatch(/^[0-9a-z]{16}-[0-9a-z]{16}$/);
    expect(whatsApp.counts.sent).toBe(1);
    expect(await shop.rows('messages')).toMatchObject([
      { state: 'sent', way: 'automatic', provider_id: `wamid.${whatsApp.got[0]?.id}` },
    ]);
  });

  test('a failed or lost one is never tried again', async () => {
    const { shop } = await open();
    const whatsApp = pretend(() => ({ ok: false, problem: 'no_answer', about: 'unknown' }));
    expect(await run(shop, whatsApp)).toMatchObject({ sent: 0, failed: 1 });
    // It may have gone, so it counts.
    expect(whatsApp.counts.sent).toBe(1);
    expect(await run(shop, whatsApp)).toEqual(nothing);
    await shop.newGuest({ name: 'Lost', agreed: false });
    await shop.startChat(shop.numberOf(2), ago(5 * HOUR));
    const crash = pretend(() => Promise.reject(new Error('The server stopped')));
    await expect(run(shop, crash)).rejects.toThrow('stopped');
    world.clock.now = new Date(NOON.getTime() + HOUR / 2);
    expect(await run(shop, whatsApp)).toEqual(nothing);
    expect(whatsApp.got).toHaveLength(1);
    const problems = (await shop.rows<{ problem: string }>('messages')).map((m) => m.problem);
    expect(problems.sort()).toEqual(['lost', 'no_answer']);
  });

  test('who says stop while others get theirs gets nothing', async () => {
    const { shop, people } = await open(2);
    const whatsApp = pretend(async (message) => {
      // The other one stops while this one is on its way.
      const other = people.find((g) => !message.fills[0]?.includes(g.name ?? '-'));
      if (other !== undefined) await shop.stop(other);
      return { ok: true, id: 'wamid.one' };
    });
    expect(await run(shop, whatsApp)).toMatchObject({ sent: 1 });
    expect(whatsApp.got).toHaveLength(1);
    expect(whatsApp.counts.sent).toBe(1);
  });

  test('a start that is told late does not undo a stop', async () => {
    const { shop, people } = await open();
    const [guest] = people as [GuestView];
    await shop.stop(guest);
    await shop.startChat(shop.numberOf(1), ago(HOUR));
    const whatsApp = pretend();
    expect(await run(shop, whatsApp)).toEqual(nothing);
    // A new one is a new yes. The same one told again is not.
    world.clock.now = new Date(Date.now() + 1000);
    await shop.startChat(shop.numberOf(1), world.clock.now, 'wamid.again');
    const now = async () =>
      (await shop.manager.ok('GET', `/guests/${guest.guestId}`)).guest.messages;
    expect(await now()).toBe('yes');
    await shop.stop(guest);
    await shop.startChat(shop.numberOf(1), world.clock.now, 'wamid.again');
    expect(await now()).toBe('no');
  });

  test('at the limit, and when the server stops, the rest waits', async () => {
    const { shop } = await open(3);
    const two = pretend(undefined, 2);
    expect(await run(shop, two)).toMatchObject({ sent: 2 });
    let left = 0;
    expect(await run(shop, pretend(), () => left-- > 0)).toEqual(nothing);
    left = 1;
    expect(await run(shop, pretend(), () => left-- > 0)).toMatchObject({ sent: 1 });
    expect(await shop.rows('messages')).toHaveLength(3);
  });

  test('a fault that is ours keeps the message for later', async () => {
    const { shop } = await open(2);
    const payment = pretend(() => ({ ok: false, problem: 'payment', about: 'account' }));
    expect(await run(shop, payment)).toEqual({ ...nothing, account: 'payment' });
    expect(payment.got).toHaveLength(1);
    const text = pretend(() => ({ ok: false, problem: 'meta_132015', about: 'text' }));
    expect(await run(shop, text)).toEqual({ ...nothing, texts: ['thank_you'] });
    expect([payment.counts.sent, text.counts.sent]).toEqual([0, 0]);
    expect(await run(shop, pretend())).toMatchObject({ sent: 2 });
  });
});
