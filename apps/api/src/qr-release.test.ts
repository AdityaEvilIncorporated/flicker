import { randomUUID } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { withClient } from '@flicker/db/testing';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import { startDockWorld, type DockWorld } from '../e2e/dock-world';
import {
  browser,
  DINER_ORIGIN,
  dish,
  openRestaurant,
  scan,
  type Browser,
  type Phone,
  type Restaurant,
} from '../e2e/qr-client';

/**
 * The release check of QR ordering (T-047): the real server with the real docks and its real limits,
 * over the network. First every mix of docks, then somebody who means harm.
 */
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

let world: DockWorld;
let base: string;
beforeAll(async () => {
  world = await startDockWorld(0);
  base = `http://127.0.0.1:${world.api.port}`;
});
afterAll(() => world.stop());

const data = <T extends object>(text: string, values: unknown[]) =>
  withClient(
    world.cluster.url('postgres', 'data'),
    async (c) => (await c.query<T & Record<string, unknown>>(text, values)).rows,
  );
const setDock = (shop: Restaurant, dock: string, on: boolean) =>
  withClient(world.cluster.url('postgres', 'control'), (c) =>
    c.query('UPDATE tenant_docks SET enabled = $3 WHERE tenant_id = $1 AND dock_id = $2', [
      shop.tenantId,
      dock,
      on,
    ]),
  );

const QR = '/api/docks/qr';
let addresses = 0;
const address = () => `203.0.${113 + Math.floor(++addresses / 250)}.${(addresses % 250) + 1}`;
const phoneAt = (code: string) => scan(base, code, address());

/** Puts dishes in the cart and sends it. */
async function order(phone: Phone, items: readonly string[]) {
  for (const id of items) await phone.post('/cart/items', { item: dish(id) });
  const orderId = randomUUID();
  const { order: sent } = await phone.post('/cart/send', { orderId });
  return sent as { orderId: string; totalPaise: number };
}
const first = <T>(list: readonly T[]): T => {
  const [one] = list;
  if (one === undefined) throw new Error('Nothing there');
  return one;
};
const statusOf = async (phone: Phone, orderId: string) =>
  ((await phone.get('/state')).orders as { orderId: string; status: string }[]).find(
    (o) => o.orderId === orderId,
  )?.status;

const others = ['orders', 'tables', 'kitchen'] as const;
const mixes = Array.from({ length: 2 ** others.length }, (_, n) =>
  others.filter((_dock, i) => (n & (1 << i)) !== 0),
);

