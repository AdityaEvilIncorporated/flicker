import { randomUUID } from 'node:crypto';
import { schemaDrift, withClient } from '@flicker/db/testing';
import { runDockMatrix } from '@flicker/dock-sdk/testing';
import { unzipSync } from 'fflate';
import { describe, expect, test, vi } from 'vitest';
import * as schema from '../db/schema';
import { testJpeg } from './jpeg';
import { accountsWorld, DAY, MONTH, NOON, OTHERS } from './world';

vi.setConfig({ testTimeout: 60_000 });
const world = accountsWorld();
const { fakes } = world;

const expense = (more: object = {}) => ({
  ...{ day: DAY, kind: 'rent', amountPaise: 50_000, paidBy: 'bank', note: null, photoId: null },
  ...more,
});
const month = `/month?month=${MONTH}`;
const expenses = `/expenses?month=${MONTH}`;
const charge = (customerId: string, amountPaise: number, more: object = {}) => ({
  ...{ customerId, amountPaise, duePaise: amountPaise, approvalId: null, ...more },
});
const paid = (amountPaise: number, owesPaise: number, more: object = {}) => ({
  ...{ amountPaise, owesPaise, paidBy: 'upi', note: null, ...more },
});

describe('expenses', () => {
  test('are written once, listed by month, and taken back with a reason', async () => {
    const shop = await world.restaurant();
    const { boss } = shop;
    const id = randomUUID();
    await boss.ok('/expenses', expense(), id);
    await boss.ok('/expenses', expense(), id);
    expect(await boss.refused('/expenses', expense({ amountPaise: 1 }), id)).toBe('id_used');
    await boss.ok('/expenses', expense({ day: '2026-11-30' }));
    const typo = (await boss.ok('/expenses', expense({ kind: 'power', note: 'Gas' }))).id;

    expect(await boss.get(expenses)).toMatchObject({ total: 2, petty: [], purchases: [] });
    await boss.ok(`/expenses/${typo}/take-back`, { reason: 'Typed twice' });
    await boss.ok(`/expenses/${typo}/take-back`, { reason: 'Typed twice' });
    expect(await boss.refused(`/expenses/${typo}/take-back`, { reason: 'Other' })).toBe(
      'taken_back',
    );
    const list = await boss.get(expenses);
    expect(list.expenses.find((e: { id: string }) => e.id === typo).takenBack.reason).toBe(
      'Typed twice',
    );
    expect((await boss.get(month)).spentPaise).toBe(50_000);
  });

  test('a slip of the day, the kind or the amount is refused', async () => {
    const { boss } = await world.restaurant();
    expect(await boss.refused('/expenses', expense({ day: '2026-12-29' }))).toBe('in_future');
    expect(await boss.refused('/expenses', expense({ day: '2020-01-01' }))).toBe('too_old');
    expect(await boss.refused('/expenses', expense({ photoId: randomUUID() }))).toBe('no_photo');
    for (const wrong of [{ amountPaise: 0 }, { amountPaise: 1.5 }, { kind: 'tax' }]) {
      expect((await boss.call('POST', '/expenses', expense(wrong))).status).toBe(400);
    }
  });

  test('a photo of the receipt is kept and shown only to its own restaurant', async () => {
    const shop = await world.restaurant();
    const jpeg = () => new Blob([testJpeg], { type: 'image/jpeg' });
    const id = randomUUID();
    for (const time of ['first', 'again']) {
      const res = await shop.boss.call('POST', '/photos', jpeg(), id);
      expect(res, time).toEqual({ status: 200, body: { id } });
    }
    await shop.boss.ok('/expenses', expense({ photoId: id }));
    const shown = await shop.owner.send('GET', `/api/docks/accounts/photos/${id}`);
    expect(shown.headers.get('content-type')).toBe('image/jpeg');
    expect(shown.headers.get('cache-control')).toBe('no-store');
    expect((await shown.arrayBuffer()).byteLength).toBeGreaterThan(100);

    const page = new Blob(['<script>'], { type: 'image/jpeg' });
    expect((await shop.boss.call('POST', '/photos', page)).status).toBe(400);
    const big = new Blob([testJpeg, new Uint8Array(70_000)], { type: 'image/jpeg' });
    expect((await shop.boss.call('POST', '/photos', big)).status).toBe(413);

    const other = await world.restaurant();
    expect((await other.boss.call('GET', `/photos/${id}`)).status).toBe(404);
    expect(await other.boss.refused('/expenses', expense({ photoId: id }))).toBe('no_photo');
    const cashier = await shop.till('cashier');
    expect((await cashier.call('GET', `/photos/${id}`)).status).toBe(403);
  });
});

