import { randomUUID } from 'node:crypto';
import { describe, expect, test } from 'vitest';
import { sendDue, type AutomaticAnswer, type AutomaticMessage, type TextKey } from '../api/index';
import type { GiftTerms } from '../gift';
import { DAY, followUpsWorld, HOUR, NOON } from './world';

const world = followUpsWorld();
type Shop = Awaited<ReturnType<typeof world.restaurant>>;
const ago = (ms: number) => new Date(NOON.getTime() - ms);
const TWENTY: GiftTerms = {
  ...{ what: 'percent', percent: 20, mostPaise: 20_000, minSpendPaise: 50_000, days: 14 },
};
const KULFI: GiftTerms = {
  ...{ what: 'dish', dish: 'kulfi', paise: 12_000, minSpendPaise: null, days: 7 },
};
const withGift = async (gift: GiftTerms | null = TWENTY) => {
  const shop = await world.restaurant({ on: ['thank_you'] });
  await shop.turnRewards(true);
  await shop.setTemplate('thank_you', { gift });
  return shop;
};
const automatic = async (shop: Shop, view: object = {}) => {
  const texts = { thank_you: 'approved', thank_you_gift: 'approved', offer: 'approved' } as const;
  shop.mayGoByItself({ texts, ...view });
  await shop.setRules({ way: 'automatic' });
};
const ALL: readonly TextKey[] = ['thank_you', 'thank_you_gift', 'offer'];
/** One look of the server, with a stand-in for WhatsApp. */
const look = async (
  shop: Shop,
  {
    answer = { ok: true, id: `wamid.${randomUUID()}` },
    texts = ALL,
  }: { answer?: AutomaticAnswer; texts?: readonly TextKey[] } = {},
) => {
  const got: AutomaticMessage[] = [];
  const { withTenant, ...rest } = world.db();
  const result = await sendDue({
    ...{ dataDb: { withTenant, ...rest }, session: { tenantId: shop.tenantId } },
    now: () => world.clock.now,
    rewards: () => world.rewards.calls,
    outbox: {
      ...{ texts, restaurant: 'Sample Cafe' },
      reserve: async () => true,
      giveBack: async () => undefined,
      send: async (message) => {
        got.push(message);
        return answer;
      },
    },
  });
  return { got, result };
};

