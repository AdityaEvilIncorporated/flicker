import { randomUUID } from 'node:crypto';
import { discoverDockMigrationDirs } from '@flicker/db';
import { testDatabases, withClient } from '@flicker/db/testing';
import { accountsConsumer, accountsDock } from '@flicker/dock-accounts';
import { billingDock } from '@flicker/dock-billing';
import { paymentsConsumer, paymentsDock } from '@flicker/dock-payments';
import { mountDocks } from '@flicker/dock-sdk';
import { shiftsDock } from '@flicker/dock-shifts';
import { createLogger } from '@flicker/station';
import { mountCustomers } from '@flicker/station/customers';
import { gstinCheckDigit } from '@flicker/station/legal/check';
import { createTestRestaurants } from '@flicker/station/testing';
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { createApiEvents } from './events';

/** The real Billing, Payments, Shifts and Accounts together (T-129). */
vi.setConfig({ testTimeout: 60_000 });

const cluster = testDatabases({ extraDataMigrationDirs: discoverDockMigrationDirs() });
const docks = [billingDock, paymentsDock, shiftsDock, accountsDock];
let world: ReturnType<typeof createTestRestaurants>;
let events: ReturnType<typeof createApiEvents>;
const tenants: string[] = [];

beforeAll(() => {
  world = createTestRestaurants(cluster);
  const { control } = world.databases;
  mountDocks(world.app, docks, {
    controlDb: control,
    dataDb: world.dataDb,
    resolveSession: world.staff.resolveTenantSession,
  });
  mountCustomers(world.app, world);
  const nobody = () => undefined;
  events = createApiEvents({
    databases: {
      control,
      data: world.dataDb,
      jobs: { withoutTenant: async () => tenants.map((id) => ({ id })) } as never,
    },
    docks,
    consumers: [paymentsConsumer, accountsConsumer],
    live: {
      ...{ publish: nobody, publishVisit: nobody, publishPublic: nobody },
      recheckVisits: nobody as never,
    },
    logger: createLogger({ write: nobody }),
    sweepMs: 50,
  });
  events.start();
});
afterAll(async () => {
  await events.stop();
  await world.close();
});

const gstin = (start: string) => start + gstinCheckDigit(start);
const BUYER = {
  // What somebody types must stay text in the file for Tally.
  name: 'Blue & Door <"Private"> Limited',
  address: '4 Lake Road, Jaipur 302004',
  gstin: gstin('08ABCDE1234F1Z'),
};
const today = new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 10);
const month = today.slice(0, 7);

