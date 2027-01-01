import { randomUUID } from 'node:crypto';
import { schemaDrift, withClient } from '@flicker/db/testing';
import { runDockMatrix } from '@flicker/dock-sdk/testing';
import { unzipSync } from 'fflate';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import * as schema from '../db/schema';
import { ALL_DAY, barWorld, EVENING, MONTH, round, RULES } from './world';

vi.setConfig({ testTimeout: 30_000 });
const world = barWorld();
const { clock } = world;
const MINUTE = 60_000;
const later = (minutes: number) =>
  void (clock.now = new Date(clock.now.getTime() + minutes * MINUTE));
const ago = (minutes: number) => new Date(clock.now.getTime() - minutes * MINUTE);
const india = (text: string) => new Date(`${text}:00+05:30`);

beforeEach(() => void (clock.now = EVENING));

/** Whatever happened, what is shown is the sum of the movements. */
async function addsUp(tenantId: string) {
  const wrong = await world.superuser(
    `SELECT d.name FROM dk_bar_drinks d
       LEFT JOIN dk_bar_moves m ON m.tenant_id = d.tenant_id AND m.drink_id = d.id AND NOT m.in_count
      WHERE d.tenant_id = $1 GROUP BY d.id, d.name, d.ml, d.closed_bottles
     HAVING d.ml <> coalesce(sum(m.ml), 0) OR d.closed_bottles <> coalesce(sum(m.closed_bottles), 0)`,
    [tenantId],
  );
  expect(wrong).toEqual([]);
}
type Shop = Awaited<ReturnType<typeof world.restaurant>>;
type Person = Shop['boss'];
const received = (drinkId: string, bottles: number) => ({ kind: 'received', drinkId, bottles });
const bottle = async (by: Person, id: string) => (await by.get(`/bottles/${id}`)).bottle;

async function billed(shop: Shop, by: Person = shop.boss) {
  const tabId = randomUUID();
  await by.ok('/rounds', round(shop, tabId, { peg: 2 }));
  const { billId } = await shop.boss.ok(`/tabs/${tabId}/bill`, { totalPaise: 43_200 });
  return { tabId, billId };
}
const cash = (amountPaise: number) => ({ parts: [{ method: 'cash', amountPaise }] });

/** A manager's PIN on the device of somebody else. */
async function approval(shop: Shop, at: Person, about: object) {
  const id = randomUUID();
  const res = await at.call('POST', '/api/approvals', {
    ...{ id, staffId: shop.people.manager, pin: world.get().pins.manager, ...about },
  });
  expect(res.status, JSON.stringify(res.body)).toBeLessThan(300);
  return id;
}