describe('a gift in a message', () => {
  test('has a code of its own, and the guest finds it on their page', async () => {
    const shop = await withGift();
    const guest = await shop.newGuest({ visitedAt: ago(5 * HOUR) });
    const [due] = await shop.manager.due();
    if (due === undefined) throw new Error('Nothing is due');
    const first = await shop.manager.open(due);
    const given = world.rewards.gifts.at(-1);
    expect(given).toMatchObject({
      ...{ customerId: guest.customerId, name: '20% off', lastDay: '2027-01-11' },
      ...{ discount: { type: 'percent', value: 20 }, mostPaise: 20_000, minSpendPaise: 50_000 },
    });
    const gift = {
      ...{ words: '20% off, up to ₹200, on a bill of ₹500 or more', code: given?.code },
      lastDay: '2027-01-11',
    };
    expect(first.gift).toEqual(gift);
    // Opened again before anybody said whether it went, it is the same one.
    expect(await shop.manager.open(due)).toMatchObject({ gift, messageId: first.messageId });
    await shop.manager.decide(first.messageId, true);
    const phone = await shop.phoneOf(guest);
    expect(await (await phone.page()).json()).toMatchObject({ gifts: [gift] });
    world.clock.now = new Date('2027-01-11T18:31:00Z');
    expect(await (await phone.page()).json()).toMatchObject({ gifts: [] });
  });

  test('ends when the message did not go, so that nobody collects codes', async () => {
    const shop = await withGift(KULFI);
    const guest = await shop.newGuest({ visitedAt: ago(5 * HOUR) });
    const [due] = await shop.manager.due();
    if (due === undefined) throw new Error('Nothing is due');
    const before = world.rewards.gifts.length;
    const { messageId, gift } = await shop.manager.open(due);
    expect(gift.words).toBe('Free kulfi');
    expect(world.rewards.gifts).toHaveLength(before + 1);
    await shop.manager.decide(messageId, false);
    expect(world.rewards.gifts).toHaveLength(before);
    expect(await (await (await shop.phoneOf(guest)).page()).json()).toMatchObject({ gifts: [] });
  });

  test('is left out while Rewards is off', async () => {
    const shop = await withGift();
    await shop.turnRewards(false);
    await shop.newGuest({ visitedAt: ago(5 * HOUR) });
    expect(await shop.owner.ok('GET', '/rules')).toMatchObject({ canGive: false });
    const [due] = await shop.manager.due();
    if (due === undefined) throw new Error('Nothing is due');
    expect(await shop.manager.open(due)).toMatchObject({ gift: null });
  });

  test('goes by itself in the text that WhatsApp approved for it, or waits', async () => {
    const shop = await withGift();
    await automatic(shop);
    await shop.newGuest({ name: 'Ravi', agreed: false });
    await shop.startChat(shop.numberOf(1), ago(5 * HOUR));
    expect((await look(shop, { texts: ['thank_you'] })).got).toEqual([]);
    const before = world.rewards.gifts.length;
    const account = { ok: false, problem: 'payment', about: 'account' } as const;
    await look(shop, { answer: account });
    expect(world.rewards.gifts).toHaveLength(before);
    const { got } = await look(shop);
    const code = world.rewards.gifts.at(-1)?.code ?? '';
    const words = '20% off, up to ₹200, on a bill of ₹500 or more';
    expect(got).toMatchObject([
      { text: 'thank_you_gift', fills: ['Ravi', 'Sample Cafe', words, code, '11 January'] },
    ]);
    expect((await look(shop)).got).toEqual([]);
  });

  test('has sensible terms', async () => {
    const shop = await withGift();
    const body = { kind: 'thank_you', active: true, words: 'Hi', afterHours: 3 };
    for (const wrong of [
      { ...TWENTY, percent: 101 },
      { ...TWENTY, days: 0 },
      { ...TWENTY, minSpendPaise: 50 },
      { ...KULFI, dish: ' ' },
      { ...KULFI, percent: 5 },
    ]) {
      const res = await shop.owner.call('POST', '/templates', {
        ...{ ...body, id: randomUUID(), gift: wrong },
      });
      expect(res.status, JSON.stringify(wrong)).toBe(400);
    }
  });
});

