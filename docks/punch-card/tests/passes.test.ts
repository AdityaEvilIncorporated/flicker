import { createHash, randomUUID } from 'node:crypto';
import { expect, test, vi } from 'vitest';
import { createWalletPasses, standInWallet } from '../api/index';
import { punchCardWorld } from './world';

/** Guests' cards in Google Wallet, on the real routes and database, with a stand-in for Google. */
vi.setConfig({ testTimeout: 30_000 });
const ORIGIN = 'https://order.example.test';
const { wallet, passes: there, state } = standInWallet(ORIGIN);
/** Restaurants without the button. */
const without = new Set<string>();
const problems = vi.fn();
const world = punchCardWorld({
  passes: createWalletPasses({
    wallet,
    mayUse: (tenantId) => !without.has(tenantId),
    waitsMs: [30, 30, 30],
    onProblem: problems,
  }),
});

async function setUp(more: object = {}) {
  const shop = await world.restaurant(more);
  const till = await shop.till();
  const cardId = await shop.newCard({ name: 'Meera Made-Up', phone: '9000012345' });
  const link = (await till.ok('POST', `/cards/${cardId}/link`, {})) as {
    place: string;
    card: string;
  };
  const get = async (path: string) => {
    const res = await world.get().app.request(`/api/public/${link.place}/docks/punch-card${path}`);
    return { status: res.status, type: res.headers.get('content-type'), res };
  };
  const add = async () => (await (await get(`/cards/${link.card}/wallet`)).res.json()) as unknown;
  const hash = createHash('sha256').update(link.card).digest('hex').slice(0, 32);
  const passId = `${wallet.issuerId}.c${hash}`;
  const pass = () => there.get(passId);
  return { shop, till, cardId, link, get, add, pass, passId };
}
const points = (stamps: string) => ({ loyaltyPoints: { balance: { string: stamps } } });

test('a guest adds the card, and each stamp, reward and use reaches the pass', async () => {
  const { till, cardId, add, pass, passId } = await setUp();
  await till.stamp(cardId);
  expect(pass()).toBeUndefined();
  expect(await add()).toEqual({
    url: `https://pay.google.com/gp/v/save/${passId}`,
  });
  expect(pass()).toMatchObject({ state: 'ACTIVE', ...points('1/3') });
  await till.stamp(cardId);
  await vi.waitFor(() => expect(pass()).toMatchObject(points('2/3')));
  await till.stamp(cardId);
  await vi.waitFor(() =>
    expect(pass()).toMatchObject({ ...points('0/3'), textModulesData: [{ id: 'ready' }, {}] }),
  );
  const [reward] = (await till.card(cardId)).rewards;
  expect((await till.use(reward?.id ?? '')).status).toBe(200);
  await vi.waitFor(() => expect(pass()?.['textModulesData']).toMatchObject([{ id: 'reward' }]));
});

test('nothing at Google is about the person', async () => {
  const { shop, cardId, add } = await setUp();
  await add();
  const all = JSON.stringify([...there]);
  for (const secret of ['Meera', '90000', cardId, shop.tenantId, await shop.customerOf(cardId)]) {
    expect(all).not.toContain(secret);
  }
});

test('a stamp given without internet reaches the pass', async () => {
  const { shop, till, link, add, pass } = await setUp();
  await add();
  const send = await shop.offline(till);
  expect(await send({ card: { code: link.card }, reference: 'B-1' })).toBe('saved');
  await vi.waitFor(() => expect(pass()).toMatchObject(points('1/3')));
});

test('when Google does not answer, staff notice nothing and it is tried again', async () => {
  const { till, cardId, add, pass } = await setUp();
  await add();
  state.failures = 2;
  await till.stamp(cardId);
  await vi.waitFor(() => expect(pass()).toMatchObject(points('1/3')));
  expect(problems).not.toHaveBeenCalled();
  // It gives up after the last try, and the next change brings everything.
  state.failures = 3;
  await till.stamp(cardId);
  await vi.waitFor(() => expect(problems).toHaveBeenCalledOnce());
  expect(pass()).toMatchObject(points('1/3'));
  state.failures = 1;
  expect(await add()).toEqual({ url: null });
  expect(await add()).toMatchObject({ url: expect.any(String) });
  expect(pass()).toMatchObject(points('2/3'));
});

test('a deleted customer’s card cannot be added', async () => {
  const { shop, cardId, get, link } = await setUp();
  await shop.deleteCustomer(cardId);
  expect((await get(`/cards/${link.card}/wallet`)).status).toBe(404);
});

test('another restaurant’s address does not open the card', async () => {
  const [one, two] = [await setUp(), await setUp()];
  expect((await one.get(`/cards/${two.link.card}/wallet`)).status).toBe(404);
});

test('a restaurant that may not use it has no button, pass or pictures', async () => {
  const { shop, get, link, till, cardId, pass } = await setUp();
  without.add(shop.tenantId);
  const shown = await get(`/cards/${link.card}`);
  expect(await shown.res.json()).toMatchObject({ wallet: false });
  expect((await get(`/cards/${link.card}/wallet`)).status).toBe(404);
  expect((await get('/wallet/logo-leaf.png')).status).toBe(404);
  await till.stamp(cardId, { reference: randomUUID().slice(0, 8) });
  expect(pass()).toBeUndefined();
});

test('only pictures that a card can have', async () => {
  const { shop, get } = await setUp({ rules: { stampsNeeded: 50, theme: 'night' } });
  // A pass may still show the card as it was before.
  await shop.setRules({ stampsNeeded: 8, theme: 'leaf' });
  for (const name of ['leaf-8-3', 'leaf-8-0', 'logo-night', 'night-50-50', 'leaf-8-3']) {
    expect(await get(`/wallet/${name}.png`), name).toMatchObject({
      status: 200,
      type: 'image/png',
    });
  }
  const wrong = [
    ...['leaf-7-0', 'leaf-8-9', 'night-8-3', 'logo-plain', 'leaf'],
    ...['logo-leaf-8-3', 'red-8-3', '..'],
  ];
  for (const name of wrong) expect((await get(`/wallet/${name}.png`)).status, name).toBe(404);
});