describe('the month', () => {
  test('is bills less refunds less expenses, and tax is never income', async () => {
    const { boss } = await world.restaurant();
    fakes.billing.report.days = [
      {
        ...{ day: DAY, bills: 2, discountPaise: 0, serviceChargePaise: 0, totalPaise: 105_000 },
        ...{ taxablePaise: 100_000, cgstPaise: 2_500, sgstPaise: 2_500, vatPaise: 0 },
        roundOffPaise: 0,
        ...{ refundedPaise: 10_500, chargeOffPaise: 0 },
      },
    ];
    const none = { taxablePaise: 0, cgstPaise: 0, sgstPaise: 0, vatPaise: 0 };
    fakes.billing.report.taxes = [
      {
        regime: 'regular',
        taxClass: 'gst_5',
        billed: { ...none, taxablePaise: 100_000, cgstPaise: 2_500, sgstPaise: 2_500 },
        credited: { ...none, taxablePaise: 10_000, cgstPaise: 250, sgstPaise: 250 },
      },
    ];
    await boss.ok('/expenses', expense({ amountPaise: 20_000 }));
    const move = {
      ...{ moveId: randomUUID(), shiftId: randomUUID(), amountPaise: 3_000 },
      kind: 'paid',
      ...{ reason: 'Milk', staffId: null, at: NOON.toISOString(), day: DAY, isFinal: false },
    } as const;
    // Money put in the safe is still there.
    world.petty.push(move, { ...move, moveId: randomUUID(), kind: 'safe', amountPaise: 9_999 });
    world.purchases.push({
      ...{ purchaseId: randomUUID(), day: DAY, supplier: 'Sharma Stores' },
      ...{ billNumber: null, totalPaise: 30_000 },
    });
    for (const time of ['first', 'again']) {
      // Read live, so asking twice counts nothing twice.
      expect(await boss.get(month), time).toEqual({
        month: MONTH,
        income: { bills: 2, salesPaise: 100_000, refundsPaise: 10_000, taxPaise: 4_500 },
        expenses: [{ kind: 'rent', paise: 20_000 }],
        ...{ pettyPaise: 3_000, purchasesPaise: 30_000, spentPaise: 53_000, profitPaise: 37_000 },
      });
    }
    const list = await boss.get(expenses);
    expect(list.petty).toMatchObject([{ what: 'Milk', amountPaise: 3_000 }]);
    fakes.billing.report.days = [];
    fakes.billing.report.taxes = [];
  });

  test('alone: what the other docks know is missing, and nothing else', async () => {
    const shop = await world.restaurant();
    for (const id of OTHERS) {
      await world.setSwitch(shop.tenantId, id, { approved: false, enabled: false });
    }
    await shop.boss.ok('/expenses', expense());
    expect(await shop.boss.get(month)).toMatchObject({
      ...{ income: null, pettyPaise: null, purchasesPaise: null },
      ...{ spentPaise: 50_000, profitPaise: null },
    });
    expect(await shop.boss.get(expenses)).toMatchObject({ petty: null, purchases: null });
    expect(await shop.boss.get(`/files?month=${MONTH}`)).toMatchObject({ gst: 'no_billing' });
    const customerId = await shop.customer();
    await shop.boss.ok(`/customers/${customerId}/owed`, { amountPaise: 700, note: 'Notebook' });
    expect(await shop.owes(customerId)).toBe(700);
    expect(await shop.boss.refused(`/bills/${randomUUID()}/charge`, charge(customerId, 100))).toBe(
      'no_billing',
    );
  });
});