describe('an offer to many', () => {
  /** A regular, one who stayed away, one who was never here, and one who said no. */
  const crowd = async (shop: Shop) => {
    const regular = await shop.newGuest({ name: 'Regular' });
    for (const days of [2, 9, 20]) await shop.visit(regular, ago(days * DAY));
    const away = await shop.newGuest({ name: 'Away', visitedAt: ago(200 * DAY) });
    const fresh = await shop.newGuest({ name: 'New' });
    await shop.newGuest({ name: 'No', agreed: false, visitedAt: ago(3 * DAY) });
    return { regular, away, fresh };
  };
  const offer = (guests: number, changes: object = {}) => ({
    ...{ id: randomUUID(), audience: 'all', gift: KULFI, guests, ...changes },
  });
  const quiet = async () => {
    const shop = await world.restaurant({ on: [] });
    await shop.turnRewards(true);
    return shop;
  };

  test('shows how many it reaches, and goes to those and nobody else', async () => {
    const shop = await quiet();
    const { regular } = await crowd(shop);
    const { plan, offers } = await shop.owner.ok('GET', '/offers');
    expect(offers).toEqual([]);
    expect(plan).toMatchObject({
      ...{ way: 'tap', canGive: true, messagePaise: 0 },
      counts: [
        { audience: 'all', guests: 3 },
        { audience: 'regulars', guests: 1 },
        { audience: 'away', guests: 1 },
      ],
    });
    expect(await shop.owner.refused('/offers', offer(2))).toBe('more_guests');
    const body = offer(1, { audience: 'regulars' });
    await shop.owner.ok('POST', '/offers', body);
    await shop.owner.ok('POST', '/offers', body);
    // Who agrees later is not in it.
    await shop.newGuest({ name: 'Later' });
    const due = await shop.manager.due();
    expect(due).toMatchObject([{ guestId: regular.guestId, kind: 'offer', about: body.id }]);
    await shop.manager.sendIt(due[0] as never);
    expect(await shop.manager.due()).toEqual([]);
    expect((await shop.owner.ok('GET', '/offers')).offers).toMatchObject([
      { id: body.id, words: 'Free kulfi', guests: 1, sent: 1, state: 'going' },
    ]);
    const { results } = await shop.owner.ok('GET', '/results');
    expect(results).toContainEqual(expect.objectContaining({ kind: 'offer', sent: 1 }));
  });

  test('can be stopped, and ends by itself', async () => {
    const shop = await quiet();
    await crowd(shop);
    const body = offer(3);
    await shop.owner.ok('POST', '/offers', body);
    const [one] = await shop.manager.due();
    await shop.owner.ok('POST', `/offers/${body.id}/stop`, {});
    expect(await shop.manager.due()).toEqual([]);
    expect(await shop.manager.cannotOpen(one as never)).toBe('not_due');
    const second = offer(3);
    await shop.owner.ok('POST', '/offers', second);
    expect(await shop.manager.due()).toHaveLength(3);
    world.clock.now = new Date(NOON.getTime() + 8 * DAY);
    expect(await shop.manager.due()).toEqual([]);
    expect((await shop.owner.ok('GET', '/offers')).offers).toMatchObject([
      { id: second.id, state: 'ended' },
      { id: body.id, state: 'stopped' },
    ]);
    const missing = await shop.owner.call('POST', `/offers/${randomUUID()}/stop`, {});
    expect(missing.status).toBe(404);
  });

  test('keeps to a stop, to one message a day and to the limit for one guest', async () => {
    const shop = await quiet();
    const { regular, away, fresh } = await crowd(shop);
    await shop.setRules({ mostMessages: 1 });
    const first = offer(3);
    await shop.owner.ok('POST', '/offers', first);
    await shop.stop(away);
    const due = await shop.manager.due();
    expect(due.map((d) => d.guestId).sort()).toEqual([regular.guestId, fresh.guestId].sort());
    await shop.manager.sendIt(due.find((d) => d.guestId === regular.guestId) as never);
    world.clock.now = new Date(NOON.getTime() + DAY);
    // The regular had as many as one guest may get, and the other one stopped.
    const { plan } = await shop.owner.ok('GET', '/offers');
    expect(plan.counts[0]).toEqual({ audience: 'all', guests: 1 });
    await shop.owner.ok('POST', '/offers', offer(1));
    expect((await shop.manager.due()).map((d) => d.guestId)).toEqual([fresh.guestId]);
  });

  test('by itself goes only to who opened the chat, within what is left this month', async () => {
    const shop = await quiet();
    await crowd(shop);
    await shop.startChat(shop.numberOf(1), ago(DAY));
    await shop.startChat(shop.numberOf(2), ago(DAY));
    await automatic(shop, { limit: 10, sent: 9 });
    const { plan } = await shop.owner.ok('GET', '/offers');
    expect(plan).toMatchObject({ way: 'automatic', left: 1, messagePaise: 86 });
    expect(plan.counts[0]).toEqual({ audience: 'all', guests: 2 });
    expect(await shop.owner.refused('/offers', offer(2))).toBe('over_limit');
    await automatic(shop, { texts: {} });
    expect(await shop.owner.refused('/offers', offer(2))).toBe('not_approved');
    await automatic(shop);
    await shop.owner.ok('POST', '/offers', offer(2));
    const { got } = await look(shop);
    expect(got.map((m) => m.text)).toEqual(['offer', 'offer']);
    expect(new Set(got.map((m) => m.fills[3])).size).toBe(2);
    expect((await look(shop)).got).toEqual([]);
  });

  test('needs Rewards and a manager, and is nothing to another restaurant', async () => {
    const [shop, other] = [await quiet(), await quiet()];
    await crowd(shop);
    const body = offer(3);
    await shop.owner.ok('POST', '/offers', body);
    const waiter = await shop.till('waiter');
    expect((await waiter.call('GET', '/offers')).status).toBe(403);
    expect((await waiter.call('POST', '/offers', offer(3))).status).toBe(403);
    expect((await other.owner.ok('GET', '/offers')).offers).toEqual([]);
    expect((await other.owner.call('POST', `/offers/${body.id}/stop`, {})).status).toBe(404);
    expect(await other.owner.refused('/offers', offer(3))).toBe('no_guests');
    await shop.turnRewards(false);
    expect(await shop.manager.due()).toEqual([]);
    expect(await shop.owner.refused('/offers', offer(3))).toBe('no_gifts');
  });
});