describe('every mix of docks', () => {
  test.each(mixes.map((mix) => [['menu', ...mix].join(' + '), mix] as const))(
    'a meal with %s',
    async (_name, mix) => {
      const shop = await openRestaurant(world, base, mix);
      const waiter = await shop.waiter();
      const table = first(shop.tables);
      const [one, two] = [await phoneAt(table.code), await phoneAt(table.code)];
      const [dosa, coffee] = shop.items as [Restaurant['items'][0], Restaurant['items'][0]];

      // One cart, sent once.
      await one.post('/cart/items', { item: dish(dosa.id, 2) });
      const sent = await order(two, [coffee.id]);
      expect(sent.totalPaise).toBe(2 * dosa.paise + coffee.paise);
      expect(await statusOf(one, sent.orderId)).toBe('waiting');

      await waiter.ok('POST', `${QR}/orders/${sent.orderId}/accept`, {});
      expect(await statusOf(one, sent.orderId)).toBe('accepted');

      // It is in Orders if that is on, and otherwise kept here.
      const { order: held } = await waiter.ok('GET', `${QR}/orders/${sent.orderId}`);
      expect(held.storage).toBe(mix.includes('orders') ? 'orders_dock' : 'kept');
      if (mix.includes('orders')) {
        const { order: there } = await waiter.ok('GET', `/api/docks/orders/orders/${sent.orderId}`);
        expect(there.totalPaise).toBe(sent.totalPaise);
      }
      // The kitchen has it, once.
      if (mix.includes('kitchen')) {
        await expect
          .poll(async () => {
            const board = await waiter.ok('GET', '/api/docks/kitchen/board');
            return JSON.stringify(board).split('Dish 1').length - 1;
          })
          .toBe(1);
      }
      // The table is taken.
      if (mix.includes('tables')) {
        const floor = await waiter.ok('GET', '/api/docks/tables');
        expect(floor.sittings).toHaveLength(1);
      }

      // More, a call, and paying at the counter.
      const more = await order(one, [dosa.id]);
      await waiter.ok('POST', `${QR}/orders/${more.orderId}/accept`, {});
      const callId = randomUUID();
      await two.post('/calls', { id: callId, reason: 'bill' });
      await waiter.ok('POST', `${QR}/calls/${callId}/take`, {});
      expect((await one.get('/state')).calls).toMatchObject([{ reason: 'bill', taken: true }]);
      await waiter.ok('POST', `${QR}/calls/${callId}/done`, {});
      const orders = mix.includes('orders') ? '/api/docks/orders/orders' : `${QR}/orders`;
      for (const { orderId, totalPaise } of [sent, more]) {
        if (mix.includes('orders')) {
          await waiter.ok('POST', `${orders}/${orderId}/stage`, { stage: 'served' });
          await shop.owner.ok('POST', `${orders}/${orderId}/paid`, { totalPaise });
        } else {
          await waiter.ok('PATCH', `${orders}/${orderId}/stage`, { stage: 'served' });
          await shop.owner.ok('POST', `${orders}/${orderId}/mark-paid`, {});
        }
      }
      if (mix.includes('tables')) {
        const { sittings } = await waiter.ok('GET', '/api/docks/tables');
        await waiter.ok('POST', `/api/docks/tables/sittings/${sittings[0].sittingId}/free`, {});
      } else await waiter.ok('POST', `${QR}/places/${table.id}/free`, {});
      for (const phone of [one, two]) {
        await expect.poll(async () => (await phone.call('GET', '/state')).status).toBe(401);
      }
      // The next guests start with nothing.
      const next = await phoneAt(table.code);
      expect(await next.get('/state')).toMatchObject({
        orders: [],
        calls: [],
        cart: { items: [] },
      });
    },
  );

  test('Orders and Tables switched off in the middle of a meal', async () => {
    const shop = await openRestaurant(world, base, ['orders', 'tables']);
    const waiter = await shop.waiter();
    const phone = await phoneAt(first(shop.tables).code);
    const { id } = first(shop.items);
    const before = await order(phone, [id]);
    await waiter.ok('POST', `${QR}/orders/${before.orderId}/accept`, {});

    await setDock(shop, 'orders', false);
    const kept = await order(phone, [id]);
    const { order: held } = await waiter.ok('POST', `${QR}/orders/${kept.orderId}/accept`, {});
    expect(held.storage).toBe('kept');

    await setDock(shop, 'tables', false);
    const last = await order(phone, [id]);
    await waiter.ok('POST', `${QR}/orders/${last.orderId}/accept`, {});
    for (const { orderId } of [before, kept, last]) {
      expect(await statusOf(phone, orderId)).toBe('accepted');
    }

    await setDock(shop, 'orders', true);
    await setDock(shop, 'tables', true);
    const again = await order(phone, [id]);
    const { order: there } = await waiter.ok('POST', `${QR}/orders/${again.orderId}/accept`, {});
    expect(there.storage).toBe('orders_dock');
    expect((await phone.get('/state')).orders).toHaveLength(4);
  });
});