describe('a tab', () => {
  test('is opened with the first drinks, added to, billed and paid once', async () => {
    const shop = await world.restaurant();
    const [waiter, cashier] = [await shop.till('waiter'), await shop.till('cashier')];
    const tabId = randomUUID();
    const [first, id] = [round(shop, tabId, { peg: 2 }), randomUUID()];
    await waiter.ok('/rounds', first, id);
    await waiter.ok('/rounds', first, id);
    expect(await waiter.refused('/rounds', round(shop, tabId, { peg: 1 }), id)).toBe('id_used');
    later(20);
    await waiter.ok('/rounds', round(shop, tabId, { pint: 1 }, null));
    const tab = await waiter.tab(tabId);
    // 360.00 + 20% and 320.00 + 12.5%.
    expect(tab).toMatchObject({ label: 'Window seat', totalPaise: 79_200, bill: null });
    expect(tab.lines).toHaveLength(2);
    expect(tab.age).toMatchObject({ legalAge: 21, at: EVENING.toISOString() });
    expect(tab.age.by).toBe(tab.openedBy);

    expect((await waiter.call('POST', `/tabs/${tabId}/bill`, { totalPaise: 1 })).status).toBe(403);
    expect(await cashier.refused(`/tabs/${tabId}/bill`, { totalPaise: 1 })).toBe('total_changed');
    const billId = randomUUID();
    await cashier.ok(`/tabs/${tabId}/bill`, { totalPaise: 79_200 }, billId);
    await cashier.ok(`/tabs/${tabId}/bill`, { totalPaise: 79_200 }, billId);
    expect(await cashier.refused(`/tabs/${tabId}/bill`, { totalPaise: 79_200 })).toBe('tab_billed');
    expect(await waiter.refused('/rounds', round(shop, tabId, { peg: 1 }, null))).toBe(
      'tab_billed',
    );
    expect(await cashier.refused(`/bills/${billId}/pay`, cash(79_100))).toBe('wrong_sum');
    const parts = [
      { method: 'cash', amountPaise: 29_200 },
      { method: 'upi', amountPaise: 50_000 },
    ];
    const payId = randomUUID();
    await cashier.ok(`/bills/${billId}/pay`, { parts }, payId);
    await cashier.ok(`/bills/${billId}/pay`, { parts }, payId);
    expect(await cashier.refused(`/bills/${billId}/pay`, { parts })).toBe('already_paid');
    expect((await waiter.get('/now')).tabs).toEqual([]);
    expect(await waiter.refused('/rounds', round(shop, tabId, { peg: 1 }, null))).toBe(
      'tab_closed',
    );
    const bill = await cashier.get(`/bills/${billId}`);
    expect(bill).toMatchObject({
      ...{ number: 'BAR/2627/000001', state: 'paid', totalPaise: 79_200, taxPaise: 11_200 },
      seller: { name: expect.any(String), legalName: 'Made Up Foods', licence: 'FL-3/1042' },
      taxes: [
        { percent: 12.5, taxablePaise: 32_000, taxPaise: 4_000 },
        { percent: 20, taxablePaise: 36_000, taxPaise: 7_200 },
      ],
      paid: parts,
    });
    expect(JSON.stringify(bill)).not.toMatch(/gst/i);
  });

  test('keeps who confirmed the age, and is never opened without', async () => {
    const shop = await world.restaurant();
    const waiter = await shop.till('waiter');
    const tabId = randomUUID();
    expect(await waiter.refused('/rounds', round(shop, tabId, { peg: 1 }, null))).toBe('not_found');
    for (const opens of [
      { label: 'Window seat', tableName: null },
      { label: 'Window seat', tableName: null, ageConfirmed: false },
      { label: null, tableName: null, ageConfirmed: true },
    ]) {
      const res = await waiter.call('POST', '/rounds', round(shop, tabId, { peg: 1 }, opens));
      expect(res.status).toBe(400);
    }
    await waiter.ok('/rounds', round(shop, tabId, { peg: 1 }));
    const [row] = await world.superuser('SELECT * FROM dk_bar_tabs WHERE id = $1', [tabId]);
    expect(row).toMatchObject({ age_checked_by: waiter.staffId, legal_age: 21 });
  });

  test('forgets what the guest was called once it ends', async () => {
    const shop = await world.restaurant();
    const { billId, tabId } = await billed(shop);
    await shop.boss.ok(`/bills/${billId}/pay`, cash(43_200));
    const [row] = await world.superuser('SELECT * FROM dk_bar_tabs WHERE id = $1', [tabId]);
    expect(row).toMatchObject({ label: null });
    const found = await world.superuser(
      `SELECT 1 FROM activity_log a WHERE a.tenant_id = $1 AND to_jsonb(a)::text LIKE '%Window seat%'`,
      [shop.tenantId],
    );
    expect(found).toEqual([]);
  });

  test('billed on two tills at once gets one bill, and two bills never one number', async () => {
    const shop = await world.restaurant();
    const tabs = [randomUUID(), randomUUID(), randomUUID()];
    for (const id of tabs) await shop.boss.ok('/rounds', round(shop, id, { peg: 2 }));
    const answers = await Promise.all(
      [...tabs, ...tabs].map((id) =>
        shop.boss.call('POST', `/tabs/${id}/bill`, { totalPaise: 43_200 }),
      ),
    );
    expect(answers.filter((one) => one.status === 200)).toHaveLength(3);
    const { bills } = await shop.boss.get('/bills');
    expect(bills.map((one: { number: string }) => one.number).sort()).toEqual([
      ...['BAR/2627/000001', 'BAR/2627/000002', 'BAR/2627/000003'],
    ]);
    const [{ billId }] = answers.filter((one) => one.status === 200).map((one) => one.body);
    const paid = await Promise.all(
      [1, 2, 3].map(() => shop.boss.call('POST', `/bills/${billId}/pay`, cash(43_200))),
    );
    expect(paid.map((one) => one.status).sort()).toEqual([200, 409, 409]);
  });

  test('a drink comes off with a reason and a manager, and goes back to its bottle', async () => {
    const shop = await world.restaurant();
    const waiter = await shop.till('waiter');
    await shop.boss.ok('/bottles', received(shop.rum, 2));
    const tabId = randomUUID();
    const first = round(shop, tabId, { peg: 2, large: 1 });
    await waiter.ok('/rounds', first);
    expect(await bottle(shop.boss, shop.rum)).toMatchObject({ ml: 1_380, closedBottles: 1 });
    const [pegs] = first.lines;
    const path = `/lines/${pegs?.id}/remove`;
    const input = { reason: 'Wrong drink', approvalId: null };
    expect(await waiter.refused(path, input)).toBe('needs_approval');
    const approvalId = await approval(shop, waiter, {
      ...{ action: 'orders.cancel_accepted', recordId: pegs?.id, amountPaise: 36_000 },
    });
    await waiter.ok(path, { ...input, approvalId });
    await waiter.ok(path, { ...input, approvalId });
    // What was opened stays open.
    expect(await bottle(shop.boss, shop.rum)).toMatchObject({ ml: 1_440, closedBottles: 1 });
    expect(await waiter.tab(tabId)).toMatchObject({ totalPaise: 40_800 });
    expect(await waiter.refused(`/tabs/${tabId}/close`)).toBe('tab_not_empty');
    await shop.boss.ok(`/lines/${first.lines[1]?.id}/remove`, input);
    expect(await shop.boss.refused(`/tabs/${tabId}/bill`, { totalPaise: 0 })).toBe('tab_empty');
    await waiter.ok(`/tabs/${tabId}/close`);
    expect((await waiter.get('/now')).tabs).toEqual([]);
    await addsUp(shop.tenantId);
  });
});