async function restaurant() {
  const place = await world.restaurant();
  const { tenantId } = place;
  tenants.push(tenantId);
  const control = (text: string, values: unknown[]) =>
    withClient(cluster.url('postgres', 'control'), (c) => c.query(text, values));
  for (const { manifest } of docks) {
    await control(
      'INSERT INTO tenant_docks (tenant_id, dock_id, approved, enabled) VALUES ($1, $2, true, true)',
      [tenantId, manifest.id],
    );
  }
  await control(
    `INSERT INTO tenant_legal (tenant_id, id, legal_name, address, gstin, fssai)
     VALUES ($1, $2, 'Made Up Foods', '1 Test Road, Jaipur 302001', $3, '12345678901234')`,
    [tenantId, randomUUID(), gstin('08FGHIJ5678K1Z')],
  );
  const till = await place.till('manager');
  const call = async (path: string, body?: object, id: string = randomUUID()) => {
    const to = path.startsWith('/api/') ? path : `/api/docks/${path}`;
    const res = await till.send(body === undefined ? 'GET' : 'POST', to, body, id);
    const text = await res.text();
    expect(res.status, `${path} ${text}`).toBeLessThan(300);
    return text;
  };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const ask = async (...to: Parameters<typeof call>) => JSON.parse(await call(...to)) as any;
  const rules = {
    ...{ regime: 'regular', typedTaxClass: 'gst_5', roundToRupee: true },
    ...{ discountLimitPercent: 100, serviceCharge: null },
  };
  const scheme = async (regime: 'regular' | 'composition') => {
    const res = await place.owner.send('POST', '/api/docks/billing/tax', { ...rules, regime });
    expect(res.status).toBe(200);
  };
  await scheme('regular');
  const { series, financialYear, last } = await ask('billing/numbers/mine', { known: null });
  let sequence: number = last;
  const sell = async (lines: readonly [string, number, string][], buyer: object | null = null) => {
    const what = {
      lines: lines.map(([name, unitPaise, taxClass]) => ({
        ...{ name, unitPaise, taxClass, amount: { unit: 'piece', count: 1 } },
      })),
    };
    const { totalPaise } = await ask('billing/preview', { ...what, correctsBillId: null });
    const id = randomUUID();
    const made = {
      ...{ id, ...what, buyer, totalPaise, approvalId: null, corrects: null },
      number: { series, financialYear, sequence: ++sequence },
    };
    const { bill } = await ask('billing/bills', made, id);
    return bill as { billId: string; number: string; totalPaise: number };
  };
  const customer = async (name: string, limitPaise: number) => {
    const id = randomUUID();
    await ask('/api/customers', { id, name }, id);
    await ask(`accounts/customers/${id}`, { limitPaise });
    return id;
  };
  const owes = async (id: string): Promise<number> =>
    (await ask(`accounts/customers/${id}`)).account.owesPaise;
  const pay = (billId: string, amountPaise: number, duePaise: number) =>
    ask('payments/payments', {
      ...{ billId, amountPaise, duePaise, method: 'cash', more: amountPaise < duePaise },
      ...{ tenderedPaise: null, reference: null, shareIndex: null },
    });
  return { place, tenantId, control, till, scheme, call, ask, sell, customer, owes, pay };
}

test('a bill is paid in part, the rest goes on an account, and a refund comes off the account first', async () => {
  const shop = await restaurant();
  const meera = await shop.customer('Meera', 200_000);
  const { billId, totalPaise } = await shop.sell([['Thali', 100_000, 'gst_5']]);
  expect(totalPaise).toBe(105_000);
  await shop.pay(billId, 45_000, 105_000);
  await shop.ask(`accounts/bills/${billId}/charge`, {
    ...{ customerId: meera, amountPaise: 60_000, duePaise: 60_000, approvalId: null },
  });
  expect((await shop.ask(`accounts/bills/${billId}`)).bill).toMatchObject({ duePaise: 0 });
  expect(await shop.owes(meera)).toBe(60_000);

  await shop.ask(`billing/bills/${billId}/refunds`, { amountPaise: 21_000, reason: 'Cold food' });
  await expect.poll(() => shop.owes(meera), { timeout: 15_000 }).toBe(39_000);
  // No money moved, so none is to give back.
  expect((await shop.ask(`accounts/bills/${billId}`)).bill).toMatchObject({
    duePaise: 0,
    on: [{ customerId: meera, paise: 39_000 }],
  });

  const figures = await shop.ask(`accounts/month?month=${month}`);
  expect(figures.income).toMatchObject({ bills: 1, salesPaise: 100_000, taxPaise: 4_000 });
  // 21,000 with its tax of 1,000, which was not income either.
  expect(figures.income.refundsPaise).toBe(20_000);
  expect(figures.profitPaise).toBe(80_000);

  // Once Accounts stops for a missed payment, customers can still pay, and nothing new begins.
  await shop.control(
    `UPDATE tenant_docks SET trial_ends_at = now() - interval '1 day'
     WHERE tenant_id = $1 AND dock_id = 'accounts'`,
    [shop.tenantId],
  );
  const expense = { day: `${month}-01`, kind: 'rent', amountPaise: 1, paidBy: 'bank' };
  const refused = await shop.till.send(...(['POST', '/api/docks/accounts/expenses'] as const), {
    ...expense,
    note: null,
    photoId: null,
  });
  expect(refused.status).toBe(403);
  await shop.ask(`accounts/customers/${meera}/paid`, {
    ...{ amountPaise: 39_000, owesPaise: 39_000, paidBy: 'upi', note: null },
  });
  expect(await shop.owes(meera)).toBe(0);
});

