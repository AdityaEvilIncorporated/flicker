import { randomUUID } from 'node:crypto';
import { inflateRawSync } from 'node:zlib';
import { withClient } from '@flicker/db/testing';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
import { startDockWorld, type DockWorld } from '../e2e/dock-world';
import {
  browser,
  dish,
  openRestaurant,
  scan,
  type Browser,
  type Phone,
  type Restaurant,
} from '../e2e/qr-client';

/**
 * The first five docks together (T-059): Menu, QR ordering, Orders, Tables and Kitchen on the real
 * server, over the network. One evening of made-up trade, each dock switched off in the middle of
 * service, and another restaurant that means harm. The screens of it are in
 * `apps/web/e2e/docks/first-docks.spec.ts`.
 */
vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

let world: DockWorld;
let base: string;
beforeAll(async () => {
  world = await startDockWorld(0);
  base = `http://127.0.0.1:${world.api.port}`;
});
afterAll(() => world.stop());

const [MENU, QR, ORDERS, TABLES, KITCHEN] = ['menu', 'qr', 'orders', 'tables', 'kitchen'].map(
  (d) => `/api/docks/${d}`,
) as [string, string, string, string, string];
const FIVE = ['orders', 'tables', 'kitchen'];
// Not too often: a person may ask the server only so many times a minute.
const SOON = { timeout: 15_000, interval: 250 };

const at = <T>(list: readonly T[], index = 0): T => {
  const one = list[index];
  if (one === undefined) throw new Error(`Nothing at ${index}`);
  return one;
};
const sum = (values: readonly number[]) => values.reduce((a, b) => a + b, 0);

let phones = 0;
const phoneAt = (code: string) => {
  phones += 1;
  return scan(base, code, `203.0.113.${(phones % 250) + 1}`);
};

/** All five docks, and each role at work. */
async function fullHouse(size: { tables: number; dishes: number }) {
  const shop = await openRestaurant(world, base, FIVE, size);
  const [cookId, cashierId] = [randomUUID(), randomUUID()];
  await shop.owner.ok('POST', '/api/staff', {
    ...{ id: cookId, name: 'Asha', role: 'kitchen', pin: '7391' },
  });
  await shop.owner.ok('POST', '/api/staff', {
    ...{ id: cashierId, name: 'Kiran', role: 'cashier', pin: '1593' },
  });
  const waiter = await shop.waiter();
  // One person at a time on a device, so the cook and then the cashier share the second one.
  const second = await shop.waiter();
  await second.ok('POST', '/api/staff-session', { staffId: cookId, pin: '7391' });
  return {
    ...shop,
    waiter,
    cook: second,
    async toCashier() {
      await second.ok('POST', '/api/staff-session', { staffId: cashierId, pin: '1593' });
      return second;
    },
  };
}
type House = Awaited<ReturnType<typeof fullHouse>>;

interface OrderView {
  orderId: string;
  stage: string;
  markedPaid: boolean;
  totalPaise: number;
  place: { name: string; sittingId: string } | null;
  lines: { lineId: string; name: string; linePaise: number; cancelled: unknown }[];
}
const orderOf = async (who: Browser, orderId: string): Promise<OrderView> =>
  (await who.ok('GET', `${ORDERS}/orders/${orderId}`)).order;

async function allOrders(who: Browser, open: boolean): Promise<OrderView[]> {
  const found: OrderView[] = [];
  let after = '';
  for (;;) {
    const page = await who.ok('GET', `${ORDERS}/orders?open=${open}&limit=50${after}`);
    found.push(...page.orders);
    if (page.next === null) return found;
    after = `&after=${page.next}`;
  }
}

interface KitchenItem {
  itemId: string;
  state: 'new' | 'preparing' | 'ready' | 'served' | 'cancelled';
}
const itemsOf = async (who: Browser, orderId: string): Promise<KitchenItem[]> => {
  const { tickets } = await who.ok('GET', `${KITCHEN}/orders/${orderId}`);
  const all = (tickets as { items: KitchenItem[] }[]).flatMap((t) => t.items);
  return [...new Map(all.map((i) => [i.itemId, i])).values()];
};

/** The cook takes everything of an order that is not cancelled to this step. */
async function cook(who: Browser, orderId: string, to: 'preparing' | 'ready') {
  const items = (await itemsOf(who, orderId)).filter((i) => i.state !== 'cancelled');
  await who.ok('POST', `${KITCHEN}/items/move`, {
    to,
    items: items.map(({ itemId, state }) => ({ itemId, from: state })),
  });
}

/** The guests put dishes in the cart and send it, and the waiter accepts. */
async function sendByPhone(phone: Phone, itemIds: readonly string[]) {
  for (const id of itemIds) await phone.post('/cart/items', { item: dish(id) });
  const orderId = randomUUID();
  await phone.post('/cart/send', { orderId });
  return orderId;
}
const accept = (who: Browser, orderId: string) =>
  who.ok('POST', `${QR}/orders/${orderId}/accept`, {});

/** What a till sends when somebody takes an order there. */
const typedIn = (items: Restaurant['items'], place: object) => ({
  id: randomUUID(),
  channel: 'dine_in',
  note: null,
  lines: items.map((i) => dish(i.id)),
  totalPaise: sum(items.map((i) => i.paise)),
  ...place,
});