describe('selling', () => {
  test('stops outside the hours and on dry days, for the owner too', async () => {
    const shop = await world.restaurant();
    const manager = await shop.till('manager');
    const sell = () => round(shop, randomUUID(), { peg: 1 });
    clock.now = india('2026-12-28T23:30');
    for (const person of [manager, shop.boss]) {
      expect(await person.refused('/rounds', sell())).toBe('closed_hours');
    }
    clock.now = india('2026-12-28T12:00');
    await manager.ok('/rounds', sell());
    const dryId = randomUUID();
    const dry = { day: '2026-12-28', name: 'Election' };
    expect((await manager.call('POST', '/dry-days', dry)).status).toBe(403);
    expect((await manager.call('POST', '/rules', RULES)).status).toBe(403);
    await shop.boss.ok('/dry-days', dry, dryId);
    await shop.boss.ok('/dry-days', dry, dryId);
    expect(await shop.boss.refused('/dry-days', dry)).toBe('day_taken');
    expect(await shop.boss.refused('/dry-days', { ...dry, day: '2026-12-01' })).toBe('in_past');
    expect(await shop.boss.refused('/rounds', sell())).toBe('dry_day');
    await shop.boss.ok(`/dry-days/${dryId}/remove`);
    await shop.boss.ok('/rounds', sell());
  });

  test('takes no drink that is gone or has another price, and keeps old lines as they were', async () => {
    const shop = await world.restaurant();
    const tabId = randomUUID();
    await shop.boss.ok('/rounds', round(shop, tabId, { peg: 1 }));
    const [peg] = shop.rumInput.sizes;
    await shop.boss.ok(`/drinks/${shop.rum}`, {
      ...{ ...shop.rumInput, taxBp: 3_000, sizes: [{ ...peg, pricePaise: 20_000 }] },
    });
    const more = (what: object) => round(shop, tabId, what, null);
    expect(await shop.boss.refused('/rounds', more({ peg: 1 }))).toBe('price_changed');
    expect(await shop.boss.refused('/rounds', more({ large: 1 }))).toBe('drink_gone');
    expect(await shop.boss.tab(tabId)).toMatchObject({ totalPaise: 21_600 });
    await shop.boss.ok(`/drinks/${shop.lager}/archive`);
    expect(await shop.boss.refused('/rounds', more({ pint: 1 }))).toBe('drink_gone');
  });

  test('without what the owner has to type first there is none', async () => {
    const shop = await world.restaurant();
    await world.superuser('ALTER TABLE dk_bar_rules DISABLE TRIGGER no_change');
    await world.superuser('DELETE FROM dk_bar_rules WHERE tenant_id = $1', [shop.tenantId]);
    await world.superuser('ALTER TABLE dk_bar_rules ENABLE TRIGGER no_change');
    expect(await shop.boss.refused('/rounds', round(shop, randomUUID(), { peg: 1 }))).toBe(
      'rules_not_set',
    );
  });
});