test('petty cash from Shifts counts once, and not when it is taken back there', async () => {
  const shop = await restaurant();
  const shiftId = randomUUID();
  const moveId = randomUUID();
  const milk = { kind: 'paid', amountPaise: 12_000, reason: 'Milk', approvalId: null };
  await shop.ask('shifts/shifts', { openingPaise: 50_000 }, shiftId);
  const move = () => shop.ask(`shifts/shifts/${shiftId}/moves`, milk, moveId);
  await move();
  await move();
  const spent = async () => (await shop.ask(`accounts/month?month=${month}`)).pettyPaise;
  expect(await spent()).toBe(12_000);
  expect((await shop.ask(`accounts/expenses?month=${month}`)).petty).toHaveLength(1);
});

test('cash paid on an account is in the drawer where it was typed, and leaves that one again', async () => {
  const shop = await restaurant();
  const office = await shop.place.till('manager', 'Office');
  const shiftId = randomUUID();
  await shop.ask('shifts/shifts', { openingPaise: 50_000 }, shiftId);
  const drawer = async () => (await shop.ask('shifts/now')).shift.sums.expectedPaise;
  const customerId = await shop.customer('Made Up Guest', 100_000);
  const at = `accounts/customers/${customerId}`;
  await shop.ask(`${at}/owed`, { amountPaise: 40_000, note: 'From the notebook' });
  const paid = (amountPaise: number, owesPaise: number, paidBy: string) => ({
    ...{ amountPaise, owesPaise, paidBy, note: null },
  });
  await shop.ask(`${at}/paid`, paid(10_000, 40_000, 'upi'));
  expect(await drawer()).toBe(50_000);
  const entryId = randomUUID();
  const cash = paid(12_000, 30_000, 'cash');
  await shop.ask(`${at}/paid`, cash, entryId);
  await shop.ask(`${at}/paid`, cash, entryId);
  expect(await drawer()).toBe(62_000);
  // It is no payment, so no sum of sales has it.
  expect(JSON.stringify(await shop.ask(`payments/day?day=${today}`))).not.toContain('12000');

  const undone = await office.send(
    ...(['POST', `/api/docks/accounts/entries/${entryId}/take-back`] as const),
    ...([{ reason: 'Wrong sum' }, randomUUID()] as const),
  );
  expect(undone.status).toBe(200);
  expect(await drawer()).toBe(50_000);
  expect((await shop.ask('shifts/now')).holders).toEqual([]);
  expect(await shop.owes(customerId)).toBe(30_000);
});

test('without Payments a customer still pays in cash, and a mistake made then moves no drawer later', async () => {
  const shop = await restaurant();
  const payments = (enabled: boolean) =>
    shop.control('UPDATE tenant_docks SET enabled = $2 WHERE tenant_id = $1 AND dock_id = $3', [
      ...[shop.tenantId, enabled, 'payments'],
    ]);
  await shop.ask('shifts/shifts', { openingPaise: 50_000 });
  const customerId = await shop.customer('Made Up Guest', 100_000);
  const at = `accounts/customers/${customerId}`;
  await shop.ask(`${at}/owed`, { amountPaise: 40_000, note: 'From the notebook' });
  const entryId = randomUUID();
  const cash = { amountPaise: 10_000, owesPaise: 40_000, paidBy: 'cash', note: null };
  await payments(false);
  await shop.ask(`${at}/paid`, cash, entryId);
  expect(await shop.owes(customerId)).toBe(30_000);
  await payments(true);
  await shop.ask(`accounts/entries/${entryId}/take-back`, { reason: 'Wrong sum' });
  expect(await shop.owes(customerId)).toBe(40_000);
  const now = await shop.ask('shifts/now');
  expect([now.shift.sums.expectedPaise, now.holders]).toEqual([50_000, []]);
});

