import { randomUUID } from 'node:crypto';
import { discoverDockMigrationDirs } from '@flicker/db';
import { testDatabases, withClient } from '@flicker/db/testing';
import { billingDock } from '@flicker/dock-billing';
import { ordersDock } from '@flicker/dock-orders';
import { createPaymentsDock, type BillMoney, type GuestTable } from '@flicker/dock-payments';
import { qrDock } from '@flicker/dock-qr';
import { mountDocks } from '@flicker/dock-sdk';
import { standInDock } from '@flicker/dock-sdk/testing';
import { tablesDock } from '@flicker/dock-tables';
import { menuCalls } from '@flicker/schemas';
import { fakeMenu, sample } from '@flicker/schemas/testing';
import { withNotices, type VisitNotice } from '@flicker/station/live';
import { createDinerService } from '@flicker/station/public';
import { createTestRestaurants } from '@flicker/station/testing';
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';

/**
 * Guests pay their bill by UPI from their own phones (T-140), with the real Tables, Orders, QR
 * ordering, Billing and Payments. What a guest does never pays a bill.
 */
vi.setConfig({ testTimeout: 60_000 });

const cluster = testDatabases({ extraDataMigrationDirs: discoverDockMigrationDirs() });
const DOCKS = ['menu', 'orders', 'tables', 'qr', 'billing', 'payments'];
const UPI = 'made-up-cafe@okbank';
const clock = { now: new Date() };
let world: ReturnType<typeof createTestRestaurants>;

beforeAll(() => {
  world = createTestRestaurants(cluster);
  const diners = createDinerService({
    databases: world.databases,
    secret: 'unit-test-placeholder-only-value-not-real',
  });
  diners.mount(world.app, { openDocks: () => Promise.resolve(DOCKS) });
  const { calls } = fakeMenu();
  const menu = standInDock({ id: 'menu', number: 1, contract: menuCalls, calls });
  const payments = createPaymentsDock({ now: () => clock.now });
  mountDocks(world.app, [menu, ordersDock, tablesDock, qrDock, billingDock, payments], {
    controlDb: world.databases.control,
    dataDb: world.dataDb,
    resolveLockedDevice: world.staff.requireLockedDevice,
    resolveSession: world.staff.resolveTenantSession,
    diners,
  });
});
beforeEach(() => {
  clock.now = new Date();
});
afterAll(() => world.close());

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Answer = { status: number; body: any };

const dosa = (count: number) => ({
  ...{ lineId: randomUUID(), itemId: sample.dosa, variantId: null, choices: [], note: null },
  amount: { unit: 'piece', count },
});