describe('a void', () => {
  test('gives the money back, opens the tab again and leaves the number used', async () => {
    const shop = await world.restaurant();
    const cashier = await shop.till('cashier');
    const { tabId, billId } = await billed(shop);
    await cashier.ok(`/bills/${billId}/pay`, cash(43_200));
    const input = { reason: 'Wrong tab', approvalId: null };
    expect(await cashier.refused(`/bills/${billId}/void`, input)).toBe('needs_approval');
    const approvalId = await approval(shop, cashier, {
      ...{ action: 'bills.void', recordId: billId, amountPaise: 43_200 },
    });
    await cashier.ok(`/bills/${billId}/void`, { ...input, approvalId });
    await cashier.ok(`/bills/${billId}/void`, { ...input, approvalId });
    expect(await cashier.get(`/bills/${billId}`)).toMatchObject({
      ...{ state: 'void', void: { reason: 'Wrong tab' } },
    });
    expect(await cashier.tab(tabId)).toMatchObject({ label: 'Bill BAR/2627/000001', bill: null });
    await cashier.ok('/rounds', round(shop, tabId, { peg: 1 }, null));
    const again = await cashier.ok(`/tabs/${tabId}/bill`, { totalPaise: 64_800 });
    expect((await cashier.get(`/bills/${again.billId}`)).number).toBe('BAR/2627/000002');
    await cashier.ok(`/bills/${again.billId}/pay`, cash(64_800));

    expect((await cashier.call('GET', `/month?month=${MONTH}`)).status).toBe(403);
    expect(await shop.boss.get(`/month?month=${MONTH}`)).toEqual({
      ...{ bills: 1, voided: 1, totalPaise: 64_800, taxPaise: 10_800 },
      ...{ first: 'BAR/2627/000001', last: 'BAR/2627/000002' },
      taxes: [{ percent: 20, taxablePaise: 54_000, taxPaise: 10_800 }],
      methods: [{ method: 'cash', paise: 64_800 }],
    });
    // Another dock adds up the drawer: in, out and in again.
    const { value } = (await shop.ask.sumDays({ fromDay: '2026-12-28', toDay: '2026-12-28' })) as {
      value: { rows: unknown[] };
    };
    expect(value.rows).toEqual([
      ...[{ day: '2026-12-28', method: 'cash', takenPaise: 108_000, returnedPaise: 43_200 }],
    ]);
    const from = { savedAt: '2026-01-01T00:00:00.000Z', moveId: null };
    type Cash = { value: { moves: { moveId: string; kind: string; savedAt: string }[] } };
    const all = (await shop.ask.listCash({ after: from, limit: 10 })) as Cash;
    expect(all.value.moves.map((one) => one.kind)).toEqual(['taken', 'returned', 'taken']);
    const [first] = all.value.moves;
    if (first === undefined) throw new Error('No cash');
    const after = { savedAt: first.savedAt, moveId: first.moveId };
    const rest = (await shop.ask.listCash({ after, limit: 10 })) as Cash;
    expect(rest.value.moves).toEqual(all.value.moves.slice(1));
  });

  test('is only for the month of the bill', async () => {
    const shop = await world.restaurant();
    const { billId } = await billed(shop);
    clock.now = india('2027-01-01T00:30');
    const input = { reason: 'Wrong tab', approvalId: null };
    expect(await shop.boss.refused(`/bills/${billId}/void`, input)).toBe('month_over');
  });

  test('after a restore numbers begin in a new series', async () => {
    const shop = await world.restaurant();
    await billed(shop);
    await world.superuser('ALTER TABLE dk_bar_bills DISABLE TRIGGER only_paid_or_void');
    await world.superuser(`UPDATE dk_bar_bills SET made_in = 'before' WHERE tenant_id = $1`, [
      shop.tenantId,
    ]);
    await world.superuser('ALTER TABLE dk_bar_bills ENABLE TRIGGER only_paid_or_void');
    later(1);
    const numbers = [];
    for (const { billId } of [await billed(shop), await billed(shop)]) {
      numbers.push((await shop.boss.get(`/bills/${billId}`)).number);
    }
    expect(numbers[0]).toMatch(/^B-[0-9A-Z]{3}\/2627\/00001$/);
    expect(numbers[1]).toBe(numbers[0].replace(/1$/, '2'));
    expect(numbers[0].length).toBeLessThanOrEqual(16);
  });
});