const paise = (rupees: number) => Math.round(rupees * 100);
type Item = { txval: number; camt: number; samt: number };
const sum = (all: readonly Item[]) => ({
  taxable: all.reduce((n, i) => n + paise(i.txval), 0),
  cgst: all.reduce((n, i) => n + paise(i.camt), 0),
  sgst: all.reduce((n, i) => n + paise(i.samt), 0),
});

test('the GSTR-1 and Tally files come to what the bills themselves say', async () => {
  const shop = await restaurant();
  const other = await restaurant();
  await other.sell([['Dosa', 77_700, 'gst_5']]);
  const business = await shop.sell(
    [
      ['Thali', 33_333, 'gst_5'],
      ['Cake', 20_010, 'gst_18'],
    ],
    BUYER,
  );
  const guest = await shop.sell([
    ['Thali', 12_345, 'gst_5'],
    ['Beer', 25_000, 'vat_2000'],
    ['Milk', 4_000, 'exempt'],
  ]);
  const voided = await shop.sell([['Thali', 9_900, 'gst_5']]);
  await shop.ask(`billing/bills/${voided.billId}/void`, { reason: 'Wrong table' });
  await shop.ask(`billing/bills/${business.billId}/refunds`, {
    ...{ amountPaise: 5_000, reason: 'Cold food' },
  });
  await shop.ask(`billing/bills/${guest.billId}/refunds`, {
    ...{ amountPaise: 3_000, reason: 'Cold food' },
  });
  await shop.ask('accounts/expenses', {
    ...{ day: `${month}-01`, kind: 'repairs', amountPaise: 45_000, paidBy: 'bank' },
    ...{ note: 'Fridge ]]> & <b>door</b>', photoId: null },
  });

  const page = await shop.ask(`accounts/files?month=${month}`);
  expect(page).toMatchObject({ gst: 'ready', sums: { businessBills: 1, otherBills: 1 } });

  const gst = await shop.ask('accounts/files/gst', { month });
  expect(gst).toMatchObject({
    gstin: gstin('08FGHIJ5678K1Z'),
    fp: month.split('-').reverse().join(''),
  });
  const inv = gst.b2b[0].inv[0];
  expect(gst.b2b).toHaveLength(1);
  expect(gst.b2b[0].ctin).toBe(BUYER.gstin);
  expect(inv).toMatchObject({ inum: business.number, val: business.totalPaise / 100, pos: '08' });
  // By hand: 333.33 at 5% and 200.10 at 18%.
  expect(inv.itms.map((i: { itm_det: object }) => i.itm_det)).toEqual([
    { rt: 5, txval: 333.33, camt: 8.33, samt: 8.33, csamt: 0 },
    { rt: 18, txval: 200.1, camt: 18.01, samt: 18.01, csamt: 0 },
  ]);
  const note = gst.cdnr[0].nt[0];
  expect(note).toMatchObject({ ntty: 'C', val: 50 });

  const items = (one: { itms: { itm_det: Item }[] }) => one.itms.map((i) => i.itm_det);
  const all = sum([...items(inv), ...gst.b2cs]);
  const less = sum(items(note));
  expect(all.cgst - less.cgst).toBe(page.sums.cgstPaise);
  expect(all.sgst - less.sgst).toBe(page.sums.sgstPaise);
  // What is exempt is in the page's sum and in a table of its own. Liquor is outside GST.
  const nil = gst.nil.inv.reduce((n: number, i: { expt_amt: number }) => n + paise(i.expt_amt), 0);
  expect(all.taxable - less.taxable + nil).toBe(page.sums.taxablePaise);
  expect(page.sums.outsidePaise).toBeGreaterThan(0);
  const hsn = sum([...gst.hsn.hsn_b2b, ...gst.hsn.hsn_b2c]);
  expect(hsn.cgst).toBe(page.sums.cgstPaise);
  expect(hsn.taxable).toBe(page.sums.taxablePaise);
  expect(gst.doc_issue.doc_det).toMatchObject([
    { doc_num: 1, docs: [{ from: business.number, totnum: 3, cancel: 1, net_issue: 2 }] },
    { doc_num: 5, docs: [{ totnum: 2, cancel: 0, net_issue: 2 }] },
  ]);
  // The same as the month says, which reads other sums of Billing.
  const { income } = await shop.ask(`accounts/month?month=${month}`);
  const vat = income.taxPaise - page.sums.cgstPaise - page.sums.sgstPaise;
  expect(vat).toBeGreaterThan(0);

  const xml = await shop.call('accounts/files/tally', { month, part: 'vouchers' });
  const ledgers = await shop.call('accounts/files/tally', { month, part: 'ledgers' });
  for (const file of [xml, ledgers]) {
    expect(file).not.toContain('<b>');
    expect(file).not.toMatch(/&(?!(amp|lt|gt|quot|apos);)/);
  }
  expect(xml).toContain('Fridge ]]&gt; &amp; &lt;b&gt;door&lt;/b&gt;');
  expect(ledgers).toContain('Blue &amp; Door &lt;&quot;Private&quot;&gt; Limited');
  const vouchers = xml.split('<VOUCHER ').slice(1);
  const amounts = (v: string) =>
    [...v.matchAll(/<AMOUNT>(-?[\d.]+)<\/AMOUNT>/g)].map((m) => paise(Number(m[1])));
  for (const voucher of vouchers) expect(amounts(voucher).reduce((a, b) => a + b, 0)).toBe(0);
  const total = (type: string) =>
    vouchers
      .filter((v) => v.includes(`VCHTYPE="${type}"`))
      .reduce((n, v) => n + Math.abs(amounts(v)[0] ?? 0), 0);
  expect(total('Sales')).toBe(business.totalPaise + guest.totalPaise);
  expect(total('Credit Note')).toBe(8_000);
  expect(total('Payment')).toBe(45_000);
  // Every ledger that a voucher names is in the other file, but Cash, which Tally has.
  const named = new Set([...xml.matchAll(/<LEDGERNAME>(.*?)<\/LEDGERNAME>/g)].map((m) => m[1]));
  for (const name of named) if (name !== 'Cash') expect(ledgers).toContain(`NAME="${name}"`);
  // The same file again is the same vouchers, so that Tally changes them and adds none.
  expect(await shop.call('accounts/files/tally', { month, part: 'vouchers' })).toBe(xml);
});