describe('customers who pay later', () => {
  test('a cashier puts a bill on an account up to the limit, and it is then settled', async () => {
    const shop = await world.restaurant();
    const till = await shop.till('cashier');
    const customerId = await shop.customer('Meera', 60_000);
    const billId = shop.bill(50_000);
    const id = randomUUID();
    expect((await till.get('/room')).customers).toEqual([
      { customerId, name: 'Meera', roomPaise: 60_000 },
    ]);
    for (const time of ['first', 'again']) {
      const { bill } = await till.ok(`/bills/${billId}/charge`, charge(customerId, 50_000), id);
      expect(bill, time).toMatchObject({
        duePaise: 0,
        on: [{ customerId, name: 'Meera', paise: 50_000 }],
      });
    }
    const again = charge(customerId, 50_000);
    expect(await till.refused(`/bills/${shop.bill(50_000)}/charge`, again, id)).toBe('id_used');
    expect(fakes.payments.bills.get(billId)?.onAccountPaise).toBe(50_000);
    expect(await shop.owes(customerId)).toBe(50_000);
    // Everything else is for a manager.
    for (const [method, path] of [
      ['GET', '/customers'],
      ['GET', month],
      ['POST', `/customers/${customerId}/paid`],
      ['POST', `/bills/${billId}/take-off`],
    ] as const) {
      expect((await till.call(method, path, method === 'POST' ? {} : undefined)).status).toBe(403);
    }
    const waiter = await shop.till('waiter');
    expect((await waiter.call('GET', '/room')).status).toBe(403);
  });

  test('above the limit it needs the PIN of a manager', async () => {
    const shop = await world.restaurant();
    const till = await shop.till('cashier');
    const customerId = await shop.customer('Meera', 10_000);
    const billId = shop.bill(10_001);
    const id = randomUUID();
    const path = `/bills/${billId}/charge`;
    expect(await till.refused(path, charge(customerId, 10_001), id)).toBe('needs_approval');
    expect(await shop.owes(customerId)).toBe(0);
    expect(fakes.payments.bills.get(billId)?.onAccountPaise).toBe(0);
    const approvalId = await shop.approve(till, id, 10_001);
    // It is for this bill and this amount only.
    expect(await till.refused(path, charge(customerId, 10_001, { approvalId }))).toBe(
      'needs_approval',
    );
    await till.ok(path, charge(customerId, 10_001, { approvalId }), id);
    const page = await shop.boss.get(`/customers/${customerId}`);
    expect(page.entries[0]).toMatchObject({ kind: 'bill', by: 'The cashier' });
    expect(page.entries[0].approvedBy).not.toBeNull();
  });

  test('two tills at once do not pass the limit together', async () => {
    const shop = await world.restaurant();
    const [one, two] = [await shop.till('cashier'), await shop.till('cashier')];
    const customerId = await shop.customer('Meera', 10_000);
    const answers = await Promise.all(
      [one, two].map((till) =>
        till.call('POST', `/bills/${shop.bill(6_000)}/charge`, charge(customerId, 6_000)),
      ),
    );
    expect(answers.map((a) => a.status).sort()).toEqual([200, 409]);
    expect(await shop.owes(customerId)).toBe(6_000);
  });

  test('payments come off, never more than is owed and never twice', async () => {
    const { boss, customer, owes } = await world.restaurant();
    const customerId = await customer();
    const at = `/customers/${customerId}`;
    const owed = { amountPaise: 30_000, note: 'From the notebook' };
    await boss.ok(`${at}/owed`, owed);
    const id = randomUUID();
    await boss.ok(`${at}/paid`, paid(10_000, 30_000), id);
    await boss.ok(`${at}/paid`, paid(10_000, 30_000), id);
    expect(await owes(customerId)).toBe(20_000);
    expect(await boss.refused(`${at}/paid`, paid(10_000, 30_000))).toBe('owes_changed');
    expect(await boss.refused(`${at}/paid`, paid(20_001, 20_000))).toBe('more_than_owed');
    await boss.ok(`/entries/${id}/take-back`, { reason: 'Wrong customer' });
    expect(await boss.refused(`/entries/${id}/take-back`, { reason: 'Again' })).toBe('taken_back');
    const page = await boss.get(at);
    expect(page.account.owesPaise).toBe(30_000);
    expect(
      page.entries.reduce((sum: number, e: { amountPaise: number }) => sum + e.amountPaise, 0),
    ).toBe(30_000);
    expect(page.entries.map((e: { kind: string }) => e.kind)).toEqual([
      ...['taken_back', 'paid', 'owed'],
    ]);
  });

  test('only cash is told to Payments, once, and goes out again when it is taken back', async () => {
    const { boss, customer } = await world.restaurant();
    const customerId = await customer();
    const at = `/customers/${customerId}`;
    const before = fakes.payments.otherCash.length;
    const told = () => fakes.payments.otherCash.slice(before);
    const owedId = randomUUID();
    await boss.ok(`${at}/owed`, { amountPaise: 30_000, note: 'From the notebook' }, owedId);
    await boss.ok(`${at}/paid`, paid(5_000, 30_000));
    expect(told()).toEqual([]);
    const [id, undoId] = [randomUUID(), randomUUID()];
    const cash = paid(10_000, 25_000, { paidBy: 'cash' });
    await boss.ok(`${at}/paid`, cash, id);
    await boss.ok(`${at}/paid`, cash, id);
    expect(told()).toEqual([10_000]);
    await boss.ok(`/entries/${id}/take-back`, { reason: 'Wrong sum' }, undoId);
    await boss.ok(`/entries/${id}/take-back`, { reason: 'Wrong sum' }, undoId);
    expect(told()).toEqual([10_000, -10_000]);
  });

  test('a bill that became less is owed less, once, also when the news comes twice', async () => {
    const shop = await world.restaurant();
    const customerId = await shop.customer();
    const billId = shop.bill(50_000);
    await shop.boss.ok(`/bills/${billId}/charge`, charge(customerId, 50_000));
    const inPayments = fakes.payments.bills.get(billId);
    if (inPayments === undefined) throw new Error('No bill');
    inPayments.totalPaise = 40_000;
    fakes.billing.setBill({ billId, refundedPaise: 10_000 });
    const eventId = randomUUID();
    await shop.hear(billId, eventId);
    await shop.hear(billId, eventId);
    expect(await shop.owes(customerId)).toBe(40_000);
    expect(inPayments.onAccountPaise).toBe(40_000);
    inPayments.isVoid = true;
    fakes.billing.setBill({ billId, isVoid: true });
    await shop.hear(billId);
    expect(await shop.owes(customerId)).toBe(0);
  });

  test('a manager takes a bill off again, and it is to pay once more', async () => {
    const shop = await world.restaurant();
    const customerId = await shop.customer();
    const billId = shop.bill(50_000);
    await shop.boss.ok(`/bills/${billId}/charge`, charge(customerId, 50_000));
    for (const time of ['first', 'again']) {
      const { bill } = await shop.boss.ok(`/bills/${billId}/take-off`, { customerId });
      expect(bill, time).toMatchObject({ duePaise: 50_000, on: [] });
    }
    await shop.boss.ok(`/bills/${billId}/charge`, charge(customerId, 50_000));
    await shop.boss.ok(`/customers/${customerId}/paid`, paid(50_000, 50_000));
    expect(await shop.boss.refused(`/bills/${billId}/take-off`, { customerId })).toBe('paid_since');
  });

  test('a deleted customer leaves no words behind, and what is owed stays', async () => {
    const { boss, customer } = await world.restaurant();
    const customerId = await customer('Meera');
    const note = 'Lunch for her sister Tara';
    await boss.ok(`/customers/${customerId}/owed`, { amountPaise: 500, note });
    expect((await boss.call('POST', `/api/customers/${customerId}/delete`)).status).toBe(200);
    const page = await boss.get(`/customers/${customerId}`);
    expect(page.account).toMatchObject({ name: null, owesPaise: 500 });
    expect(JSON.stringify(page)).not.toMatch(/Meera|Tara/);
    expect((await boss.get('/room')).customers).toEqual([]);
    await boss.ok(`/customers/${customerId}/paid`, paid(500, 500));
    expect((await boss.get('/customers')).accounts).toEqual([]);
  });
});