describe('bottles', () => {
  test('say what should be left, and a count says what is missing', async () => {
    const shop = await world.restaurant();
    const { boss, rum, lager } = shop;
    const id = randomUUID();
    await boss.ok('/bottles', received(rum, 6), id);
    await boss.ok('/bottles', received(rum, 6), id);
    expect(await boss.refused('/bottles', received(rum, 5), id)).toBe('id_used');
    await boss.ok('/bottles', received(lager, 12));
    later(1);
    await boss.ok('/rounds', round(shop, randomUUID(), { peg: 20, large: 10, pint: 3 }));
    await boss.ok('/bottles', { kind: 'spilled', drinkId: rum, ml: 60, reason: 'Spilled' });
    // 4,500 less 600, 600 and 60.
    expect(await bottle(boss, rum)).toMatchObject({
      ...{ ml: 3_240, closedBottles: 4, openMl: 240, peg: { name: 'Peg', ml: 30 } },
      since: { receivedMl: 4_500, soldMl: 1_200, spilledMl: 60, openedBottles: 2 },
    });
    expect(await bottle(boss, lager)).toMatchObject({ closedBottles: 9, openMl: 0 });
    later(1);
    const counts = [{ drinkId: rum, closedBottles: 4, openMl: 90 }];
    const countId = randomUUID();
    await boss.ok('/counts', { counts }, countId);
    await boss.ok('/counts', { counts }, countId);
    expect(await bottle(boss, rum)).toMatchObject({
      ...{ ml: 3_090, closedBottles: 4, lastCount: { countedMl: 3_090, differenceMl: -150 } },
      since: { receivedMl: 0, soldMl: 0, spilledMl: 0, openedBottles: 0 },
    });
    const { moves, total } = await boss.get(`/bottles/${rum}`);
    expect(moves.map((one: { kind: string }) => one.kind)).toEqual([
      ...['counted', 'spilled', 'received'],
    ]);
    expect(total).toBe(3);
    const other = { ...shop.rumInput, bottleMl: 1_000 };
    expect(await boss.refused(`/drinks/${rum}`, other)).toBe('bottles_left');
    await addsUp(shop.tenantId);
  });

  test('a drink taken off after a count changes nothing that was counted', async () => {
    const shop = await world.restaurant();
    const { boss, rum } = shop;
    await boss.ok('/bottles', received(rum, 1));
    const first = round(shop, randomUUID(), { peg: 1 });
    await boss.ok('/rounds', first);
    later(5);
    await boss.ok('/counts', { counts: [{ drinkId: rum, closedBottles: 0, openMl: 700 }] });
    await boss.ok(`/lines/${first.lines[0]?.id}/remove`, { reason: 'Changed', approvalId: null });
    expect(await bottle(boss, rum)).toMatchObject({ ml: 700, closedBottles: 0 });
    await addsUp(shop.tenantId);
  });
});