test('under the composition scheme there is no GSTR-1, also for a buyer with a GSTIN', async () => {
  const shop = await restaurant();
  await shop.scheme('composition');
  const before = await shop.sell([['Thali', 20_000, 'gst_5']], BUYER);
  await shop.sell([['Thali', 7_000, 'gst_5']]);
  await shop.ask(`billing/bills/${before.billId}/refunds`, { amountPaise: 1_000, reason: 'Cold' });
  const page = () => shop.ask(`accounts/files?month=${month}`);
  expect(await page()).toMatchObject({ gst: 'not_registered', sums: null });
  const refused = await shop.till.send('POST', '/api/docks/accounts/files/gst', { month });
  expect(refused.status).toBe(409);

  // The same month goes on under regular GST. Only that part is in the file.
  await shop.scheme('regular');
  const after = await shop.sell([['Thali', 10_000, 'gst_5']], BUYER);
  expect(await page()).toMatchObject({
    gst: 'ready',
    sums: { businessBills: 1, otherBills: 0, creditNotes: 0, leftOut: 2, taxablePaise: 10_000 },
  });
  const gst = await shop.ask('accounts/files/gst', { month });
  expect(gst.b2b[0].inv.map((i: { inum: string }) => i.inum)).toEqual([after.number]);
  expect(gst.cdnr).toBeUndefined();
  expect(gst.b2cs).toBeUndefined();
  expect(gst.nil).toBeUndefined();
  expect(sum(gst.hsn.hsn_b2b)).toEqual({ taxable: 10_000, cgst: 250, sgst: 250 });
  // Tally takes every sale.
  const xml = await shop.call('accounts/files/tally', { month, part: 'vouchers' });
  expect(xml).toContain(before.number);
  expect(xml).toContain(after.number);
});