const floorOf = (who: Browser) => who.ok('GET', TABLES);
const sittingAt = async (who: Browser, tableId: string): Promise<string | null> => {
  const { tables } = await floorOf(who);
  return tables.find((t: { id: string }) => t.id === tableId).sittingId;
};

describe('one evening of made-up trade', () => {
  test('every order is in the right stage, and each table’s total is the sum of its lines', async () => {
    const house = await fullHouse({ tables: 8, dishes: 6 });
    const { waiter, owner, tables, items } = house;
    /** What each order should come to, worked out here and not asked for. */
    const expected = new Map<string, { table: number; paise: number; stage: string }>();
    const note = (orderId: string, table: number, dishes: Restaurant['items'], stage: string) =>
      expected.set(orderId, { table, paise: sum(dishes.map((d) => d.paise)), stage });
    const checkOrders = async () => {
      for (const [orderId, { paise, stage }] of expected) {
        await expect.poll(async () => (await orderOf(waiter, orderId)).stage, SOON).toBe(stage);
        const order = await orderOf(waiter, orderId);
        const wanted = order.lines.filter((l) => l.cancelled === null);
        expect(order.totalPaise).toBe(paise);
        expect(sum(wanted.map((l) => l.linePaise))).toBe(paise);
      }
    };
    /** What the open orders of each party come to, by Orders, against what was sent from there. */
    const checkTables = async () => {
      const open = await allOrders(waiter, true);
      for (const [n, table] of tables.entries()) {
        const mine = [...expected].filter(([, e]) => e.table === n);
        if (mine.length === 0) continue;
        const sittingId = await sittingAt(waiter, table.id);
        const there = open.filter((o) => o.place?.sittingId === sittingId);
        expect(there.map((o) => o.orderId).sort()).toEqual(mine.map(([id]) => id).sort());
        expect(sum(there.map((o) => o.totalPaise))).toBe(sum(mine.map(([, e]) => e.paise)));
        expect(new Set(there.map((o) => o.place?.name))).toEqual(new Set([table.name]));
      }
    };

    // Eight tables order: half from their phones, half with the waiter.
    const guests: Phone[] = [];
    for (const [n, table] of tables.entries()) {
      const dishes = [at(items, n % 6), at(items, (n + 1) % 6)];
      if (n % 2 === 0) {
        const phone = await phoneAt(table.code);
        guests.push(phone);
        const orderId = await sendByPhone(
          phone,
          dishes.map((d) => d.id),
        );
        await accept(waiter, orderId);
        note(orderId, n, dishes, 'accepted');
      } else {
        const order = typedIn(dishes, { table: { tableId: table.id, sittingId: randomUUID() } });
        await waiter.ok('POST', `${ORDERS}/orders`, order);
        note(order.id, n, dishes, 'accepted');
      }
    }
    const firstRound = [...expected.keys()];
    await checkOrders();
    await checkTables();
    for (const orderId of firstRound) {
      await expect.poll(async () => (await itemsOf(waiter, orderId)).length, SOON).toBe(2);
    }

    // One still waits for the waiter. Orders knows nothing of it.
    const waiting = await sendByPhone(at(guests), [at(items).id]);
    expect((await allOrders(waiter, true)).map((o) => o.orderId)).not.toContain(waiting);
    await waiter.ok('POST', `${QR}/orders/${waiting}/reject`, { reason: 'Sold out' });

    // The kitchen is at a different step at each table.
    const step = async (n: number, to: 'preparing' | 'ready' | 'served') => {
      const orderId = at(firstRound, n);
      if (to === 'served') {
        await waiter.ok('POST', `${ORDERS}/orders/${orderId}/stage`, { stage: 'served' });
      } else await cook(house.cook, orderId, to);
      const known = expected.get(orderId);
      if (known === undefined) throw new Error('Not an order of this evening');
      expected.set(orderId, { ...known, stage: to });
    };
    for (const n of [1, 2, 3, 4, 5]) await step(n, 'preparing');
    for (const n of [3, 4, 5]) await step(n, 'ready');
    for (const n of [4, 5]) await step(n, 'served');
    // A dish that is no longer wanted goes off the bill and off the board.
    const changed = await orderOf(waiter, at(firstRound, 1));
    const gone = at(changed.lines);
    await owner.ok('POST', `${ORDERS}/orders/${changed.orderId}/lines/${gone.lineId}/cancel`, {
      reason: 'Guest changed their mind',
    });
    expected.set(changed.orderId, {
      ...{ table: 1, stage: 'preparing', paise: changed.totalPaise - gone.linePaise },
    });
    await expect
      .poll(async () => (await itemsOf(waiter, changed.orderId)).map((i) => i.state).sort(), SOON)
      .toEqual(['cancelled', 'preparing']);
    await checkOrders();
    await checkTables();
    expect(new Set([...expected.values()].map((e) => e.stage))).toEqual(
      new Set(['accepted', 'preparing', 'ready', 'served']),
    );

    // A second round at two tables, once from a phone and once with the waiter.
    const again = await sendByPhone(at(guests, 1), [at(items, 5).id]);
    await accept(waiter, again);
    note(again, 2, [at(items, 5)], 'accepted');
    const sittingId = await sittingAt(waiter, at(tables, 5).id);
    const more = typedIn([at(items, 0)], { table: { tableId: at(tables, 5).id, sittingId } });
    await waiter.ok('POST', `${ORDERS}/orders`, more);
    note(more.id, 5, [at(items, 0)], 'accepted');
    await checkOrders();
    await checkTables();

    // Table 7 joins table 6: one party, one sum.
    const [joining, into] = [
      await sittingAt(waiter, at(tables, 7).id),
      await sittingAt(waiter, at(tables, 6).id),
    ];
    await waiter.ok('POST', `${TABLES}/sittings/${joining}/merge`, { into });
    const seventh = expected.get(at(firstRound, 7));
    if (seventh === undefined) throw new Error('No order at the last table');
    expected.set(at(firstRound, 7), { ...seventh, table: 6 });
    await expect
      .poll(async () => (await orderOf(waiter, at(firstRound, 7))).place?.name, SOON)
      .toBe(at(tables, 6).name);
    await checkTables();
    // An order at the counter in between belongs to no table, and is paid first.
    const token = await waiter.ok('POST', `${ORDERS}/tokens/mine`, {});
    const counter = typedIn([at(items, 2)], {
      token: { day: token.day, letter: token.letter, number: token.next },
    });
    await waiter.ok('POST', `${ORDERS}/orders`, counter);
    expect((await orderOf(waiter, counter.id)).stage).toBe('waiting');
    await owner.ok('POST', `${ORDERS}/orders/${counter.id}/paid`, {
      totalPaise: counter.totalPaise,
    });
    expect((await orderOf(waiter, counter.id)).stage).toBe('accepted');

    // Nobody leaves before it is paid.
    const last = await sittingAt(waiter, at(tables, 4).id);
    const early = await waiter.send('POST', `${TABLES}/sittings/${last}/free`, {});
    expect(early).toMatchObject({ status: 409, body: { refusal: { reason: 'unpaid' } } });

    // Everything is served, each party pays its whole sum in one step, and the tables are freed.
    for (const orderId of expected.keys()) {
      const { stage } = await orderOf(waiter, orderId);
      if (stage !== 'served') {
        await waiter.ok('POST', `${ORDERS}/orders/${orderId}/stage`, { stage: 'served' });
      }
    }
    const cashier = await house.toCashier();
    for (const [n, table] of tables.entries()) {
      const mine = [...expected].filter(([, e]) => e.table === n);
      if (mine.length === 0) continue;
      const party = await sittingAt(waiter, table.id);
      await cashier.ok('POST', `${ORDERS}/orders/paid`, {
        method: 'cash',
        orders: mine.map(([orderId, { paise }]) => ({
          ...{ orderId, markId: randomUUID(), totalPaise: paise },
        })),
      });
      await waiter.ok('POST', `${TABLES}/sittings/${party}/free`, {});
    }

    // Nothing is left over anywhere, and the evening adds up.
    const floor = await floorOf(waiter);
    expect(floor.sittings).toEqual([]);
    expect(floor.tables.map((t: { sittingId: string | null }) => t.sittingId)).toEqual(
      tables.map(() => null),
    );
    await expect
      .poll(async () => (await allOrders(waiter, true)).map((o) => o.orderId), SOON)
      .toEqual([counter.id]);
    const closed = await allOrders(owner, false);
    expect(closed.map((o) => o.orderId).sort()).toEqual([...expected.keys()].sort());
    expect(closed.every((o) => o.stage === 'served' && o.markedPaid)).toBe(true);
    expect(sum(closed.map((o) => o.totalPaise))).toBe(
      sum([...expected.values()].map((e) => e.paise)),
    );
    // Only the one from the counter is still on the board.
    await expect
      .poll(async () => {
        const { tickets } = await waiter.ok('GET', `${KITCHEN}/board`);
        const open = (tickets as { orderId: string; mark: string }[]).filter(
          (t) => t.mark !== 'cancelled',
        );
        return [...new Set(open.map((t) => t.orderId))];
      }, SOON)
      .toEqual([counter.id]);
    for (const phone of guests) {
      await expect.poll(async () => (await phone.call('GET', '/state')).status, SOON).toBe(401);
    }
  });
});