test('another restaurant sees none of it and can change none of it', async () => {
  const [mine, other] = [await world.restaurant(), await world.restaurant()];
  const customerId = await mine.customer();
  const { id } = await mine.boss.ok('/expenses', expense());
  const entryId = randomUUID();
  await mine.boss.ok(`/customers/${customerId}/owed`, { amountPaise: 900, note: 'Tea' }, entryId);
  expect((await other.boss.get(expenses)).expenses).toEqual([]);
  expect((await other.boss.get('/customers')).accounts).toEqual([]);
  expect((await other.boss.call('GET', `/customers/${customerId}`)).status).toBe(404);
  expect(await other.boss.refused(`/expenses/${id}/take-back`, { reason: 'x' })).toBe('not_found');
  expect(await other.boss.refused(`/entries/${entryId}/take-back`, { reason: 'x' })).toBe(
    'not_found',
  );
  expect(await other.boss.refused(`/customers/${customerId}/paid`, paid(900, 900))).toBe(
    'not_found',
  );
  expect(
    (await other.boss.call('POST', `/customers/${customerId}`, { limitPaise: 1 })).status,
  ).not.toBe(200);
  expect(await mine.owes(customerId)).toBe(900);
});

test('follows the rules of every dock: alone, with others and switched off', async () => {
  const shop = await world.restaurant();
  const problems = await runDockMatrix({
    dock: world.dock,
    controlDb: world.get().databases.control,
    dataDb: world.get().dataDb,
    tenantId: shop.tenantId,
    hasOpenItems: false,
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
      app.request('/api/docks/accounts/expenses', {
        method: 'POST',
        headers: { origin, 'content-type': 'application/json', 'x-record-id': recordId },
        body: JSON.stringify(expense()),
      }),
    probeRead: (app) => app.request(`/api/docks/accounts${expenses}`),
    readContains: async (res, recordId) => (await res.text()).includes(recordId),
  });
  expect(problems).toEqual([]);
});