test('made without internet, rounds and counts arrive once or wait for a manager', async () => {
  const shop = await world.restaurant();
  const { boss, rum } = shop;
  clock.now = new Date(Date.now() - 60 * MINUTE);
  await boss.ok('/rules', { ...RULES, hours: ALL_DAY });
  await boss.ok('/bottles', received(rum, 2));
  clock.now = new Date();
  const waiter = await shop.till('waiter');
  const manager = await shop.till('manager');
  const [send, sendCount] = [await shop.offline(waiter), await shop.offline(manager)];
  const tabId = randomUUID();
  const [id, body] = [randomUUID(), { ...round(shop, tabId, { peg: 2 }), shown: 'Two pegs' }];
  expect(await send('bar.round', body, ago(3), id)).toBe('saved');
  expect(await send('bar.round', body, ago(3), id)).toBe('saved');
  expect((await waiter.tab(tabId)).lines).toHaveLength(1);
  // Counted before that round was poured, and sent after it.
  const counts = [{ drinkId: rum, closedBottles: 1, openMl: 600 }];
  expect(await sendCount('bar.count', { counts }, ago(4))).toBe('saved');
  expect(await bottle(boss, rum)).toMatchObject({ ml: 1_290, closedBottles: 1 });
  expect(await send('bar.count', { counts }, ago(1))).not.toBe('saved');

  const dear = round(shop, tabId, { peg: 1 }, null);
  const lines = dear.lines.map((one) => ({ ...one, unitPaise: 17_000 }));
  expect(await send('bar.round', { ...dear, lines }, ago(2))).toBe('held: price_changed');
  const { billId } = await boss.ok(`/tabs/${tabId}/bill`, { totalPaise: 43_200 });
  await boss.ok(`/bills/${billId}/pay`, cash(43_200));
  expect(await send('bar.round', round(shop, tabId, { peg: 1 }, null), ago(1))).toBe(
    'held: tab_closed',
  );
  await addsUp(shop.tenantId);
});

test('each role sees what it needs', async () => {
  const shop = await world.restaurant();
  const [waiter, cashier] = [await shop.till('waiter'), await shop.till('cashier')];
  await waiter.get('/now');
  for (const path of ['/bills', '/bottles', `/bottles/${shop.rum}`, `/month?month=${MONTH}`]) {
    expect((await waiter.call('GET', path)).status, path).toBe(403);
  }
  await cashier.get('/bills');
  expect((await cashier.call('GET', '/bottles')).status).toBe(403);
  expect((await cashier.call('POST', '/counts', {})).status).toBe(403);
  expect((await cashier.call('POST', `/drinks/${randomUUID()}`, {})).status).toBe(403);
});

test('each outlet has its own bar, and no bill number is given out twice', async () => {
  const shop = await world.restaurant();
  const there = await shop.openSecond();
  expect(await there.manager.get('/now')).toMatchObject({ rules: null, drinks: [], tabs: [] });
  await there.boss.ok('/rules', { ...RULES, licence: 'FL-3/2000' });
  // Its manager sets its prices and counts its bottles, also of a drink with the same name.
  const second = { ...shop, rum: randomUUID(), peg: randomUUID(), boss: there.boss };
  await there.manager.ok(`/drinks/${second.rum}`, {
    ...{ ...shop.rumInput, sizes: [{ id: second.peg, name: 'Peg', ml: 30, pricePaise: 18_000 }] },
  });
  await there.manager.ok('/bottles', received(second.rum, 2));
  expect(await bottle(shop.boss, shop.rum)).toMatchObject({ closedBottles: 0 });
  const numbers = [];
  for (const at of [shop, second, shop, second]) {
    const { billId } = await billed(at);
    expect(
      (await (at === shop ? there.boss : shop.boss).call('GET', `/bills/${billId}`)).status,
    ).toBe(404);
    numbers.push((await at.boss.get(`/bills/${billId}`)).number);
  }
  expect(numbers).toEqual([
    'BAR/2627/000001',
    'BAR2/2627/000001',
    'BAR/2627/000002',
    'BAR2/2627/000002',
  ]);
  await addsUp(shop.tenantId);
});