describe('a dock switched off in the middle of service', () => {
  /** One table with an accepted order in the kitchen, and one more that waits for the waiter. */
  async function service() {
    const house = await fullHouse({ tables: 2, dishes: 2 });
    const phone = await phoneAt(at(house.tables).code);
    const accepted = await sendByPhone(phone, [at(house.items).id]);
    await accept(house.waiter, accepted);
    await expect
      .poll(async () => (await itemsOf(house.waiter, accepted)).length, SOON)
      .toBeGreaterThan(0);
    await cook(house.cook, accepted, 'preparing');
    await expect
      .poll(async () => (await orderOf(house.waiter, accepted)).stage, SOON)
      .toBe('preparing');
    const waiting = await sendByPhone(phone, [at(house.items, 1).id]);
    return { ...house, phone, accepted, waiting };
  }
  const table = (h: House) => at(h.tables);
  const turn = (h: House, dock: string, how: 'enable' | 'disable', body: object = {}) =>
    h.owner.send('POST', `/api/docks/${dock}/${how}`, body);

  /** Everything the docks hold for this restaurant, to see that nothing goes. */
  const held = async (tenantId: string) => {
    const rows = await everyRow(tenantId);
    return new Map([...rows].map(([name, list]) => [name, list.length]));
  };

  const cases = [
    {
      dock: 'qr',
      open: ['T1'],
      read: () => `${QR}/orders`,
      write: (h: Awaited<ReturnType<typeof service>>) => [`${QR}/orders/${h.waiting}/accept`, {}],
    },
    {
      dock: 'orders',
      open: ['T1'],
      read: () => `${ORDERS}/orders`,
      write: (h: House) => [
        `${ORDERS}/orders`,
        typedIn([at(h.items)], { table: { tableId: table(h).id, sittingId: randomUUID() } }),
      ],
    },
    {
      dock: 'tables',
      open: ['T1'],
      read: () => TABLES,
      write: (h: House) => [
        `${TABLES}/sittings`,
        { id: randomUUID(), tableIds: [at(h.tables, 1).id], guests: 2 },
      ],
    },
    {
      dock: 'kitchen',
      open: undefined,
      read: () => `${KITCHEN}/board`,
      write: () => [
        `${KITCHEN}/tickets`,
        {
          id: randomUUID(),
          to: { label: 'T9' },
          note: null,
          lines: [
            {
              ...{ lineId: randomUUID(), name: 'Idli', amount: { unit: 'piece', count: 1 } },
              ...{ note: null, stationId: null, course: null, hold: false },
            },
          ],
        },
      ],
    },
  ] as const;

  test.each(cases.map((c) => [c.dock, c] as const))(
    '%s: open items first, then nothing is lost and it goes on afterwards',
    async (dock, { open, read, write }) => {
      const h = await service();
      const before = await held(h.tenantId);

      // Asked once, it says what is open and stays on.
      const asked = await turn(h, dock, 'disable');
      expect(asked.status).toBe(409);
      expect(asked.body.disabled).toBe(false);
      expect(asked.body.openItemsTotal).toBeGreaterThan(0);
      const labels = asked.body.openItems.map((i: { label: string }) => i.label);
      expect(labels.length).toBeGreaterThan(0);
      for (const label of open ?? []) expect(labels.join()).toContain(label);
      const states = async () => {
        const { docks } = await h.waiter.ok('GET', '/api/docks/switches');
        return docks.find((d: { dockId: string }) => d.dockId === dock).state as string;
      };
      expect(await states()).toBe('on');

      const off = await turn(h, dock, 'disable', { confirm: true });
      expect(off).toMatchObject({ status: 200, body: { disabled: true } });
      expect(await states()).toBe('off');
      // Past records can be read. New ones are refused.
      expect((await h.waiter.send('GET', read())).status).toBe(200);
      const [path, body] = write(h as never) as [string, object];
      const refused = await h.waiter.send('POST', path, body);
      expect(refused.status, JSON.stringify(refused.body)).toBe(403);

      // The others go on: an order still gets taken, by phone if there is one, otherwise by hand.
      let taken: string | undefined;
      if (dock === 'qr') {
        const order = typedIn([at(h.items)], {
          table: { tableId: table(h).id, sittingId: await sittingAt(h.waiter, table(h).id) },
        });
        await h.waiter.ok('POST', `${ORDERS}/orders`, order);
        taken = order.id;
      } else {
        await accept(h.waiter, h.waiting);
        taken = await sendByPhone(h.phone, [at(h.items).id]);
        await accept(h.waiter, taken);
      }

      const now = await held(h.tenantId);
      for (const [name, count] of before) {
        // Carts are emptied when they are sent.
        if (name.includes('cart')) continue;
        expect(now.get(name) ?? 0, name).toBeGreaterThanOrEqual(count);
      }

      // Back on, everything of before is there, and what was taken meanwhile is where it was kept.
      expect((await turn(h, dock, 'enable')).status).toBe(200);
      expect(await states()).toBe('on');
      expect((await orderOf(h.waiter, h.accepted)).totalPaise).toBe(at(h.items).paise);
      expect(await itemsOf(h.waiter, h.accepted)).toHaveLength(1);
      expect(await sittingAt(h.waiter, table(h).id)).not.toBeNull();
      if (dock === 'orders') {
        const { order } = await h.waiter.ok('GET', `${QR}/orders/${taken}`);
        expect(order).toMatchObject({ status: 'accepted', storage: 'kept' });
      } else expect((await orderOf(h.waiter, taken)).totalPaise).toBe(at(h.items).paise);
      if (dock === 'qr') {
        await accept(h.waiter, h.waiting);
        expect((await orderOf(h.waiter, h.waiting)).totalPaise).toBe(at(h.items, 1).paise);
      }
    },
  );

  test('menu: QR ordering stops with it and says so, and the rest goes on', async () => {
    const h = await service();
    const before = await held(h.tenantId);
    const asked = await turn(h, 'menu', 'disable');
    expect(asked).toMatchObject({ status: 409, body: { disabled: false } });
    expect(JSON.stringify(asked.body.affectedDocks)).toContain('qr');

    expect((await turn(h, 'menu', 'disable', { confirm: true })).status).toBe(200);
    // Items are typed instead.
    const order = {
      ...{ id: randomUUID(), channel: 'dine_in', note: null, totalPaise: 4_000 },
      table: { tableId: table(h).id, sittingId: await sittingAt(h.waiter, table(h).id) },
      lines: [
        {
          lineId: randomUUID(),
          typed: { name: 'Tea', unitPaise: 4_000, taxClass: 'gst_5' },
          ...{ amount: { unit: 'piece', count: 1 }, note: null },
        },
      ],
    };
    await h.waiter.ok('POST', `${ORDERS}/orders`, order);
    await expect.poll(async () => (await itemsOf(h.waiter, order.id)).length, SOON).toBe(1);
    const now = await held(h.tenantId);
    for (const [name, count] of before) {
      expect(now.get(name) ?? 0, name).toBeGreaterThanOrEqual(count);
    }

    expect((await turn(h, 'menu', 'enable')).status).toBe(200);
    const { status } = (await h.waiter.ok('GET', `${QR}/orders/${h.waiting}`)).order;
    expect(status).toBe('waiting');
    await accept(h.waiter, h.waiting);
    expect((await orderOf(h.waiter, h.waiting)).totalPaise).toBe(at(h.items, 1).paise);
  });
});