// T-086: what staff add in Orders to an order that came by QR waits for its guests.
describe('dishes that staff add in Orders', () => {
  const inOrders = (orderId: string) => `/api/docks/orders/orders/${orderId}`;
  /** An accepted order of one Dish 1, and a way to add dishes to it in Orders. */
  async function accepted(mix: readonly string[]) {
    const shop = await openRestaurant(world, base, mix);
    const waiter = await shop.waiter();
    const table = first(shop.tables);
    const phone = await phoneAt(table.code);
    const [dosa, coffee] = shop.items as [Restaurant['items'][0], Restaurant['items'][0]];
    const { orderId } = await order(phone, [dosa.id]);
    await waiter.ok('POST', `${QR}/orders/${orderId}/accept`, {});
    const add = async (count = 1, totalPaise = coffee.paise * count) => {
      const id = randomUUID();
      const res = await waiter.send(
        'POST',
        `${inOrders(orderId)}/lines`,
        { lines: [dish(coffee.id, count)], totalPaise },
        { 'x-record-id': id },
      );
      return { id, res };
    };
    const read = async () => (await waiter.ok('GET', inOrders(orderId))).order;
    const answer = (who: Phone, id: string, how: 'agree' | 'decline') =>
      who.call('POST', `/orders/${orderId}/changes/${id}/${how}`, {});
    const board = async () => JSON.stringify(await waiter.ok('GET', '/api/docks/kitchen/board'));
    return { shop, waiter, table, phone, dosa, coffee, orderId, add, read, answer, board };
  }

  test.each(mixes.filter((m) => m.includes('orders')).map((m) => [m.join(' + '), m] as const))(
    'wait for the guests, with %s',
    async (_name, mix) => {
      const { waiter, table, phone, dosa, coffee, orderId, add, read, answer, board } =
        await accepted(mix);
      const kitchen = mix.includes('kitchen');
      if (kitchen) await expect.poll(board).toContain('Dish 1');
      const friend = await phoneAt(table.code);

      const { id, res } = await add();
      expect(res.status).toBe(200);
      // Both phones are asked. The bill and the kitchen know nothing of it.
      for (const p of [phone, friend]) {
        const state = await p.get('/state');
        expect(state.orders[0].totalPaise).toBe(dosa.paise);
        expect(JSON.stringify(state)).toContain(id);
      }
      expect(await read()).toMatchObject({
        totalPaise: dosa.paise,
        guests: { waiting: [{ changeId: id }] },
      });

      // The other phone says yes, and only then is it on, once.
      expect((await answer(friend, id, 'agree')).status).toBe(200);
      expect(await read()).toMatchObject({
        totalPaise: dosa.paise + coffee.paise,
        guests: { waiting: [] },
      });
      if (kitchen) {
        // Had it been sent on early, it would be there twice.
        await expect.poll(async () => (await board()).split('Dish 2').length - 1).toBe(1);
      }

      // A no, and what staff take back, change nothing. "Confirmed at table" adds it.
      const [refused, back, confirmed] = [await add(), await add(), await add()];
      expect((await answer(phone, refused.id, 'decline')).status).toBe(200);
      const changes = `${QR}/orders/${orderId}/changes`;
      await waiter.ok('POST', `${changes}/${back.id}/withdraw`, {});
      expect((await read()).totalPaise).toBe(dosa.paise + coffee.paise);
      await waiter.ok('POST', `${changes}/${confirmed.id}/confirm`, {});
      const total = dosa.paise + 2 * coffee.paise;
      expect(await read()).toMatchObject({ totalPaise: total, guests: { waiting: [] } });
      expect((await phone.get('/state')).orders[0].totalPaise).toBe(total);
    },
  );

  test('a question that waits when the guests pay or leave is closed', async () => {
    for (const how of ['paid', 'free']) {
      const { shop, waiter, phone, dosa, orderId, add, answer } = await accepted([
        'orders',
        'tables',
      ]);
      const { id } = await add();
      if (how === 'paid') {
        await shop.owner.ok('POST', `${inOrders(orderId)}/paid`, { totalPaise: dosa.paise });
        const late = await add();
        expect(late.res.status).toBe(409);
        expect(late.res.body.refusal.reason).toBe('order_paid');
        // Closing it takes a moment. A yes is refused before and after.
        expect((await answer(phone, id, 'agree')).status).toBe(409);
      } else {
        await waiter.ok('POST', `${inOrders(orderId)}/stage`, { stage: 'served' });
        await shop.owner.ok('POST', `${inOrders(orderId)}/paid`, { totalPaise: dosa.paise });
        const { sittings } = await waiter.ok('GET', '/api/docks/tables');
        await waiter.ok('POST', `/api/docks/tables/sittings/${sittings[0].sittingId}/free`, {});
        await expect.poll(async () => (await answer(phone, id, 'agree')).status).toBe(401);
      }
      const { order: held } = await waiter.ok('GET', inOrders(orderId));
      expect(held.totalPaise).toBe(dosa.paise);
      await expect
        .poll(async () => {
          const { order: seen } = await waiter.ok('GET', `${QR}/orders/${orderId}`);
          return seen.changes.filter((c: { status: string }) => c.status === 'waiting');
        })
        .toEqual([]);
    }
  });

  test('docks switched off while a question waits lose nothing and add nothing', async () => {
    const { shop, waiter, phone, dosa, coffee, orderId, add, read, answer } = await accepted([
      'orders',
      'tables',
    ]);
    const { id } = await add();

    // Without Orders there is nowhere to put it: the guests may say yes again later.
    await setDock(shop, 'orders', false);
    const early = await answer(phone, id, 'agree');
    expect(early.status).toBe(409);
    expect(early.body.reason).toBe('orders_unavailable');
    await setDock(shop, 'orders', true);
    expect((await read()).totalPaise).toBe(dosa.paise);
    expect((await answer(phone, id, 'agree')).status).toBe(200);
    expect((await read()).totalPaise).toBe(dosa.paise + coffee.paise);

    // Without QR ordering no phone can answer, so what staff add goes on at once.
    const waits = await add();
    await setDock(shop, 'qr', false);
    const { res } = await add(2);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.order.totalPaise).toBe(dosa.paise + 3 * coffee.paise);
    await setDock(shop, 'qr', true);
    // What waited before still waits, and is not lost.
    expect((await read()).guests.waiting).toMatchObject([{ changeId: waits.id }]);
    await waiter.ok('POST', `${QR}/orders/${orderId}/changes/${waits.id}/confirm`, {});
    expect((await read()).totalPaise).toBe(dosa.paise + 4 * coffee.paise);
  });

  test('nobody else can answer, and twenty answers at once are one', async () => {
    const { shop, waiter, phone, dosa, coffee, orderId, add, read, answer } = await accepted([
      'orders',
    ]);
    const other = await openRestaurant(world, base, ['orders'], { tables: 2 });
    const { id } = await add();
    const outsider = await phoneAt(first(other.tables).code);
    for (const how of ['agree', 'decline'] as const) {
      expect((await answer(outsider, id, how)).status).toBe(404);
    }
    const theirs = await other.waiter();
    for (const how of ['confirm', 'withdraw']) {
      const path = `${QR}/orders/${orderId}/changes/${id}/${how}`;
      expect((await theirs.send('POST', path, {})).status).toBe(404);
      expect((await phone.send('POST', path, {})).status).toBe(401);
    }
    const lines = { lines: [dish(coffee.id)], totalPaise: coffee.paise };
    // As for an order that never was.
    for (const some of [orderId, randomUUID()]) {
      const res = await theirs.send('POST', `${inOrders(some)}/lines`, lines);
      expect(res).toMatchObject({ status: 409, body: { refusal: { reason: 'not_found' } } });
    }
    expect((await phone.send('POST', `${inOrders(orderId)}/lines`, lines)).status).toBe(401);
    // Another table of the same restaurant, once the guests there have a visit of their own.
    const placeId = randomUUID();
    const { code } = await shop.owner.ok('POST', `${QR}/places`, {
      id: placeId,
      name: 'T9',
      kind: 'table',
    });
    const neighbour = await phoneAt(code.code);
    expect((await answer(neighbour, id, 'agree')).status).toBe(404);
    expect((await read()).totalPaise).toBe(dosa.paise);

    const all = await Promise.all(Array.from({ length: 20 }, () => answer(phone, id, 'agree')));
    expect(new Set(all.map((a) => a.status))).toEqual(new Set([200]));
    const now = await read();
    expect(now.totalPaise).toBe(dosa.paise + coffee.paise);
    expect(now.lines).toHaveLength(2);
    expect((await waiter.ok('GET', `${QR}/orders/${orderId}`)).order.changes).toHaveLength(1);
  });
});