test('two restaurants never meet', async () => {
  const [ours, theirs] = [await world.restaurant(), await world.restaurant()];
  const { billId, tabId } = await billed(theirs);
  const other = randomUUID();
  const open = round(theirs, other, { peg: 1 });
  await theirs.boss.ok('/rounds', open);
  expect((await ours.boss.get('/now')).tabs).toEqual([]);
  expect((await ours.boss.get('/bills')).bills).toEqual([]);
  expect((await ours.boss.call('GET', `/bills/${billId}`)).status).toBe(404);
  expect((await ours.boss.call('GET', `/bottles/${theirs.rum}`)).status).toBe(404);
  const reason = { reason: 'x', approvalId: null };
  for (const [path, body, why] of [
    ['/rounds', round(ours, other, { peg: 1 }, null), 'not_found'],
    ['/rounds', round(theirs, randomUUID(), { peg: 1 }), 'drink_gone'],
    [`/tabs/${tabId}/bill`, { totalPaise: 1 }, 'not_found'],
    [`/tabs/${tabId}/close`, {}, 'not_found'],
    [`/tabs/${other}/name`, { label: 'x', tableName: null }, 'not_found'],
    [`/lines/${open.lines[0]?.id}/remove`, reason, 'not_found'],
    [`/bills/${billId}/pay`, cash(43_200), 'not_found'],
    [`/bills/${billId}/void`, reason, 'not_found'],
    ['/bottles', received(theirs.rum, 1), 'not_found'],
    ['/counts', { counts: [{ drinkId: theirs.rum, closedBottles: 0, openMl: 0 }] }, 'not_found'],
  ] as const) {
    expect(await ours.boss.refused(path, body), path).toBe(why);
  }
});

test('works alone, beside another feature, and in every state', async () => {
  const shop = await world.restaurant();
  const problems = await runDockMatrix({
    dock: world.dock,
    controlDb: world.get().databases.control,
    dataDb: world.get().dataDb,
    tenantId: shop.tenantId,
    resolveSession: async (c) => {
      c.req.raw.headers.set('x-email-session', shop.ownerKey);
      return world.get().staff.resolveTenantSession(c);
    },
    setDockControl: (dockId, stopped) =>
      withClient(world.cluster.url('postgres', 'control'), async (c) => {
        await c.query(
          `INSERT INTO dock_controls (dock_id, emergency_stopped) VALUES ($1, $2)
           ON CONFLICT (dock_id) DO UPDATE SET emergency_stopped = $2`,
          [dockId, stopped],
        );
      }),
    setTenantDock: world.setSwitch,
    probeWrite: (app, origin, recordId) =>
      app.request('/api/docks/bar/rounds', {
        method: 'POST',
        headers: { origin, 'content-type': 'application/json', 'x-record-id': recordId },
        body: JSON.stringify(round(shop, recordId, { peg: 1 })),
      }),
    probeRead: (app) => app.request('/api/docks/bar/now'),
    readContains: async (res, recordId) => (await res.text()).includes(recordId),
  });
  expect(problems).toEqual([]);
});

describe('the records', () => {
  test('cannot be rewritten, and are in the export', async () => {
    const shop = await world.restaurant();
    await shop.boss.ok('/bottles', received(shop.rum, 1));
    const { billId } = await billed(shop);
    await shop.boss.ok(`/bills/${billId}/pay`, cash(43_200));
    const session = { tenantId: shop.tenantId };
    const { dataDb } = world.get();
    type Tx = Parameters<Parameters<typeof dataDb.withTenant>[1]>[0];
    for (const change of [
      (tx: Tx) => tx.update(schema.bills).set({ totalPaise: 1 }),
      (tx: Tx) => tx.update(schema.bills).set({ paidAt: new Date() }),
      (tx: Tx) => tx.delete(schema.bills),
      (tx: Tx) => tx.update(schema.payments).set({ amountPaise: 1 }),
      (tx: Tx) => tx.delete(schema.payments),
      (tx: Tx) => tx.update(schema.lines).set({ unitPaise: 1 }),
      (tx: Tx) => tx.delete(schema.lines),
      (tx: Tx) => tx.update(schema.tabs).set({ ageCheckedAt: new Date() }),
      (tx: Tx) => tx.delete(schema.tabs),
      (tx: Tx) => tx.update(schema.moves).set({ ml: 1 }),
      (tx: Tx) => tx.delete(schema.moves),
      (tx: Tx) => tx.update(schema.rules).set({ legalAge: 18 }),
    ]) {
      await expect(dataDb.withTenant(session, change)).rejects.toMatchObject({
        cause: { code: '42501' },
      });
    }
    const res = await shop.owner.send('POST', '/api/export', {});
    const files = Object.keys(unzipSync(new Uint8Array(await res.arrayBuffer())));
    for (const table of world.dock.manifest.tables) expect(files).toContain(`${table}.csv`);
  });

  test('match the database', async () => {
    const drift = await withClient(world.cluster.url('postgres', 'data'), (c) =>
      schemaDrift(c, Object.values(schema)),
    );
    expect(drift).toEqual([]);
  });
});