/** Every row of one restaurant in the tables of the docks, read past all protection. */
async function everyRow(tenantId: string): Promise<Map<string, string[]>> {
  return withClient(world.cluster.url('postgres', 'data'), async (c) => {
    const { rows: names } = await c.query<{ name: string }>(
      `SELECT table_name AS name FROM information_schema.columns
        WHERE table_schema = 'public' AND column_name = 'tenant_id'
          AND table_name ~ '^dk_(menu|qr|orders|tables|kitchen)_' ORDER BY 1`,
    );
    const found = new Map<string, string[]>();
    for (const { name } of names) {
      const { rows } = await c.query<{ row: string }>(
        `SELECT to_jsonb(x)::text AS row FROM "${name}" x WHERE tenant_id = $1 ORDER BY 1`,
        [tenantId],
      );
      found.set(
        name,
        rows.map((r) => r.row),
      );
    }
    return found;
  });
}
const UUID = /[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/g;

describe('another restaurant that means harm', () => {
  const SECRET = 'Hidden kheer';
  let victim: House;
  let thief: House;
  let phone: Phone;
  let thiefPhone: Phone;
  let [orderId, waitingId, lineId, sittingId, itemId, ticketId, stationId] = Array(7).fill('');
  let callId = '';
  let secretDish = '';
  let theirs: Set<string>;

  beforeAll(async () => {
    victim = await fullHouse({ tables: 2, dishes: 1 });
    thief = await fullHouse({ tables: 2, dishes: 1 });
    secretDish = await victim.addDish(SECRET, 12_300);
    phone = await phoneAt(at(victim.tables).code);
    thiefPhone = await phoneAt(at(thief.tables).code);
    orderId = await sendByPhone(phone, [secretDish]);
    await accept(victim.waiter, orderId);
    await vi.waitFor(async () => {
      expect((await itemsOf(victim.waiter, orderId)).length).toBeGreaterThan(0);
    }, SOON);
    waitingId = await sendByPhone(phone, [secretDish]);
    callId = randomUUID();
    await phone.post('/calls', { id: callId, reason: 'water' });
    lineId = at((await orderOf(victim.waiter, orderId)).lines).lineId;
    sittingId = (await sittingAt(victim.waiter, at(victim.tables).id)) ?? '';
    const { tickets } = await victim.waiter.ok('GET', `${KITCHEN}/board`);
    ticketId = tickets[0].ticketId;
    stationId = tickets[0].stationId;
    itemId = tickets[0].items[0].itemId;

    // Every id in every row of theirs, except those that both have, such as a zero.
    const idsIn = (rows: Map<string, string[]>) =>
      new Set([...rows.values()].flat().flatMap((row) => row.match(UUID) ?? []));
    const own = idsIn(await everyRow(thief.tenantId));
    theirs = new Set([...idsIn(await everyRow(victim.tenantId))].filter((id) => !own.has(id)));
    expect(theirs.size).toBeGreaterThan(20);
  });

  /** Nothing of theirs is in it, apart from what the thief said himself. */
  function saysNothing(text: string, sent = '') {
    expect(text).not.toContain(SECRET);
    const leaked = (text.match(UUID) ?? []).filter((id) => theirs.has(id) && !sent.includes(id));
    expect(leaked, text.slice(0, 500)).toEqual([]);
  }

  test('ids of theirs open and change nothing, in any dock', async () => {
    const before = await everyRow(victim.tenantId);
    const [mine] = thief.items;
    const myTable = at(thief.tables).id;
    const mySitting = randomUUID();
    await thief.waiter.ok('POST', `${TABLES}/sittings`, {
      ...{ id: mySitting, tableIds: [myTable], guests: 2 },
    });
    const tableId = at(victim.tables).id;
    const freeTable = at(victim.tables, 1).id;
    const item = [{ itemId, from: 'new' }];
    const line = dish(secretDish);
    const asked: [string, string, object?][] = [
      // Menu
      ['POST', `${MENU}/items/${secretDish}/archive`, { version: 1 }],
      [
        'POST',
        `${MENU}/sold-out`,
        {
          ...{ targetId: secretDish, soldOut: true, markedAt: new Date().toISOString() },
        },
      ],
      // Orders
      ['GET', `${ORDERS}/orders/${orderId}`],
      ['GET', `${ORDERS}/orders?after=${orderId}`],
      [
        'POST',
        `${ORDERS}/orders/${orderId}/lines`,
        { lines: [dish(mine?.id ?? '')], totalPaise: mine?.paise },
      ],
      ['POST', `${ORDERS}/orders/${orderId}/lines/${lineId}/cancel`, { reason: 'No' }],
      ['POST', `${ORDERS}/orders/${orderId}/cancel`, { reason: 'No' }],
      ['POST', `${ORDERS}/orders/${orderId}/stage`, { stage: 'served' }],
      ['POST', `${ORDERS}/orders/${orderId}/paid`, { totalPaise: 12_300 }],
      [
        'POST',
        `${ORDERS}/orders/paid`,
        {
          method: 'cash',
          orders: [{ orderId, markId: randomUUID(), totalPaise: 12_300 }],
        },
      ],
      [
        'POST',
        `${ORDERS}/orders`,
        typedIn([{ id: secretDish, paise: 12_300 }], {
          table: { tableId: myTable, sittingId: mySitting },
        }),
      ],
      [
        'POST',
        `${ORDERS}/orders`,
        typedIn([at(thief.items)], {
          table: { tableId: freeTable, sittingId: randomUUID() },
        }),
      ],
      // Tables
      ['GET', `${TABLES}/sittings/${sittingId}`],
      ['POST', `${TABLES}/sittings`, { id: randomUUID(), tableIds: [freeTable], guests: 2 }],
      ['POST', `${TABLES}/sittings/${sittingId}/move`, { from: [tableId], to: [myTable] }],
      ['POST', `${TABLES}/sittings/${sittingId}/merge`, { into: mySitting }],
      ['POST', `${TABLES}/sittings/${mySitting}/merge`, { into: sittingId }],
      ['POST', `${TABLES}/sittings/${sittingId}/free`, {}],
      ['POST', `${TABLES}/codes`, { tableIds: [tableId] }],
      // Kitchen
      ['GET', `${KITCHEN}/orders/${orderId}`],
      ['POST', `${KITCHEN}/items/move`, { to: 'ready', items: item }],
      ['POST', `${KITCHEN}/items/more-time`, { itemIds: [itemId], minutes: 5 }],
      ['POST', `${KITCHEN}/items/problem`, { itemIds: [itemId], problem: { note: 'Bad' } }],
      ['POST', `${KITCHEN}/orders/${orderId}/cancel`, { lineIds: [lineId], reason: 'No' }],
      ['POST', `${KITCHEN}/stations/${stationId}/archive`, { version: 1 }],
      // QR ordering
      ['GET', `${QR}/orders/${orderId}`],
      ['GET', `${QR}/orders?after=${orderId}`],
      ['GET', `${QR}/orders/${waitingId}/check-prices`],
      ['POST', `${QR}/orders/${waitingId}/accept`, {}],
      ['POST', `${QR}/orders/${waitingId}/reject`, { reason: 'No' }],
      ['POST', `${QR}/calls/${callId}/done`, {}],
      ['POST', `${QR}/places/codes`, { placeIds: [tableId] }],
    ];
    for (const [method, path, body] of asked) {
      const sent = `${path} ${JSON.stringify(body)}`;
      // In the restaurant's name too: it comes from the session, whatever a request says.
      for (const headers of [{}, { 'x-tenant-id': victim.tenantId }]) {
        const res = await thief.owner.send(method, path, body, headers);
        const text = JSON.stringify(res.body);
        expect([404, 409], `${method} ${sent} ${res.status} ${text}`).toContain(res.status);
        saysNothing(text, sent);
      }
    }
    // Only somebody who signed in with a PIN takes a call.
    const call = await thief.waiter.send('POST', `${QR}/calls/${callId}/take`, {});
    expect(call.status).toBe(404);
    // Asking for a price answers, with the dish as one that is not on the menu.
    const priced = await thief.owner.ok('POST', `${MENU}/price`, {
      ...{ channel: 'dine_in', items: [line], agreed: [] },
    });
    expect(priced.refusal.problems).toMatchObject([{ problem: 'not_on_menu' }]);
    saysNothing(JSON.stringify(priced), JSON.stringify(line));
    // These name many at once, and leave out what is not there.
    for (const path of ['/tickets/told', '/tickets/seen']) {
      const res = await thief.owner.send('POST', KITCHEN + path, { ticketIds: [ticketId] });
      expect(res.status).toBeLessThan(500);
      saysNothing(JSON.stringify(res.body), ticketId);
    }
    expect(await everyRow(victim.tenantId)).toEqual(before);
  });

  test('lists and the download hold nothing of theirs', async () => {
    for (const path of [
      ...[
        MENU,
        `${MENU}/now`,
        `${MENU}/archive`,
        `${ORDERS}/orders`,
        `${ORDERS}/orders?open=false`,
      ],
      ...[`${ORDERS}/preorders`, TABLES, `${TABLES}/guests`, `${TABLES}/issues`],
      ...[`${KITCHEN}/board`, `${KITCHEN}/done`, `${KITCHEN}/to-tell`, `${KITCHEN}/slips`],
      ...[`${KITCHEN}/stations`, `${KITCHEN}/routing`],
      ...[`${QR}/orders`, `${QR}/calls`, `${QR}/places`, `${QR}/service`, `${QR}/changes/summary`],
      ...['/api/activity', '/api/sync/records'],
    ]) {
      const join = path.includes('?') ? '&' : '?';
      const res = await thief.owner.send('GET', path, undefined, {
        'x-tenant-id': victim.tenantId,
      });
      expect(res.status, path).toBe(200);
      saysNothing(JSON.stringify(res.body), path);
      const asked = await thief.owner.send('GET', `${path}${join}tenantId=${victim.tenantId}`);
      saysNothing(JSON.stringify(asked.body), path);
    }

    const download = async (who: Browser) => {
      const res = await fetch(`${base}/api/export?tenantId=${victim.tenantId}`, {
        method: 'POST',
        headers: {
          ...{ origin: 'http://localhost:4173', 'x-tenant-id': victim.tenantId },
          ...{ 'x-record-id': randomUUID(), 'cf-connecting-ip': '100.127.0.2' },
          cookie: [...who.jar].map(([name, value]) => `${name}=${value}`).join('; '),
        },
      });
      expect(res.status).toBe(200);
      return unzipped(Buffer.from(await res.arrayBuffer()));
    };
    saysNothing(await download(thief.owner));
    // The same look at their own download finds plenty, so the check above can see.
    const own = await download(victim.owner);
    expect(own).toContain(SECRET);
    for (const id of [orderId, sittingId, secretDish, ticketId]) expect(own).toContain(id);
    for (const who of [thief.waiter, thief.cook, phone]) {
      expect((await who.send('POST', '/api/export')).status).not.toBe(200);
    }
  });

  test('live updates of a busy table reach only its own restaurant', async () => {
    const lines = { victim: '', thief: '', thiefPhone: '' };
    const stop = new AbortController();
    const listen = async (who: Browser, path: string, name: keyof typeof lines) => {
      const res = await fetch(base + path, {
        signal: stop.signal,
        headers: {
          'cf-connecting-ip': '100.127.0.3',
          'x-tenant-id': victim.tenantId,
          cookie: [...who.jar].map(([n, value]) => `${n}=${value}`).join('; '),
        },
      });
      expect(res.status).toBe(200);
      const reader = res.body?.getReader();
      const decoder = new TextDecoder();
      void (async () => {
        for (;;) {
          const part = await reader?.read();
          if (part === undefined || part.done) return;
          lines[name] += decoder.decode(part.value);
        }
      })().catch(() => undefined);
    };
    await listen(victim.waiter, '/api/live', 'victim');
    await listen(thief.waiter, `/api/live?tenantId=${victim.tenantId}`, 'thief');
    await listen(thiefPhone, `/api/visits/${thiefPhone.visitId}/live`, 'thiefPhone');
    expect((await thiefPhone.send('GET', `/api/visits/${phone.visitId}/live`)).status).toBe(401);
    await expect.poll(() => Object.values(lines).every((l) => l !== ''), SOON).toBe(true);

    // Something in each dock.
    await cook(victim.cook, orderId, 'preparing');
    await accept(victim.waiter, waitingId);
    await victim.waiter.ok('POST', `${QR}/calls/${callId}/take`, {});
    await victim.waiter.ok('POST', `${TABLES}/sittings`, {
      ...{ id: randomUUID(), tableIds: [at(victim.tables, 1).id], guests: 2 },
    });
    await victim.owner.ok('POST', `${MENU}/sold-out`, {
      ...{ targetId: at(victim.items).id, soldOut: true, markedAt: new Date().toISOString() },
    });
    await expect
      .poll(
        () =>
          ['menu', 'qr', 'orders', 'tables', 'kitchen'].filter(
            (d) => !lines.victim.includes(`"${d}"`),
          ),
        SOON,
      )
      .toEqual([]);
    for (const heard of [lines.thief, lines.thiefPhone]) {
      saysNothing(heard);
      expect(heard).not.toContain('"record"');
    }
    stop.abort();
  });

  test('records saved without internet cannot reach into another restaurant', async () => {
    const [mine, own] = [
      await thief.waiter.ok('POST', '/api/offline/start', { tenantId: victim.tenantId }),
      await victim.waiter.ok('POST', '/api/offline/start', {}),
    ];
    expect(mine.tenantId).toBe(thief.tenantId);
    expect(mine.storeKey).not.toBe(own.storeKey);
    saysNothing(JSON.stringify({ ...mine, people: [] }));
    expect(JSON.stringify(mine)).not.toContain(own.staffId);

    const before = await everyRow(victim.tenantId);
    const record = (kind: string, body: object, pass: string) => ({
      ...{ id: randomUUID(), kind, pass },
      ...{ madeAt: new Date().toISOString(), body: JSON.stringify(body) },
    });
    const there = { tableId: at(victim.tables).id, name: 'T1' };
    const here = { tableId: at(thief.tables).id, name: 'T1' };
    const about = { orderId, label: 'T1' };
    const party = { sittingId, sittings: [sittingId] };
    const cooked = [{ lineId, part: 0, from: 'new', what: '1 × Kheer' }];
    const bodies: [string, object][] = [
      [
        'menu.stock.mark',
        {
          ...{ targetId: secretDish, name: 'Dish', soldOut: true },
          markedAt: new Date().toISOString(),
        },
      ],
      ['orders.order.mark_paid', { orderId, amountPaise: 12_300 }],
      ['orders.order.set_stage', { orderId, stage: 'served' }],
      [
        'orders.order.cancel',
        {
          ...{
            orderId,
            lineIds: [lineId],
            all: true,
            what: 'T1',
            reason: 'No',
            amountPaise: 12_300,
          },
        },
      ],
      ['tables.sitting.seat', { table: { ...there, tableId: at(victim.tables, 1).id }, guests: 2 }],
      ['tables.sitting.move', { ...party, from: [there], to: [here] }],
      ['tables.sitting.free', { ...party, tables: [there], unservedOk: true, paid: true }],
      ['kitchen.items.serve', { ...about, items: cooked }],
      ['kitchen.order.told', { ...about, ticketIds: [ticketId], lineIds: [lineId] }],
    ];
    const send = (tenantId: string, records: object[]) =>
      thief.waiter.send('POST', '/api/sync', { tenantId, records });
    for (const [kind, body] of bodies) {
      const asMine = await send(thief.tenantId, [record(kind, body, mine.pass)]);
      expect(asMine.status, kind).toBe(200);
      // Held for the thief's own manager at most.
      expect(['held', 'refused'], `${kind} ${JSON.stringify(asMine.body)}`).toContain(
        asMine.body.results[0].status,
      );
      // Not for a wrong body, which would say nothing about whose it is.
      expect(asMine.body.results[0].reason, kind).toMatch(/^[a-z_]+$/);
      expect(asMine.body.results[0].reason, kind).not.toBe('invalid');
      saysNothing(JSON.stringify(asMine.body));
      // With their pass, and in their name.
      const stolen = await send(thief.tenantId, [record(kind, body, own.pass)]);
      expect(stolen.body.results[0].status, kind).toBe('refused');
      expect((await send(victim.tenantId, [record(kind, body, own.pass)])).status).toBe(409);
    }
    // Saying yes to what is held does not get further.
    const { records } = await thief.owner.ok('GET', '/api/sync/records');
    expect(records.length).toBeGreaterThan(0);
    for (const { id } of records) {
      const res = await thief.owner.send('POST', `/api/sync/records/${id}/decide`, {
        decision: 'accept',
      });
      expect(res.status).toBeLessThan(500);
    }
    expect(await everyRow(victim.tenantId)).toEqual(before);
  });

  test('public pages show and take only what belongs to their own code', async () => {
    const [ours, thiefs] = [at(victim.tables).code, at(thief.tables).code];
    const guest = browser(base, 'http://127.0.0.1:4174', '203.0.114.9');
    const theirMenu = await guest.ok('GET', `/api/public/${ours}/docks/menu`);
    expect(JSON.stringify(theirMenu)).toContain(SECRET);
    for (const path of [
      '',
      '/docks/menu',
      '/docks/menu/look',
      '/docks/qr/place',
      '/docks/orders/place',
    ]) {
      const res = await guest.send(
        'GET',
        `/api/public/${thiefs}${path}?tenantId=${victim.tenantId}`,
        undefined,
        { 'x-tenant-id': victim.tenantId },
      );
      expect(res.status, path).toBe(200);
      saysNothing(JSON.stringify(res.body));
    }
    // A public page of theirs says no more than a menu: no orders, tables' guests or staff.
    const shown = JSON.stringify(theirMenu);
    for (const id of [orderId, sittingId, waitingId, victim.tenantId]) {
      expect(shown).not.toContain(id);
    }

    const before = await everyRow(victim.tenantId);
    // Their dish in the thief's cart, and their visit with the thief's cookie.
    const cart = await thiefPhone.call('POST', '/cart/items', { item: dish(secretDish) });
    expect(cart.status).toBeGreaterThanOrEqual(400);
    saysNothing(JSON.stringify(cart.body), secretDish);
    for (const [method, path] of [
      ['GET', '/state'],
      ['GET', '/menu'],
      ['GET', '/orders'],
    ] as const) {
      expect((await thiefPhone.send(method, phone.at + path)).status, path).toBe(401);
    }
    const order = await thiefPhone.call('POST', `/orders/${orderId}/withdraw`, {});
    expect(order.status).toBe(404);
    expect(await everyRow(victim.tenantId)).toEqual(before);
  });
});

/** The text of every file in a ZIP. */
function unzipped(zip: Buffer): string {
  const end = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (end === -1) throw new Error('Not a ZIP');
  let at = zip.readUInt32LE(end + 16);
  let text = '';
  for (let n = zip.readUInt16LE(end + 10); n > 0; n--) {
    const [name, extra, comment] = [28, 30, 32].map((o) => zip.readUInt16LE(at + o)) as [
      number,
      number,
      number,
    ];
    const local = zip.readUInt32LE(at + 42);
    const from = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
    const bytes = zip.subarray(from, from + zip.readUInt32LE(at + 20));
    text += (zip.readUInt16LE(at + 10) === 0 ? bytes : inflateRawSync(bytes)).toString('utf8');
    at += 46 + name + extra + comment;
  }
  return text;
}