// From the old app's acceptance tests (D-018).
test('a menu of 200 items stays under 60 KB on the way to a phone', async () => {
  const shop = await openRestaurant(world, base, [], { dishes: 200 });
  const phone = await phoneAt(first(shop.tables).code);
  const menu = await phone.get('/menu');
  expect(menu.categories.flatMap((c: { items: unknown[] }) => c.items)).toHaveLength(200);
  expect(gzipSync(JSON.stringify(menu)).length).toBeLessThan(60 * 1024);
});

describe('somebody who means harm', () => {
  let shop: Restaurant;
  let other: Restaurant;
  let waiter: Browser;
  let [dosa, coffee] = ['', ''];
  beforeAll(async () => {
    shop = await openRestaurant(world, base, ['orders', 'tables'], { tables: 12 });
    other = await openRestaurant(world, base, []);
    waiter = await shop.waiter();
    [dosa, coffee] = shop.items.map((i) => i.id) as [string, string];
  });
  let tables = 0;
  const nextTable = () => {
    const table = shop.tables[tables++];
    if (table === undefined) throw new Error('No table left');
    return table;
  };

  test('guessed codes open nothing, all with the same answer, and do not shut others out', async () => {
    const table = nextTable();
    const guesser = browser(base, DINER_ORIGIN, address());
    const { code } = table;
    const swapped = (code.startsWith('2') ? '3' : '2') + code.slice(1);
    const wrong = [
      swapped,
      code.slice(0, -1),
      `${code}2`,
      '0',
      table.id,
      `${code}'--`,
      encodeURIComponent('../visits'),
      '%00',
      'a'.repeat(2000),
    ];
    const answers = new Set<string>();
    for (const guess of wrong) {
      for (const path of ['', '/docks/qr/place']) {
        const res = await guesser.send('GET', `/api/public/${guess}${path}`);
        expect(res.status, `${guess.slice(0, 40)}${path}`).toBe(404);
        answers.add(res.body.error.code);
      }
      const visit = await guesser.send('POST', '/api/visits', { code: guess });
      expect(visit.status, guess.slice(0, 40)).toBe(404);
      answers.add(visit.body.error.code);
    }
    expect([...answers]).toEqual(['NOT_FOUND']);
    expect(guesser.jar.size).toBe(0);

    // Fast guessing is stopped for that address alone.
    const statuses = await Promise.all(
      Array.from({ length: 330 }, async () => {
        const res = await guesser.send('POST', '/api/visits', { code: swapped });
        return res.status;
      }),
    );
    expect(new Set(statuses)).toEqual(new Set([404, 429]));
    expect((await guesser.send('POST', '/api/visits', { code })).status).toBe(429);
    await phoneAt(code);
  });

  test('a replaced code is as dead as a made-up one, also for phones that used it', async () => {
    const table = nextTable();
    const phone = await phoneAt(table.code);
    await order(phone, [dosa]);
    const [old] = await data<{ id: string }>(
      'SELECT id FROM public_codes WHERE tenant_id = $1 AND place_id = $2',
      [shop.tenantId, table.id],
    );
    const replaced = await shop.owner.ok('POST', `${QR}/places/${table.id}/code/replace`, {
      codeId: old?.id,
    });
    expect((await phone.call('GET', '/state')).status).toBe(401);
    expect((await phone.call('POST', '/cart/items', { item: dish(dosa) })).status).toBe(401);
    expect((await phone.send('POST', '/api/visits', { code: table.code })).status).toBe(404);
    // Whoever has the new one sees nothing of the old visit.
    const next = await phoneAt((replaced.code ?? replaced).code);
    expect((await next.get('/state')).orders).toEqual([]);
  });

  test('another table’s visit, cart, order and call cannot be read or touched', async () => {
    const [victim, thief] = [await phoneAt(nextTable().code), await phoneAt(nextTable().code)];
    const outsider = await phoneAt(first(other.tables).code);
    const sent = await order(victim, [dosa]);
    const lineId = (await victim.get('/state')).orders[0].lines[0].lineId as string;
    const callId = randomUUID();
    await victim.post('/calls', { id: callId, reason: 'water' });
    const inCart = dish(coffee);
    await victim.post('/cart/items', { item: inCart });
    const changeId = randomUUID();
    await waiter.ok('POST', `${QR}/orders/${sent.orderId}/changes`, {
      id: changeId,
      kind: 'edit',
      items: [{ ...dish(dosa, 3), lineId }],
    });
    const before = JSON.stringify(await victim.get('/state'));

    for (const bad of [thief, outsider]) {
      // With the victim's visit in the address, and only their own cookie.
      for (const [method, path] of [
        ['GET', '/state'],
        ['GET', '/menu'],
        ['POST', '/cart/send'],
      ] as const) {
        const res = await bad.send(
          method,
          victim.at + path,
          method === 'POST' ? { orderId: randomUUID() } : undefined,
        );
        expect(res.status).toBe(401);
      }
      expect((await bad.send('GET', `/api/visits/${victim.visitId}/live`)).status).toBe(401);
      // With their own cookie under the victim's name.
      const [name = '', value = ''] = first([...bad.jar]);
      const renamed = await bad.send('GET', `${victim.at}/state`, undefined, {
        cookie: `${name.replace(bad.visitId, victim.visitId)}=${value}`,
      });
      expect(renamed.status).toBe(401);
      const parts = value.replace(bad.visitId, victim.visitId);
      const forged = await bad.send('GET', `${victim.at}/state`, undefined, {
        cookie: `${name.replace(bad.visitId, victim.visitId)}=${parts}`,
      });
      expect(forged.status).toBe(401);

      // From their own visit, with ids they got hold of.
      const o = `/orders/${sent.orderId}`;
      for (const [method, path, body] of [
        ['POST', `${o}/withdraw`, { restoreToCart: true }],
        ['POST', `${o}/changes/${changeId}/agree`, {}],
        ['POST', `${o}/changes/${changeId}/decline`, {}],
        ['POST', `${o}/disputes`, { id: randomUUID(), lineId }],
        ['POST', `/calls/${callId}/cancel`, {}],
        ['PATCH', `/cart/items/${inCart.lineId}`, { amount: { unit: 'piece', count: 99 } }],
        ['DELETE', `/cart/items/${inCart.lineId}`, undefined],
      ] as const) {
        const res = await bad.call(method, path, body);
        expect(res.status, `${method} ${path}`).toBe(404);
      }
      // An id that is taken says so at most, and never whose it is or what it holds.
      const taken = await bad.call('POST', '/cart/items', { item: inCart });
      expect([201, 409]).toContain(taken.status);
      expect(JSON.stringify(taken.body)).not.toContain(victim.visitId);
      const theirs = await bad.get('/state');
      expect(JSON.stringify(theirs)).not.toContain(sent.orderId);
      expect(theirs.calls).toEqual([]);
    }
    expect(JSON.stringify(await victim.get('/state'))).toBe(before);
  });

  test('prices come from the menu, whatever a phone sends', async () => {
    const phone = await phoneAt(nextTable().code);
    const foreign = first(other.items).id;
    const good = dish(dosa);
    for (const item of [
      { ...good, unitPaise: 1 },
      { ...good, linePaise: 1 },
      { ...good, name: 'Free dosa' },
      { ...good, taxClass: 'none' },
      { ...good, amount: { unit: 'piece', count: 0 } },
      { ...good, amount: { unit: 'piece', count: -3 } },
      { ...good, amount: { unit: 'piece', count: 1.5 } },
      { ...good, amount: { unit: 'piece', count: 1e9 } },
      { ...good, amount: { unit: 'piece', count: '2' } },
      { ...good, amount: { unit: 'piece', count: 1, pricePaise: 1 } },
      { ...good, itemId: 'dosa' },
      { ...good, note: 'x'.repeat(301) },
    ]) {
      const res = await phone.call('POST', '/cart/items', { item });
      expect(res.status, JSON.stringify(item).slice(0, 200)).toBe(400);
    }
    for (const item of [
      { ...good, itemId: foreign },
      { ...good, itemId: randomUUID() },
      { ...good, variantId: randomUUID() },
      { ...good, choices: [{ choiceId: randomUUID(), count: 1 }] },
      { ...good, amount: { unit: 'gram', grams: 1 } },
    ]) {
      const res = await phone.call('POST', '/cart/items', { item });
      expect(res.status, JSON.stringify(item)).toBe(409);
      expect(res.body.error.code).toBe('ITEMS_REFUSED');
    }
    expect((await phone.get('/cart')).cart.items).toEqual([]);

    await phone.post('/cart/items', { item: good });
    for (const more of [{ totalPaise: 1 }, { agreed: [] }, { status: 'accepted' }]) {
      const res = await phone.call('POST', '/cart/send', { orderId: randomUUID(), ...more });
      expect(res.status).toBe(400);
    }
    // The price goes up between the cart and sending, and once more before staff accept.
    const newPrice = async (paise: number) => {
      await data(`UPDATE dk_menu_items SET price_paise = $3 WHERE tenant_id = $1 AND id = $2`, [
        shop.tenantId,
        dosa,
        paise,
      ]);
    };
    const old = first(shop.items).paise;
    await newPrice(old + 500);
    const { order: sent } = await phone.post('/cart/send', { orderId: randomUUID() });
    expect(sent.totalPaise).toBe(old + 500);
    await newPrice(old + 900);
    const accept = await waiter.send('POST', `${QR}/orders/${sent.orderId}/accept`, {});
    expect(accept.status).toBe(409);
    expect(accept.body.problems).toMatchObject([
      { problem: 'price_changed', wasPaise: old + 500, nowPaise: old + 900 },
    ]);
    expect(await statusOf(phone, sent.orderId)).toBe('waiting');
    await newPrice(old);
  });

  test('a phone is nobody to the staff’s side, and another website cannot use it', async () => {
    const phone = await phoneAt(nextTable().code);
    const sent = await order(phone, [dosa]);
    for (const [method, path, body] of [
      ['GET', `${QR}/orders`, undefined],
      ['GET', `${QR}/scan`, undefined],
      ['POST', `${QR}/orders/${sent.orderId}/accept`, {}],
      ['PATCH', `${QR}/orders/${sent.orderId}/stage`, { stage: 'served' }],
      ['POST', `${QR}/orders/${sent.orderId}/mark-paid`, {}],
      ['PUT', `${QR}/service`, { paused: true }],
      ['GET', '/api/docks/orders/orders', undefined],
    ] as const) {
      expect((await phone.send(method, path, body)).status, path).toBe(401);
    }
    for (const origin of ['https://evil.example.com', 'null', '']) {
      const res = await phone.send(
        'POST',
        `${phone.at}/cart/send`,
        { orderId: randomUUID() },
        { origin },
      );
      expect(res.status, origin).toBe(403);
    }
    // Nor do the staff of another restaurant get at it.
    const theirs = await other.waiter();
    for (const path of ['/accept', '/reject']) {
      const res = await theirs.send('POST', `${QR}/orders/${sent.orderId}${path}`, {
        ...(path === '/reject' ? { reason: 'No' } : {}),
      });
      expect(res.status).toBe(404);
    }
    expect((await theirs.send('GET', `${QR}/orders/${sent.orderId}`)).status).toBe(404);
    expect(await statusOf(phone, sent.orderId)).toBe('waiting');
  });

  test('one phone in a flood stops itself, and its table and the staff go on', async () => {
    const table = nextTable();
    const [flooder, neighbour] = [await phoneAt(table.code), await phoneAt(table.code)];
    const answers = await Promise.all(
      Array.from({ length: 200 }, () => flooder.call('POST', '/cart/items', { item: dish(dosa) })),
    );
    const count = (status: number) => answers.filter((a) => a.status === status).length;
    expect(count(201)).toBe(120);
    expect(count(429)).toBe(80);
    const refused = answers.find((a) => a.status === 429);
    expect(Number(refused?.headers.get('retry-after'))).toBeGreaterThan(0);

    expect((await neighbour.get('/cart')).cart.items).toHaveLength(120);
    expect((await waiter.send('GET', `${QR}/orders?status=waiting`)).status).toBe(200);
  });

  test('a phone that drops its cookies gets no more waiting orders or calls out of a table', async () => {
    const table = nextTable();
    const same = address();
    const results: Awaited<ReturnType<Phone['call']>>[] = [];
    // Ten tries, each as a new phone from one address.
    for (let i = 0; i < 10; i++) {
      const phone = await scan(base, table.code, same);
      await phone.post('/cart/items', { item: dish(coffee) });
      results.push(await phone.call('POST', '/cart/send', { orderId: randomUUID() }));
      await phone.call('POST', '/calls', { id: randomUUID(), reason: 'water' });
    }
    expect(results.filter((r) => r.status === 201)).toHaveLength(5);
    expect(results.at(-1)?.body.reason).toBe('waiting_limit_reached');
    const { calls } = await waiter.ok('GET', `${QR}/calls`);
    expect(calls.filter((c: { placeId: string }) => c.placeId === table.id)).toHaveLength(1);
    // The next table is not held up.
    await order(await phoneAt(nextTable().code), [dosa]);
  });

  test('the same order sent twenty times at once is one order', async () => {
    const phone = await phoneAt(nextTable().code);
    await phone.post('/cart/items', { item: dish(dosa) });
    const id = randomUUID();
    const answers = await Promise.all(
      Array.from({ length: 20 }, () =>
        phone.send('POST', `${phone.at}/cart/send`, { orderId: id }, { 'x-record-id': id }),
      ),
    );
    expect(new Set(answers.map((a) => a.body.order?.orderId))).toEqual(new Set([id]));
    expect((await phone.get('/state')).orders).toHaveLength(1);
  });

  test('a body that is too large or broken is refused', async () => {
    const phone = await phoneAt(first(other.tables).code);
    const big = await phone.call('POST', '/cart/items', { item: 'x'.repeat(70_000) });
    expect(big.status).toBe(413);
    for (const body of [[], 'text', { item: null }, { item: dish(dosa), __proto__x: 1 }]) {
      expect((await phone.call('POST', '/cart/items', body)).status).toBe(400);
    }
  });
});