test('switched off, what is owed stays readable and nothing is added', async () => {
  const shop = await world.restaurant();
  const customerId = await shop.customer();
  await shop.boss.ok(`/customers/${customerId}/owed`, { amountPaise: 900, note: 'Tea' });
  await world.setSwitch(shop.tenantId, 'accounts', { approved: true, enabled: false });
  expect((await shop.boss.call('POST', '/expenses', expense())).status).toBe(403);
  expect(
    (await shop.boss.call('POST', `/customers/${customerId}/paid`, paid(900, 900))).status,
  ).toBe(403);
  expect(await shop.owes(customerId)).toBe(900);
});

describe('the records', () => {
  test('cannot be rewritten, and are in the export', async () => {
    const shop = await world.restaurant();
    const customerId = await shop.customer();
    await shop.boss.ok(`/customers/${customerId}/owed`, { amountPaise: 900, note: 'Tea' });
    await shop.boss.ok('/expenses', expense());
    const session = { tenantId: shop.tenantId };
    const { dataDb } = world.get();
    type Tx = Parameters<Parameters<typeof dataDb.withTenant>[1]>[0];
    for (const change of [
      (tx: Tx) => tx.update(schema.entries).set({ amountPaise: 1 }),
      (tx: Tx) => tx.update(schema.entries).set({ note: 'Other' }),
      (tx: Tx) => tx.delete(schema.entries),
      (tx: Tx) => tx.delete(schema.customers),
      (tx: Tx) => tx.update(schema.expenses).set({ amountPaise: 1 }),
      (tx: Tx) => tx.delete(schema.expenses),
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

test('each outlet has its own expenses, and customers have one account', async () => {
  const shop = await world.restaurant();
  const there = await shop.second();
  const photoId = randomUUID();
  const jpeg = new Blob([testJpeg], { type: 'image/jpeg' });
  expect((await shop.boss.call('POST', '/photos', jpeg, photoId)).status).toBe(200);
  const first = (await shop.boss.ok('/expenses', expense({ photoId }))).id;
  const { manager } = there;
  const own = (await manager.ok('/expenses', expense({ amountPaise: 700 }))).id;

  const list = await manager.get(expenses);
  expect(list.expenses.map((e: { id: string }) => e.id)).toEqual([own]);
  expect((await manager.get(month)).spentPaise).toBe(700);
  expect(await manager.refused(`/expenses/${first}/take-back`, { reason: 'Mischief' })).toBe(
    'not_found',
  );
  expect((await manager.send('GET', `/api/docks/accounts/photos/${photoId}`)).status).toBe(404);
  // One GST registration covers all outlets, so its file is not theirs.
  expect((await manager.call('GET', '/files?month=2026-12')).status).toBe(403);

  const customer = await shop.customer();
  await shop.boss.ok(`/customers/${customer}/owed`, { amountPaise: 500, note: 'Lunch' });
  expect((await manager.get(`/customers/${customer}`)).account.owesPaise).toBe(500);
});