async function restaurant({ upiId = UPI as string | null } = {}) {
  const place = await world.restaurant();
  await withClient(cluster.url('postgres', 'control'), async (c) => {
    for (const dock of DOCKS) {
      await c.query(
        `INSERT INTO tenant_docks (tenant_id, dock_id, approved, enabled) VALUES ($1, $2, true, true)`,
        [place.tenantId, dock],
      );
    }
    await c.query(
      `INSERT INTO tenant_legal (tenant_id, id, legal_name, address, gstin, fssai)
       VALUES ($1, $2, 'Made Up Foods', '1 Test Road, Jaipur 302001', NULL, '12345678901234')`,
      [place.tenantId, randomUUID()],
    );
  });
  const staffAt = async (role: 'manager' | 'waiter', name: string) => {
    const device = await place.till(role, name);
    const ask = async (method: string, path: string, body?: object, id?: string) => {
      const res = await device.send(method, `/api/docks${path}`, body, id);
      return { status: res.status, body: await res.json() } as Answer;
    };
    const ok = async (...asked: Parameters<typeof ask>) => {
      const { status, body } = await ask(...asked);
      expect(status, `${asked[1]} ${JSON.stringify(body)}`).toBeLessThan(300);
      return body;
    };
    const refused = async (path: string, body: object, id?: string) => {
      const answer = await ask('POST', path, body, id);
      expect(answer.status, JSON.stringify(answer.body)).toBe(409);
      return answer.body.refusal;
    };
    const claims = async () =>
      (await ok('GET', '/payments/claims')).claims as {
        id: string;
        billId: string;
        number: string | null;
        placeName: string;
        amountPaise: number;
      }[];
    const money = async (billId: string): Promise<BillMoney & { claims: { id: string }[] }> =>
      (await ok('GET', `/payments/bills/${billId}`)).bill;
    return { ask, ok, refused, claims, money, send: device.send };
  };
  const [till, waiter] = [await staffAt('manager', 'Till'), await staffAt('waiter', 'Phone')];
  const owner = async (path: string, body: object) => {
    const res = await place.owner.send('POST', `/api/docks${path}`, body);
    expect(res.status, path).toBeLessThan(300);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return (await res.json()) as any;
  };
  await owner('/billing/tax', {
    ...{ regime: 'unregistered', typedTaxClass: 'gst_5', roundToRupee: true },
    ...{ discountLimitPercent: 10, serviceCharge: null },
  });
  if (upiId !== null) await owner('/payments/settings', { upiId });

  /** A party at a table of its own. */
  const sitDown = async (name = `T-${randomUUID().slice(0, 6)}`) => {
    const tableId = randomUUID();
    await owner('/tables/tables', {
      id: randomUUID(),
      tables: [{ id: tableId, name, sectionId: null, seats: 4 }],
    });
    const { code } = (await owner('/qr/places/codes', { placeIds: [tableId] })).codes[0];
    const sittingId = randomUUID();
    await till.ok('POST', '/tables/sittings', { id: sittingId, tableIds: [tableId], guests: 2 });
    /** What a waiter takes: two dosas for Rs 240. */
    const order = async () => {
      const id = randomUUID();
      await waiter.ok('POST', '/orders/orders', {
        ...{ id, channel: 'dine_in', note: null, table: { tableId, sittingId } },
        ...{ lines: [dosa(2)], totalPaise: 24_000 },
      });
      return id;
    };
    return { tableId, sittingId, name, order, scan: () => scan(code as string) };
  };

  const scan = async (code: string) => {
    let cookie = '';
    const request = async (method: string, path: string, body?: object, id?: string) => {
      const res = await world.app.request(path, {
        method,
        headers: {
          ...{ origin: 'https://app.flicker.example.com', cookie },
          ...{ 'content-type': 'application/json', 'x-record-id': id ?? randomUUID() },
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      const set = res.headers.getSetCookie().map((h) => h.split(';')[0] ?? '');
      if (set.length > 0) cookie = set.join('; ');
      return { status: res.status, body: await res.json() } as Answer;
    };
    const { visitId } = (await request('POST', '/api/visits', { code })).body as {
      visitId: string;
    };
    const ask = (method: string, path: string, body?: object, id?: string) =>
      request(method, `/api/visits/${visitId}/docks/payments${path}`, body, id);
    const ok = async (...asked: Parameters<typeof ask>): Promise<GuestTable> => {
      const { status, body } = await ask(...asked);
      expect(status, `${asked[1]} ${JSON.stringify(body)}`).toBe(200);
      return body;
    };
    const table = () => ok('GET', '/table');
    const bill = async () => {
      const [only, ...others] = (await table()).bills;
      expect(others).toEqual([]);
      if (only === undefined) throw new Error('There is no bill');
      return only;
    };
    const wanted = (billId: string, amountPaise: number, more: object = {}) => ({
      ...{ billId, amountPaise, duePaise: amountPaise, shareIndex: null },
      ...more,
    });
    const refused = async (path: string, body: object, id?: string) => {
      const answer = await ask('POST', path, body, id);
      expect(answer.status, JSON.stringify(answer.body)).toBe(409);
      return answer.body.refusal.reason as string;
    };
    /** Goes to the UPI app. Whether they paid there, nobody here knows. */
    const pay = async (billId: string, paise: number, more: object = {}) => {
      const id = randomUUID();
      await ok('POST', '/claims', wanted(billId, paise, more), id);
      return id;
    };
    const qr = (path: string) => request('GET', `/api/visits/${visitId}/docks/qr${path}`);
    return { visitId, ask, ok, table, bill, wanted, refused, pay, qr };
  };

  const issue = async (orderIds: string[], more: object = {}) => {
    const what = { orderIds, lines: [], discount: null, serviceCharge: null, ...more };
    const seen = await till.ok('POST', '/billing/preview', { correctsBillId: null, ...what });
    const mine = await till.ok('POST', '/billing/numbers/mine', { known: null });
    const { bill } = await till.ok('POST', '/billing/bills', {
      ...{ id: randomUUID(), label: null, approvalId: null, corrects: null, ...what },
      number: {
        ...{ series: mine.series, financialYear: mine.financialYear, sequence: mine.last + 1 },
      },
      totalPaise: seen.totalPaise,
    });
    return bill as { billId: string; number: string; totalPaise: number };
  };

  /** A table with a bill of Rs 240, and two phones. */
  const billed = async (name?: string) => {
    const table = await sitDown(name);
    const orderId = await table.order();
    const bill = await issue([orderId]);
    return {
      ...table,
      orderId,
      billId: bill.billId,
      bill,
      phones: [await table.scan(), await table.scan()] as const,
    };
  };
  const confirm = (claimId: string, id: string = randomUUID(), more = false) =>
    till.ask('POST', `/payments/claims/${claimId}/confirm`, { more }, id);
  return { ...place, till, waiter, sitDown, billed, issue, confirm };
}

describe('what a guest sees', () => {
  test('the bill of their own table as it is, also when a waiter took the order', async () => {
    const shop = await restaurant();
    const table = await shop.sitDown('T4');
    const phone = await table.scan();
    expect(await phone.table()).toEqual({ upiId: UPI, bills: [] });
    expect((await phone.qr('/state')).body.paying).toBe(true);

    const bill = await shop.issue([await table.order(), await table.order()]);
    expect((await phone.table()).bills).toEqual([
      {
        ...{ billId: bill.billId, number: bill.number, seller: expect.any(String) },
        issuedAt: expect.any(String),
        lines: [expect.anything(), expect.anything()],
        ...{ subtotalPaise: 48_000, discountPaise: 0, serviceChargePaise: 0, chargeOffPaise: 0 },
        ...{ taxes: [], roundOffPaise: 0, payablePaise: 48_000, refundedPaise: 0 },
        ...{ paidPaise: 0, duePaise: 48_000, openPaise: 48_000, shares: [], claims: [] },
      },
    ]);
  });

  test('never the bill of another table or restaurant, and nothing after they left', async () => {
    const [shop, other] = [await restaurant(), await restaurant()];
    const [table, neighbours, strangers] = [
      await shop.billed(),
      await shop.billed(),
      await other.billed(),
    ];
    const [phone] = table.phones;
    for (const them of [neighbours, strangers]) {
      expect((await phone.table()).bills.map((b) => b.billId)).toEqual([table.billId]);
      const id = randomUUID();
      const body = phone.wanted(them.billId, 24_000);
      expect(await phone.refused('/claims', body, id)).toBe('not_found');
      // Nor can they touch what somebody else does.
      const theirs = await them.phones[0].pay(them.billId, 24_000);
      expect(await phone.refused(`/claims/${theirs}/stop`, {})).toBe('not_found');
      if (them === strangers) continue;
      const again = phone.wanted(table.billId, 24_000);
      expect(await phone.refused('/claims', again, theirs)).toBe('id_used');
    }
    // A person at the same table sees the same bill, but speaks only for themselves.
    const mine = await phone.pay(table.billId, 24_000);
    expect(await table.phones[1].refused(`/claims/${mine}/stop`, {})).toBe('not_found');
    await phone.ok('POST', `/claims/${mine}/stop`, {});

    // Staff of one restaurant neither see nor answer what guests of another do.
    const foreign = (await strangers.phones[0].bill()).claims[0]?.id;
    expect(foreign).toBeDefined();
    expect(await shop.till.claims()).toMatchObject([{ billId: neighbours.billId }]);
    const path = `/payments/claims/${foreign}`;
    expect((await shop.till.refused(`${path}/confirm`, { more: false })).reason).toBe('not_found');
    expect((await shop.till.refused(`${path}/answer`, { outcome: 'counted' })).reason).toBe(
      'not_found',
    );

    await shop.confirm(await phone.pay(table.billId, 24_000));
    await shop.till.ok('POST', `/tables/sittings/${table.sittingId}/free`, { unservedOk: true });
    const gone = await phone.ask('GET', '/table');
    expect([gone.status, gone.body.bills]).toEqual([expect.any(Number), undefined]);
    expect(gone.status).toBeGreaterThanOrEqual(400);
    // Whoever sits there next starts with nothing.
    expect((await (await table.scan()).table()).bills).toEqual([]);
  });

  test('without a UPI ID there is a bill and no way to pay it here', async () => {
    const shop = await restaurant({ upiId: null });
    const { billId, phones } = await shop.billed();
    expect(await phones[0].table()).toMatchObject({ upiId: null, bills: [{ billId }] });
    expect(await phones[0].refused('/claims', phones[0].wanted(billId, 24_000))).toBe('no_upi');
  });
});

describe('a guest pays by UPI', () => {
  test('nothing is paid until staff say so, and one tap is enough', async () => {
    const shop = await restaurant();
    const table = await shop.billed('T7');
    const { billId, phones, bill } = table;
    const [phone, friend] = phones;
    const claimId = await phone.pay(billId, 24_000);
    expect(await phone.bill()).toMatchObject({
      ...{ paidPaise: 0, duePaise: 24_000, openPaise: 0 },
      claims: [{ id: claimId, mine: true, state: 'paying', amountPaise: 24_000 }],
    });
    expect((await friend.bill()).claims).toMatchObject([{ mine: false, state: 'paying' }]);
    expect(await shop.till.money(billId)).toMatchObject({ paidPaise: 0, duePaise: 24_000 });
    // The waiter hears of it too, with the table and the sum to look for.
    expect(await shop.waiter.claims()).toEqual([
      {
        ...{ id: claimId, billId, number: null, placeName: 'T7', amountPaise: 24_000 },
        saidAt: expect.any(String),
      },
    ]);

    const taps = await Promise.all([shop.confirm(claimId), shop.confirm(claimId)]);
    expect(taps.map((t) => t.status)).toEqual([200, 200]);
    const money = await shop.till.money(billId);
    expect(money).toMatchObject({ paidPaise: 24_000, duePaise: 0, claims: [] });
    expect(money.payments).toMatchObject([{ method: 'upi', amountPaise: 24_000 }]);
    expect(await shop.till.claims()).toEqual([]);
    expect((await friend.bill()).claims).toMatchObject([{ state: 'received' }]);
    expect(bill.totalPaise).toBe(24_000);

    // A payment taken back was no payment: the guest's page does not go on saying that it came.
    const reason = { reason: 'Never came', approvalId: null };
    await shop.till.ok('POST', `/payments/payments/${money.payments[0]?.id}/reverse`, reason);
    expect(await phone.bill()).toMatchObject({ duePaise: 24_000, claims: [{ state: 'missing' }] });
  });

  test('staff do not see the money: the bill stays open, and the guest can pay again', async () => {
    const shop = await restaurant();
    const { billId, phones } = await shop.billed();
    const [phone, friend] = phones;
    const claimId = await phone.pay(billId, 24_000);
    const path = `/payments/claims/${claimId}`;
    const answer = { outcome: 'not_arrived' };
    await shop.waiter.ok('POST', `${path}/answer`, answer);
    await shop.waiter.ok('POST', `${path}/answer`, answer);
    expect((await shop.till.refused(`${path}/confirm`, { more: false })).reason).toBe(
      'claim_answered',
    );
    expect(await phone.bill()).toMatchObject({ openPaise: 24_000, claims: [{ state: 'missing' }] });
    expect((await friend.bill()).claims).toEqual([]);
    // There is no way for a guest to say that it is paid, and an old screen changes nothing.
    expect((await phone.ask('POST', `/claims/${claimId}/said`, {})).status).toBe(404);
    await phone.ok('POST', `/claims/${claimId}/stop`, {});
    expect(await phone.bill()).toMatchObject({ claims: [{ state: 'missing' }] });
    expect(await shop.till.claims()).toEqual([]);
    expect((await shop.confirm(await phone.pay(billId, 24_000))).status).toBe(200);
  });

  test('two phones: the second sees that the first is paying, for a while', async () => {
    const shop = await restaurant();
    const { billId, phones } = await shop.billed();
    const [phone, friend] = phones;
    const wanted = phone.wanted(billId, 24_000);
    const both = await Promise.all([
      phone.ask('POST', '/claims', wanted),
      friend.ask('POST', '/claims', wanted),
    ]);
    expect(both.map((a) => a.status).sort()).toEqual([200, 409]);
    const [first, second] = both[0]?.status === 200 ? [phone, friend] : [friend, phone];
    expect(await second.refused('/claims', wanted)).toBe('others_paying');
    expect((await second.bill()).claims).toMatchObject([{ state: 'paying', mine: false }]);

    // No answer for a while, so the table is not stuck. Staff are still asked about the first.
    clock.now = new Date(clock.now.getTime() + 6 * 60_000);
    expect(await second.bill()).toMatchObject({ openPaise: 24_000, claims: [] });
    const [late] = (await first.bill()).claims;
    expect(late).toMatchObject({ state: 'paying', mine: true });
    expect(await shop.till.claims()).toMatchObject([{ id: late?.id }]);
    expect((await shop.till.money(billId)).claims).toMatchObject([{ id: late?.id }]);
    await second.pay(billId, 24_000);

    // Both paid. Staff record the first, and the second only when they mean it. It can go back.
    const [one, two] = await shop.till.claims();
    expect((await shop.confirm(one?.id ?? '')).status).toBe(200);
    const path = `/payments/claims/${two?.id}/confirm`;
    expect(await shop.till.refused(path, { more: false })).toEqual({
      ...{ reason: 'claim_over', duePaise: 0 },
    });
    expect((await shop.confirm(two?.id ?? '', randomUUID(), true)).status).toBe(200);
    expect(await shop.till.money(billId)).toMatchObject({ paidPaise: 48_000, overPaise: 24_000 });
    const back = { method: 'upi', amountPaise: 24_000 };
    await shop.till.ok('POST', `/payments/bills/${billId}/returns`, back);
    expect(await shop.till.money(billId)).toMatchObject({ paidPaise: 24_000, overPaise: 0 });
  });

  test('staff took the same money already: it is counted once', async () => {
    const shop = await restaurant();
    const { billId, phones } = await shop.billed();
    const claimId = await phones[0].pay(billId, 24_000);
    await shop.till.ok('POST', '/payments/payments', {
      ...{ billId, method: 'upi', amountPaise: 24_000, duePaise: 24_000, more: false },
      ...{ tenderedPaise: null, reference: null, shareIndex: null },
    });
    expect((await shop.confirm(claimId)).body.refusal.reason).toBe('claim_over');
    await shop.till.ok('POST', `/payments/claims/${claimId}/answer`, { outcome: 'counted' });
    expect(await shop.till.money(billId)).toMatchObject({ paidPaise: 24_000, overPaise: 0 });
    expect((await phones[0].bill()).claims).toMatchObject([{ state: 'received' }]);
  });

  test('a part that staff wrote down already is asked about, though it still fits', async () => {
    const shop = await restaurant();
    const { billId, phones } = await shop.billed();
    const byHand = async (amountPaise: number, duePaise: number, method = 'upi') => {
      const id = randomUUID();
      await shop.till.ok(
        'POST',
        '/payments/payments',
        {
          ...{ billId, method, amountPaise, duePaise, more: false },
          ...{ tenderedPaise: null, reference: null, shareIndex: null },
        },
        id,
      );
      return id;
    };
    const asked = async () =>
      (await shop.till.money(billId)).claims.map((c) => (c as { maybeTaken?: boolean }).maybeTaken);

    // One from before the guest began, and one in cash, are other money.
    await byHand(5_000, 24_000);
    clock.now = new Date(clock.now.getTime() + 60_000);
    const first = await phones[0].pay(billId, 5_000, { duePaise: 19_000 });
    await byHand(5_000, 19_000, 'cash');
    expect(await asked()).toEqual([false]);
    // This one may be the guest's, and is not once it was taken back.
    const mistake = await byHand(5_000, 14_000);
    expect(await asked()).toEqual([true]);
    expect((await shop.confirm(first)).body.refusal.reason).toBe('claim_maybe_taken');
    expect(await shop.till.money(billId)).toMatchObject({ paidPaise: 15_000 });
    await shop.till.ok('POST', `/payments/payments/${mistake}/reverse`, {
      reason: 'Mistake',
      approvalId: null,
    });
    expect((await shop.confirm(first)).status).toBe(200);
    expect(await shop.till.money(billId)).toMatchObject({ paidPaise: 15_000, duePaise: 9_000 });

    // A friend pays as much. The payment of the first guest is not theirs, so nobody is asked.
    const second = await phones[1].pay(billId, 5_000, { duePaise: 9_000 });
    expect((await shop.confirm(second)).status).toBe(200);
    // And when it did come as well, it is recorded.
    const third = await phones[0].pay(billId, 2_000, { duePaise: 4_000 });
    await byHand(2_000, 4_000);
    expect((await shop.confirm(third)).body.refusal.reason).toBe('claim_maybe_taken');
    expect((await shop.confirm(third, randomUUID(), true)).status).toBe(200);
    expect(await shop.till.money(billId)).toMatchObject({ duePaise: 0, overPaise: 0 });
  });

  test('parts: of a split bill, or any amount, and never more than is to pay', async () => {
    const shop = await restaurant();
    const { billId, phones } = await shop.billed();
    const [phone, friend] = phones;
    await shop.till.ok('POST', `/billing/bills/${billId}/split`, {
      ...{ split: { kind: 'equal', people: 2 }, payablePaise: 24_000 },
    });
    const due = { duePaise: 24_000 };
    expect((await phone.bill()).shares).toEqual([
      { index: 0, paise: 12_000 },
      { index: 1, paise: 12_000 },
    ]);
    const wrong = phone.wanted(billId, 10_000, { ...due, shareIndex: 0 });
    expect(await phone.refused('/claims', wrong)).toBe('due_changed');
    await shop.confirm(await phone.pay(billId, 12_000, { ...due, shareIndex: 0 }));
    expect(await friend.bill()).toMatchObject({
      ...{ duePaise: 12_000, openPaise: 12_000, shares: [{ index: 1, paise: 12_000 }] },
    });
    const much = friend.wanted(billId, 12_001, { duePaise: 12_000 });
    expect(await friend.refused('/claims', much)).toBe('others_paying');
    await shop.confirm(await friend.pay(billId, 5_000, { duePaise: 12_000 }));
    expect(await shop.till.money(billId)).toMatchObject({ paidPaise: 17_000, duePaise: 7_000 });
  });

  test('a bill that changed since is not paid with the old amount, and what was paid counts', async () => {
    const shop = await restaurant();
    const { billId, orderId, phones, order } = await shop.billed();
    const [phone] = phones;
    const old = phone.wanted(billId, 24_000);
    const claimId = await phone.pay(billId, 24_000);
    // They eat more, and the bill is made again with both orders.
    const second = await order();
    const { bill: after } = await (async () => {
      const what = { orderIds: [orderId, second], lines: [], discount: null, serviceCharge: null };
      const corrects = { billId, reason: 'More dishes', approvalId: null };
      const seen = await shop.till.ok('POST', '/billing/preview', {
        ...what,
        correctsBillId: billId,
      });
      const mine = await shop.till.ok('POST', '/billing/numbers/mine', { known: null });
      return shop.till.ok('POST', '/billing/bills', {
        ...{ id: randomUUID(), ...what, label: null, approvalId: null, corrects },
        number: {
          ...{ series: mine.series, financialYear: mine.financialYear, sequence: mine.last + 1 },
        },
        totalPaise: seen.totalPaise,
      });
    })();
    expect(await phone.bill()).toMatchObject({
      ...{ billId: after.billId, duePaise: 48_000, openPaise: 24_000, claims: [{ id: claimId }] },
    });
    expect(await phone.refused('/claims', old)).toBe('not_found');
    const stale = { ...old, billId: after.billId };
    expect(await phone.refused('/claims', stale)).toBe('due_changed');
    expect((await shop.confirm(claimId)).status).toBe(200);
    expect(await shop.till.money(after.billId)).toMatchObject({
      ...{ paidPaise: 24_000, duePaise: 24_000 },
    });
  });

  test('a guest who did not pay after all says so, and staff are not asked any more', async () => {
    const shop = await restaurant();
    const { billId, phones } = await shop.billed();
    const [phone, friend] = phones;
    const claimId = await phone.pay(billId, 24_000);
    expect(await shop.till.claims()).toMatchObject([{ id: claimId }]);
    expect(await phone.refused('/claims', phone.wanted(billId, 24_000))).toBe('others_paying');
    await phone.ok('POST', `/claims/${claimId}/stop`, {});
    expect(await friend.bill()).toMatchObject({ openPaise: 24_000, claims: [] });
    expect(await shop.till.claims()).toEqual([]);
    expect((await shop.till.money(billId)).claims).toEqual([]);
  });

  test('a phone cannot make the till ring for ever', async () => {
    const shop = await restaurant();
    const { billId, phones } = await shop.billed();
    const [phone, friend] = phones;
    for (let i = 0; i < 20; i++) {
      await phone.ok('POST', `/claims/${await phone.pay(billId, 24_000)}/stop`, {});
    }
    expect(await phone.refused('/claims', phone.wanted(billId, 24_000))).toBe('too_many');
    await friend.pay(billId, 24_000);
  });

  test('a payment id that was used does not settle another guest’s claim', async () => {
    const shop = await restaurant();
    const { billId, phones } = await shop.billed();
    const due = { duePaise: 24_000 };
    const one = await phones[0].pay(billId, 12_000, due);
    const two = await phones[1].pay(billId, 12_000, due);
    const id = randomUUID();
    expect((await shop.confirm(one, id)).status).toBe(200);
    expect((await shop.confirm(two, id)).status).toBe(409);
    expect(await shop.till.money(billId)).toMatchObject({ paidPaise: 12_000 });
    expect(await shop.till.claims()).toMatchObject([{ id: two }]);
  });

  test('a locked till hears how many wait for a look, and nothing else', async () => {
    const [shop, other] = [await restaurant(), await restaurant()];
    const { billId, phones } = await shop.billed();
    const look = async ({ till }: typeof shop) => {
      const res = await till.send('GET', '/api/locked/device/payments/waiting');
      return [res.status, await res.json()];
    };
    expect((await shop.till.send('POST', '/api/staff-session/lock', {})).status).toBe(200);
    expect(await look(shop)).toEqual([200, { said: 0 }]);
    const claimId = await phones[0].pay(billId, 24_000);
    expect(await look(shop)).toEqual([200, { said: 1 }]);
    expect(await look(other)).toEqual([200, { said: 0 }]);
    expect((await shop.till.ask('GET', '/payments/claims')).status).toBe(401);
    await shop.waiter.ok('POST', `/payments/claims/${claimId}/confirm`, { more: false });
    expect(await look(shop)).toEqual([200, { said: 0 }]);
  });

  test('only the phones of that table are told', async () => {
    const shop = await restaurant();
    const [table, neighbours] = [await shop.billed(), await shop.billed()];
    const told = new Set<string>();
    const claimId = await table.phones[0].pay(table.billId, 24_000);
    await withNotices(
      () => shop.confirm(claimId),
      () => undefined,
      {
        publishVisit: (notices: readonly VisitNotice[]) => {
          for (const { visitId } of notices) told.add(visitId);
        },
      },
    );
    expect(told).toEqual(new Set(table.phones.map((p) => p.visitId)));
    expect(told.has(neighbours.phones[0].visitId)).toBe(false);
  });
});
