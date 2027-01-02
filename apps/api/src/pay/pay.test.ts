import { createHmac, randomUUID } from 'node:crypto';
import { openDatabase, type Database } from '@flicker/db';
import { testDatabases, withClient } from '@flicker/db/testing';
import { createLogger } from '@flicker/station';
import {
  computeTotpStep,
  createTestEmailAdapter,
  decodeBase32,
  generateTotpCode,
} from '@flicker/station/auth';
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { addDays, addMonths, dayInIndia } from '../admin/billing';
import { startApi, type RunningApi } from '../start';
import type { Payment, PayService } from './razorpay';
import { createPayDesk } from './service';
import { Bank, newId } from './stand-in';

vi.setConfig({ testTimeout: 30_000 });

const cluster = testDatabases();
const ORIGIN = 'https://app.flicker.example.com';
const mail = createTestEmailAdapter();
const lines: string[] = [];
const logger = createLogger({ write: (line) => void lines.push(line) });
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const PRICE = 499_00;
/** Always later than the clock of the database, which dates some rows by itself. */
const today = addDays(dayInIndia(Date.now()), 1);
const NOON = Date.parse(`${today}T12:00:00+05:30`);
let clock = NOON;

let bank = new Bank(() => clock);
/** The API keeps one service for good, and each test has a new one behind it. */
const door = new Proxy({} as PayService, {
  get(_, key: keyof PayService) {
    const found = bank[key];
    return typeof found === 'function' ? found.bind(bank) : found;
  },
});

let api: RunningApi;
let jobs: Database;
const newDesk = (allowTestKeys = true) =>
  createPayDesk({
    jobs,
    allowTestKeys,
    service: bank,
    mail,
    name: 'Flicker',
    live: { publish: () => undefined },
    logger,
    now: () => clock,
  });

class Browser {
  readonly jar = new Map<string, string>();
  readonly ip = `10.2.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`;
  async send(method: string, path: string, body?: object, id: string = randomUUID()) {
    const res = await fetch(`http://127.0.0.1:${api.port}/api/${path}`, {
      method,
      headers: {
        origin: ORIGIN,
        cookie: [...this.jar].map(([k, v]) => `${k}=${v}`).join('; '),
        'cf-connecting-ip': this.ip,
        ...(method !== 'GET' ? { 'x-record-id': id } : {}),
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    for (const header of res.headers.getSetCookie()) {
      const [, name = '', value = ''] = /^([^=]+)=([^;]*)/.exec(header) ?? [];
      if (value === '' || /max-age=0/i.test(header)) this.jar.delete(name);
      else this.jar.set(name, value);
    }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return { status: res.status, body: (await res.json()) as any };
  }
  async ok(method: string, path: string, body?: object, id?: string) {
    const res = await this.send(method, path, body, id);
    expect(res.status, `${method} ${path}: ${JSON.stringify(res.body)}`).toBeLessThan(300);
    return res.body;
  }
  async refused(method: string, path: string, body: object | undefined, code: string) {
    const res = await this.send(method, path, body);
    expect([path, res.body.error?.code]).toEqual([path, code]);
  }
}

const sql = (text: string, values: unknown[] = []) =>
  withClient(cluster.url('postgres', 'control'), async (c) => (await c.query(text, values)).rows);
/** With the triggers off, because the database dates prices and agreements itself. */
const inThePast = (text: string, values: unknown[]) =>
  withClient(cluster.url('postgres', 'control'), async (c) => {
    await c.query(`SET session_replication_role = replica`);
    await c.query(text, values);
  });

async function signIn(email: string): Promise<Browser> {
  const browser = new Browser();
  await browser.ok('POST', 'auth/email-otp/send', { email });
  const otp = await vi.waitFor(() => {
    const code = /\b(\d{6})\b/.exec(mail.lastFor(email)?.text ?? '')?.[1];
    if (code === undefined) throw new Error('No code yet');
    return code;
  });
  await browser.ok('POST', 'auth/email-otp/verify', { email, otp });
  return browser;
}

async function member(level: 'superadmin' | 'admin', mayRecord = false) {
  const id = randomUUID();
  const email = `${id}@example.com`;
  await sql(
    `INSERT INTO auth_users (id, email, email_verified, name, account_kind) VALUES ($1, $2, true, 'Team', 'admin')`,
    [id, email],
  );
  await sql(`INSERT INTO admin_members (user_id, level, may_record_payments) VALUES ($1, $2, $3)`, [
    id,
    level,
    mayRecord,
  ]);
  const browser = await signIn(email);
  const { totpURI } = await browser.ok('POST', 'auth/two-factor/setup');
  const secret = decodeBase32(new URL(totpURI).searchParams.get('secret') ?? '');
  await browser.ok('POST', 'auth/two-factor/confirm', {
    code: generateTotpCode(secret, computeTotpStep(Date.now())),
  });
  return { id, browser };
}
let boss: Awaited<ReturnType<typeof member>>;
/** The ways to pay on a new server. */
let fresh: object;

const setPrice = (id: string, since: string, paise: number, time = '10:00') =>
  inThePast(
    `INSERT INTO tenant_prices (tenant_id, id, dock_id, kind, price_paise, set_by, created_at)
     VALUES ($1, $2, 'menu', 'paid', $3, $4, $5)`,
    [id, randomUUID(), paise, boss.id, `${since}T${time}:00+05:30`],
  );
const sayYes = (id: string, since: string, time = '10:30') =>
  inThePast(
    `INSERT INTO tenant_agreements (tenant_id, id, accepted_by, accepted_email, price_id, features,
       month_paise, after_trials_paise, terms_version, privacy_version, legal_id, created_at,
       setup_id)
     SELECT $1, gen_random_uuid(), gen_random_uuid(), 'owner@example.com', p.id, '[]', 0, 0, 1, 1,
            gen_random_uuid(), $2,
            (SELECT s.id FROM tenant_setup_prices s WHERE s.tenant_id = $1 LIMIT 1)
       FROM tenant_prices p WHERE p.tenant_id = $1 ORDER BY p.created_at DESC, p.id DESC LIMIT 1`,
    [id, `${since}T${time}:00+05:30`],
  );

/** An active restaurant that pays 499 a month from a day on. */
async function restaurant(
  since: string,
  { phone = '90000 12345', setup = 0 }: { phone?: string | null; setup?: number } = {},
) {
  const [id, userId] = [randomUUID(), randomUUID()];
  const email = `owner-${userId}@example.com`;
  await sql(`INSERT INTO tenants (id, name, city, status) VALUES ($1, 'Cafe', 'Pune', 'active')`, [
    id,
  ]);
  await sql(
    `INSERT INTO auth_users (id, email, email_verified, name) VALUES ($1, $2, true, 'Owner')`,
    [userId, email],
  );
  await sql(`INSERT INTO tenant_members (tenant_id, user_id) VALUES ($1, $2)`, [id, userId]);
  await sql(
    `INSERT INTO signup_requests (tenant_id, contact_name, contact_email, contact_phone, dock_ids, state)
     VALUES ($1, 'Asha', $2, $3, '{menu}', 'approved')`,
    [id, email, phone],
  );
  await setPrice(id, since, PRICE);
  if (setup > 0) {
    // Days before the clock of the database, or a new one would not be the newest.
    await inThePast(
      `INSERT INTO tenant_setup_prices (tenant_id, id, price_paise, set_by, created_at)
       VALUES ($1, $2, $3, $4, $5)`,
      [id, randomUUID(), setup, boss.id, `${addDays(since, -3)}T10:00:00+05:30`],
    );
  }
  await sayYes(id, since);
  const desk = newDesk();
  let owner: Browser | undefined;
  return {
    id,
    desk,
    async owner() {
      if (owner === undefined) {
        owner = await signIn(email);
        await owner.ok('POST', 'auth/select-tenant', { tenantId: id });
      }
      return owner;
    },
    work: () => desk.work(id),
    view: () => desk.view(id),
    entries: () =>
      sql(
        `SELECT id, amount_paise::int AS paise, setup_paise::int AS setup, reference, corrects,
                period_from::text AS from, period_to::text AS to, recorded_by
           FROM tenant_payments WHERE tenant_id = $1 ORDER BY created_at`,
        [id],
      ),
    orders: () => sql(`SELECT * FROM pay_orders WHERE tenant_id = $1 ORDER BY created_at`, [id]),
    approvals: () =>
      sql(`SELECT * FROM pay_approvals WHERE tenant_id = $1 ORDER BY created_at`, [id]),
    told: () =>
      mail.outbox.filter((m) => m.to === email && !/code/i.test(m.subject)).map((m) => m.subject),
    byHand: (from: string, to: string, over: object = {}) =>
      boss.browser.ok('POST', `admin/restaurants/${id}/payments`, {
        amountPaise: PRICE,
        paidOn: dayInIndia(Date.now()),
        reference: randomUUID(),
        from,
        to,
        ...over,
      }),
    /** Pays what is open now, on the payment page. */
    async payOnce() {
      const { now } = await desk.view(id);
      const order = await desk.startOnce(id, randomUUID(), now?.paise ?? 0);
      const paymentId = bank.pay(order.orderId);
      return { ...order, paymentId, answer: await desk.check(id, order.id) };
    },
    /** Approves autopay with a card, and pays what is open with it. */
    async approve(method: 'card' | 'upi' = 'card', tokenId = bank.token_()) {
      const { now, maxPaise, confirmPaise } = await desk.view(id);
      const order = await desk.startApproval(id, randomUUID(), method, {
        paise: now?.paise ?? confirmPaise,
        maxPaise: maxPaise ?? 0,
      });
      bank.pay(order.orderId, { tokenId });
      await desk.check(id, order.id);
      await desk.work(id);
      return { ...order, tokenId };
    },
  };
}
type Restaurant = Awaited<ReturnType<typeof restaurant>>;
const at = (day: string, time: string) => Date.parse(`${day}T${time}:00+05:30`);
/** Works through some days, four times a day, as the job does. */
async function live(r: Restaurant, days: number, each?: (day: string) => unknown) {
  const from = dayInIndia(clock);
  for (let i = 0; i < days; i += 1) {
    const day = addDays(from, i);
    for (const time of ['09:30', '13:00', '17:00', '20:30']) {
      if (at(day, time) < clock) continue;
      clock = at(day, time);
      await r.work();
    }
    await each?.(day);
  }
}
/** A restaurant with autopay whose first month is paid. The next one begins on `next`. */
async function onAutopay(method: 'card' | 'upi' = 'card') {
  const r = await restaurant(today);
  const { tokenId } = await r.approve(method);
  expect((await r.approvals())[0]).toMatchObject({ status: 'active', token_id: tokenId });
  expect(await r.entries()).toHaveLength(1);
  return { ...r, tokenId, next: addMonths(today, 1) };
}

const message = (payload: object, secret = 'made-up') => {
  const body = JSON.stringify({ event: 'any', payload });
  return fetch(`http://127.0.0.1:${api.port}/api/pay/messages`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-razorpay-signature': createHmac('sha256', secret).update(body).digest('hex'),
    },
    body,
  });
};
const settings = (over: object = {}) =>
  boss.browser.ok('POST', 'admin/pay/settings', {
    cardAutopay: true,
    upiAutopay: true,
    oneTime: true,
    realCharges: false,
    ...over,
  });

beforeAll(async () => {
  api = await startApi({
    urls: {
      control: cluster.url('flicker_app', 'control'),
      data: cluster.url('flicker_app', 'data'),
      auth: cluster.url('flicker_auth', 'control'),
      admin: cluster.url('flicker_admin', 'control'),
      jobs: cluster.url('flicker_jobs', 'control'),
    },
    secret: 'unit-test-placeholder-only-value-not-real',
    baseUrl: ORIGIN,
    allowedOrigins: [ORIGIN],
    emailAdapter: mail,
    logger,
    port: 0,
    docks: [],
    dues: { everyMs: DAY },
    pay: { service: door, allowTestKeys: true, everyMs: DAY, now: () => clock },
  });
  jobs = openDatabase(cluster.url('flicker_jobs', 'control'));
  boss = await member('superadmin');
  fresh = (await boss.browser.ok('GET', 'admin/pay')).settings;
  await settings();
}, 60_000);
afterAll(async () => {
  await Promise.allSettled([api?.stop(), jobs?.close()]);
});
beforeEach(() => {
  clock = NOON;
  bank = new Bank(() => clock);
});

describe('paying once', () => {
  test('counts for the month that is due, once, however often it is heard of', async () => {
    const r = await restaurant(today);
    expect(await r.view()).toMatchObject({
      now: { paise: PRICE, period: { from: today } },
      then: { paise: PRICE, on: addMonths(today, 1) },
    });
    const { id, paymentId, orderId, answer } = await r.payOnce();
    expect(answer).toMatchObject({ status: 'paid', counted: true });
    for (let i = 0; i < 2; i += 1) {
      await r.desk.check(r.id, id);
      const res = await message({ payment: { entity: { id: paymentId, order_id: orderId } } });
      expect(res.status).toBe(200);
      await r.work();
    }
    expect(await r.entries()).toMatchObject([
      { id, paise: PRICE, reference: paymentId, from: today, recorded_by: null },
    ]);
    expect(r.told()).toEqual(['Flicker: Receipt for ₹499']);
    // The next month begins in a month: nothing to pay until shortly before.
    expect((await r.view()).now).toBeNull();
    clock += 25 * DAY;
    expect((await r.view()).now).toMatchObject({ period: { from: addMonths(today, 1) } });
  });

  test('the same request twice is one order, and another amount is refused', async () => {
    const r = await restaurant(today);
    const id = randomUUID();
    const [a, b] = await Promise.all([
      r.desk.startOnce(r.id, id, PRICE),
      newDesk().startOnce(r.id, id, PRICE),
    ]);
    expect(a.orderId).toBe(b.orderId);
    await expect(r.desk.startOnce(r.id, id, 100_00)).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(r.desk.startOnce(r.id, randomUUID(), 100_00)).rejects.toMatchObject({
      code: 'CHANGED_MEANWHILE',
    });
    expect(await r.orders()).toHaveLength(1);
  });

  test('a payment of another amount or currency does not count, and one on hold is taken', async () => {
    const r = await restaurant(today);
    const order = await r.desk.startOnce(r.id, randomUUID(), PRICE);
    bank.pay(order.orderId, { amountPaise: 100 });
    bank.pay(order.orderId, { inRupees: false });
    bank.pay(order.orderId, { status: 'failed', failure: 'card_declined' });
    expect(await r.desk.check(r.id, order.id)).toMatchObject({
      status: 'open',
      failure: 'card_declined',
    });
    expect(await r.entries()).toEqual([]);
    bank.pay(order.orderId, { status: 'authorized' });
    expect((await r.desk.check(r.id, order.id)).status).toBe('paid');
    expect(bank.order(order.orderId).tries.at(-1)?.status).toBe('captured');
  });

  test('without any message it is asked for again, also after the service was away', async () => {
    const r = await restaurant(today);
    const order = await r.desk.startOnce(r.id, randomUUID(), PRICE);
    bank.pay(order.orderId);
    bank.down = true;
    expect((await r.desk.check(r.id, order.id)).status).toBe('open');
    clock += 3 * MINUTE;
    await r.work();
    expect(await r.entries()).toEqual([]);
    bank.down = false;
    clock += HOUR;
    expect(await r.desk.whoHasWork()).toContain(r.id);
    await r.work();
    expect(await r.entries()).toHaveLength(1);
  });

  test('a message that comes after we gave up still counts', async () => {
    const r = await restaurant(today);
    const order = await r.desk.startOnce(r.id, randomUUID(), PRICE);
    await live(r, 7);
    expect((await r.orders())[0]).toMatchObject({ status: 'open', check_at: null });
    bank.pay(order.orderId);
    expect((await message({ order: { entity: { id: order.orderId } } })).status).toBe(200);
    await vi.waitFor(async () => expect(await r.entries()).toHaveLength(1));
  });

  test('what was recorded by hand meanwhile stands, and the money can go back', async () => {
    const r = await restaurant(today);
    const order = await r.desk.startOnce(r.id, randomUUID(), PRICE);
    await r.byHand(today, addDays(addMonths(today, 1), -1));
    bank.pay(order.orderId);
    expect(await r.desk.check(r.id, order.id)).toMatchObject({ status: 'paid', counted: false });
    await r.work();
    expect(await r.entries()).toMatchObject([{ recorded_by: boss.id }]);
    expect(r.told()).toEqual(['Flicker: You paid twice']);
    const mine = async () =>
      (await boss.browser.ok('GET', 'admin/pay')).paidTwice.filter(
        (p: { id: string }) => p.id === order.id,
      );
    expect(await mine()).toMatchObject([{ paise: PRICE, restaurantId: r.id }]);
    await boss.browser.ok('POST', `admin/restaurants/${r.id}/pay/${order.id}/refund`, {
      part: 'all',
      paise: PRICE,
      reason: 'Paid twice',
    });
    clock += MINUTE;
    await r.work();
    expect([...bank.refunds.values()]).toMatchObject([{ paise: PRICE }]);
    expect(await mine()).toEqual([]);
    expect(await r.entries()).toHaveLength(1);
  });

  test('money that went back at the service before we looked pays for nothing', async () => {
    const r = await restaurant(today, { setup: 5_000_00 });
    const { now: due } = await r.desk.view(r.id);
    const order = await r.desk.startOnce(r.id, randomUUID(), due?.paise ?? 0);
    bank.pay(order.orderId, { status: 'refunded' });
    expect(await r.desk.check(r.id, order.id)).toMatchObject({ status: 'paid', counted: false });
    clock += MINUTE;
    await r.work();
    expect(await r.entries()).toEqual([]);
    expect((await r.view()).now).toMatchObject({ paise: due?.paise });
    // Nothing is left to send back, and nobody paid twice.
    expect(bank.refunds.size).toBe(0);
    expect(r.told()).toEqual([]);
    const { paidTwice } = await boss.browser.ok('GET', 'admin/pay');
    expect(paidTwice.map((p: { id: string }) => p.id)).not.toContain(order.id);
    const again = await boss.browser.send(
      'POST',
      `admin/restaurants/${r.id}/pay/${order.id}/refund`,
      { part: 'all', paise: order.amountPaise, reason: 'Once more' },
    );
    expect(again.body.error.code).toBe('CHANGED_MEANWHILE');
  });

  test('two payments for the same month: the second does not count', async () => {
    const r = await restaurant(today);
    const orders = [
      await r.desk.startOnce(r.id, randomUUID(), PRICE),
      await r.desk.startOnce(r.id, randomUUID(), PRICE),
    ];
    for (const o of orders) bank.pay(o.orderId);
    const desks = [newDesk(), newDesk()];
    const answers = await Promise.all(orders.map((o, i) => desks[i]?.check(r.id, o.id)));
    expect(answers.map((a) => a?.counted).sort()).toEqual([false, true]);
    expect(await r.entries()).toHaveLength(1);
  });

  test('a setup cost is paid with the first month', async () => {
    const r = await restaurant(today, { setup: 5_000_00 });
    expect((await r.view()).now).toMatchObject({ paise: PRICE + 5_000_00, setupPaise: 5_000_00 });
    await r.payOnce();
    expect(await r.entries()).toMatchObject([{ paise: PRICE + 5_000_00, setup: 5_000_00 }]);
    expect((await r.view()).now).toBeNull();
  });
});

describe('approving autopay', () => {
  test('pays what is due, and keeps only the end of the card number', async () => {
    const r = await restaurant(today);
    const { orderId } = await r.approve();
    expect(bank.order(orderId).approval).toEqual({ method: 'card', maxPaise: 700_00 });
    expect(bank.customers).toEqual([{ phone: '+919000012345' }]);
    expect(await r.view()).toMatchObject({
      now: null,
      autopay: { method: 'card', last4: '1111', network: 'Visa', maxPaise: 700_00, tooLow: false },
      next: { paise: PRICE, on: addMonths(today, 1) },
    });
    expect(await r.entries()).toHaveLength(1);
  });

  test('when nothing is due, one rupee confirms the card and goes back by itself', async () => {
    const r = await restaurant(today);
    await r.payOnce();
    const { orderId } = await r.approve();
    expect(bank.order(orderId).amountPaise).toBe(100);
    clock += MINUTE;
    await r.work();
    expect([...bank.refunds.values()]).toMatchObject([{ paise: 100 }]);
    expect(await r.entries()).toHaveLength(1);
    expect((await r.view()).payments).toHaveLength(1);
    expect(r.told()).toEqual(['Flicker: Receipt for ₹499']);
  });

  test('a new card takes the place of the old one, which is deleted', async () => {
    const r = await onAutopay();
    const { tokenId } = await r.approve('card', bank.token_('confirmed', '2222'));
    clock += MINUTE;
    await r.work();
    expect(await r.approvals()).toMatchObject([
      { status: 'ended', ended_by: 'replaced' },
      { status: 'active', token_id: tokenId, last4: '2222' },
    ]);
    expect(bank.gone).toEqual([r.tokenId]);
  });

  test('the same card again, with the id it had, is not deleted', async () => {
    const r = await onAutopay();
    await r.approve('card', r.tokenId);
    clock += MINUTE;
    await r.work();
    expect((await r.approvals()).map((a) => a.status)).toEqual(['ended', 'active']);
    expect(bank.gone).toEqual([]);
  });

  test('a card that another restaurant of the owner uses is not deleted either', async () => {
    const [a, b] = [await onAutopay(), await restaurant(today)];
    await b.approve('card', a.tokenId);
    await a.desk.stopAutopay(a.id);
    expect((await a.approvals())[0]?.status).toBe('ended');
    expect(bank.gone).toEqual([]);
    expect((await b.approvals())[0]?.status).toBe('active');
  });

  test('the payment counts although its token comes later', async () => {
    const r = await restaurant(today);
    const order = await r.desk.startApproval(r.id, randomUUID(), 'card', {
      paise: PRICE,
      maxPaise: 700_00,
    });
    const paymentId = bank.pay(order.orderId);
    await r.desk.check(r.id, order.id);
    await r.work();
    expect(await r.entries()).toHaveLength(1);
    expect((await r.approvals())[0]?.status).toBe('asked');
    const { tries } = bank.order(order.orderId);
    const tokenId = bank.token_();
    tries.splice(0, 1, { ...tries[0], id: paymentId, tokenId } as Payment);
    clock += 10 * MINUTE;
    await r.work();
    expect((await r.approvals())[0]).toMatchObject({ status: 'active', token_id: tokenId });
  });

  test('a bank that says no leaves the payment and no autopay', async () => {
    const r = await restaurant(today);
    await r.approve('card', bank.token_('rejected'));
    expect((await r.approvals())[0]?.status).toBe('failed');
    expect(await r.entries()).toHaveLength(1);
    expect(await r.view()).toMatchObject({ autopay: null, approval: { refused: true } });
  });

  test('why the bank said no is kept, and both sides see that there is no autopay', async () => {
    const r = await restaurant(today);
    await r.byHand(today, addDays(today, 29));
    const tokenId = bank.token_('rejected');
    const found = bank.tokens.get(tokenId);
    if (found) bank.tokens.set(tokenId, { ...found, failure: 'mandate_not_supported' });
    const { id } = await r.approve('card', tokenId);
    expect((await r.orders())[0]).toMatchObject({
      status: 'paid',
      failure: 'mandate_not_supported',
    });
    expect((await r.view()).approval).toEqual({ id, refused: true });
    const seen = () => boss.browser.ok('GET', `admin/restaurants/${r.id}/pay`);
    expect((await seen()).unapproved).toMatchObject({
      refused: true,
      reason: 'mandate_not_supported',
    });
    // The next card works, so neither says it any more.
    await r.approve();
    expect(await r.view()).toMatchObject({ autopay: { last4: '1111' }, approval: null });
    expect((await seen()).unapproved).toBeNull();
  });

  test('needs a phone number, from signup or typed now', async () => {
    const r = await restaurant(today, { phone: null });
    expect((await r.view()).askPhone).toBe(true);
    const seen = { paise: PRICE, maxPaise: 700_00 };
    await expect(r.desk.startApproval(r.id, randomUUID(), 'card', seen)).rejects.toMatchObject({
      code: 'VALIDATION_FAILED',
    });
    expect(bank.customers).toEqual([]);
    const owner = await r.owner();
    await owner.refused(
      'POST',
      'pay/autopay',
      { method: 'card', ...seen, phone: '12' },
      'VALIDATION_FAILED',
    );
    await owner.ok('POST', 'pay/autopay', { method: 'card', ...seen, phone: '098765 43210' });
    expect((await r.approvals())[0]?.phone).toBe('+919876543210');
  });
});

describe('the monthly charge', () => {
  test('is announced at least 38 hours before, taken once on its day, and told', async () => {
    const r = await onAutopay();
    const charged: string[] = [];
    await live(r, 40, (day) => {
      if (bank.charges.length > charged.length) charged.push(day);
    });
    expect(charged).toEqual([r.next]);
    expect(bank.charges[0]).toMatchObject({
      amountPaise: PRICE,
      phone: '+919000012345',
      tokenId: r.tokenId,
      method: 'card',
    });
    const order = (await r.orders())[1];
    expect(order).toMatchObject({ kind: 'monthly', status: 'paid', counted: true });
    const notice = bank.order(order?.provider_id).notice?.chargeAt.getTime() ?? 0;
    expect(notice - at(addDays(r.next, -2), '09:30')).toBeGreaterThanOrEqual(38 * HOUR);
    expect((await r.entries()).map((e) => e.from)).toEqual([today, r.next]);
    const told = r.told();
    expect(told).toHaveLength(3);
    expect(told[1]).toMatch(/^Flicker: ₹499 on /);
    expect(told[2]).toBe('Flicker: Receipt for ₹499');
  });

  test('late in the evening the notice still leaves the bank its time', async () => {
    const r = await onAutopay();
    clock = at(addDays(r.next, -2), '20:45');
    await r.work();
    const order = (await r.orders())[1];
    expect(order?.status).toBe('waiting');
    expect(order?.charge_at.getTime() - clock).toBeGreaterThanOrEqual(38 * HOUR);
  });

  test('an answer that got lost never leads to a second charge', async () => {
    const r = await onAutopay();
    bank.loseAnswer = true;
    bank.onCharge = 'created';
    clock = at(addDays(r.next, -2), '10:00');
    await r.work();
    clock = at(r.next, '11:00');
    await r.work();
    expect((await r.orders())[1]?.status).toBe('charging');
    await expect(r.desk.startOnce(r.id, randomUUID(), PRICE)).rejects.toMatchObject({
      code: 'PAYMENT_PENDING',
    });
    // Another process, as after a restart.
    clock += 2 * HOUR;
    await newDesk().work(r.id);
    expect((await r.orders())[1]?.status).toBe('charging');
    const { tries } = bank.order((await r.orders())[1]?.provider_id);
    tries.splice(0, 1, { ...tries[0], status: 'captured' } as Payment);
    clock += DAY;
    await r.work();
    expect(bank.charges).toHaveLength(1);
    expect(await r.entries()).toHaveLength(2);
  });

  test('is tried three times, three days apart, and then no more', async () => {
    const r = await onAutopay();
    bank.onCharge = 'failed';
    const days: string[] = [];
    await live(r, 60, (day) => {
      if (bank.charges.length > days.length) days.push(day);
    });
    expect(days).toEqual([r.next, addDays(r.next, 3), addDays(r.next, 6)]);
    expect(await r.entries()).toHaveLength(1);
    expect(r.told().filter((t) => t.includes('could not be taken'))).toHaveLength(3);
    expect((await r.view()).failed).toMatchObject({ reason: 'insufficient_funds', tries: [] });
    // As the job that looks for dues notes it. It has its own tests.
    await sql(
      `INSERT INTO tenant_dues (tenant_id, due_from) VALUES ($1, $2)
       ON CONFLICT (tenant_id) DO UPDATE SET due_from = $2`,
      [r.id, r.next],
    );
    const { failed } = await boss.browser.ok('GET', 'admin/pay');
    expect(failed.filter((f: { restaurantId: string }) => f.restaurantId === r.id)).toMatchObject([
      { paise: PRICE, reason: 'insufficient_funds' },
    ]);
    // The owner pays for both months by hand, and autopay goes on.
    bank.onCharge = 'captured';
    const { now } = await r.view();
    expect(now).toMatchObject({ paise: 2 * PRICE, period: { from: r.next, months: 2 } });
  });

  test('an earlier try that went through late stops the next one', async () => {
    const r = await onAutopay();
    bank.onCharge = 'failed';
    await live(r, 33);
    const first = (await r.orders()).find((o) => o.status === 'failed');
    expect(bank.charges).toHaveLength(1);
    expect((await r.view()).failed?.tries).toEqual([addDays(r.next, 3), addDays(r.next, 6)]);
    bank.pay(first?.provider_id);
    bank.onCharge = 'captured';
    await live(r, 10);
    expect(bank.charges).toHaveLength(1);
    expect(await r.entries()).toHaveLength(2);
  });

  test('is not taken when the month was paid by hand after the notice', async () => {
    const r = await onAutopay();
    clock = at(addDays(r.next, -1), '12:00');
    await r.work();
    expect((await r.orders())[1]?.status).toBe('waiting');
    await r.byHand(r.next, addDays(addMonths(today, 2), -1));
    await live(r, 5);
    expect(bank.charges).toEqual([]);
    expect((await r.orders())[1]?.status).toBe('cancelled');
  });

  test('is not taken after the owner turned autopay off, or the restaurant was stopped', async () => {
    const [off, stopped] = [await onAutopay(), await onAutopay()];
    clock = at(addDays(off.next, -1), '12:00');
    for (const r of [off, stopped]) await r.work();
    await off.desk.stopAutopay(off.id);
    expect(bank.gone).toEqual([off.tokenId]);
    await sql(`UPDATE tenants SET status = 'suspended' WHERE id = $1`, [stopped.id]);
    const then = clock;
    for (const r of [off, stopped]) {
      clock = then;
      await live(r, 5);
      expect((await r.orders())[1]?.status).toBe('cancelled');
    }
    expect(bank.charges).toEqual([]);
    expect((await off.view()).autopay).toBeNull();
  });

  test('is not taken a second time after the money went back', async () => {
    const r = await onAutopay();
    bank.onCharge = 'created';
    await live(r, 33, (day) => {
      const charge = bank.charges[0];
      if (day === r.next && charge) bank.pay(charge.orderId, { status: 'refunded' });
    });
    expect(await r.orders()).toMatchObject([{}, { status: 'paid', counted: false }]);
    await live(r, 10);
    expect(bank.charges).toHaveLength(1);
    expect(await r.entries()).toHaveLength(1);
    // So the owner pays it, and is not told that autopay will.
    expect(await r.view()).toMatchObject({ now: { paise: PRICE }, next: null });
  });

  test('leaves a setup cost above its limit to the owner, who can pay it with autopay on', async () => {
    const r = await restaurant(today, { setup: 5_000_00 });
    await r.approve();
    bank.charges = [];
    await inThePast(
      `INSERT INTO tenant_setup_prices (tenant_id, id, price_paise, set_by, created_at)
       VALUES ($1, $2, $3, $4, $5)`,
      [r.id, randomUUID(), 9_000_00, boss.id, `${today}T10:40:00+05:30`],
    );
    await inThePast(
      `INSERT INTO tenant_agreements (tenant_id, id, accepted_by, accepted_email, price_id, features,
         month_paise, after_trials_paise, terms_version, privacy_version, legal_id, created_at, setup_id)
       SELECT $1, gen_random_uuid(), gen_random_uuid(), 'owner@example.com', p.id, '[]', 0, 0, 1, 1,
              gen_random_uuid(), $2,
              (SELECT s.id FROM tenant_setup_prices s WHERE s.tenant_id = $1
                ORDER BY s.created_at DESC LIMIT 1)
         FROM tenant_prices p WHERE p.tenant_id = $1 LIMIT 1`,
      [r.id, `${today}T10:50:00+05:30`],
    );
    expect((await r.view()).now).toMatchObject({ period: null, paise: 4_000_00 });
    expect((await r.payOnce()).answer).toMatchObject({ status: 'paid', counted: true });
    expect((await r.view()).now).toBeNull();
    await live(r, 33);
    expect(bank.charges.map((c) => c.amountPaise)).toEqual([PRICE]);
  });

  test('is not taken when the bank has ended the approval, and the owner is told', async () => {
    const r = await onAutopay();
    clock = at(addDays(r.next, -1), '12:00');
    await r.work();
    bank.tokens.set(r.tokenId, { status: 'cancelled', last4: null, network: null });
    await live(r, 5);
    expect(bank.charges).toEqual([]);
    expect((await r.approvals())[0]).toMatchObject({ status: 'ended', ended_by: 'bank' });
    const { ended } = await boss.browser.ok('GET', 'admin/pay');
    expect(ended.map((e: { restaurantId: string }) => e.restaurantId)).toContain(r.id);
    expect(r.told()).toContain('Flicker: Autopay is off');
  });

  test('takes a lower price at once and never more than was approved', async () => {
    const [low, high] = [await onAutopay(), await onAutopay()];
    clock = at(addDays(low.next, -1), '12:00');
    await low.work();
    await setPrice(low.id, today, 300_00, '11:00');
    await sayYes(low.id, today, '11:30');
    await live(low, 6);
    expect(bank.charges.map((c) => c.amountPaise)).toEqual([300_00]);
    bank.charges = [];
    clock = NOON;
    await setPrice(high.id, today, 800_00, '11:00');
    await sayYes(high.id, today, '11:30');
    expect((await high.view()).autopay).toMatchObject({ tooLow: true, maxPaise: 700_00 });
    await live(high, 40);
    expect(bank.charges).toEqual([]);
  });

  test('can be tried within days: a month recorded by hand is made shorter after the approval', async () => {
    const r = await restaurant(today);
    await r.byHand(today, addDays(today, 29));
    await r.approve();
    // One rupee confirmed the card and went back.
    expect((await r.orders())[0]).toMatchObject({ amount_paise: '100', counted: false });
    const [entry] = await r.entries();
    // Until tomorrow, so that the charge is announced at once and not only a day later.
    await r.byHand(today, addDays(today, 1), { corrects: entry?.id, note: 'Autopay test' });
    await r.work();
    expect((await r.orders())[1]).toMatchObject({ kind: 'monthly', status: 'waiting' });
    await live(r, 4);
    expect(bank.charges.map((c) => c.amountPaise)).toEqual([PRICE]);
    expect((await r.entries()).at(-1)).toMatchObject({ paise: PRICE, from: addDays(today, 2) });
  });

  test('a notice that the service refuses is a failed try, and nothing is charged for it', async () => {
    const r = await onAutopay();
    bank.refuseNotice = true;
    clock = at(addDays(r.next, -2), '10:00');
    await r.work();
    expect((await r.orders())[1]).toMatchObject({ status: 'failed', provider_id: null });
    await live(r, 2);
    expect(bank.charges).toEqual([]);
  });

  test('waits without an email as long as the service is away', async () => {
    const r = await onAutopay();
    clock = at(addDays(r.next, -2), '10:00');
    bank.down = true;
    await r.work();
    expect(r.told()).toHaveLength(1);
    bank.down = false;
    await live(r, 5);
    expect(bank.charges).toHaveLength(1);
    expect(await r.entries()).toHaveLength(2);
  });

  test('a UPI approval that was turned off is asked for until the bank has ended it', async () => {
    const r = await onAutopay('upi');
    await r.desk.stopAutopay(r.id);
    expect((await r.approvals())[0]?.status).toBe('ending');
    expect((await r.view()).autopay).toBeNull();
    bank.tokens.set(r.tokenId, { status: 'cancelled', last4: null, network: null });
    clock += 2 * HOUR;
    await r.work();
    expect((await r.approvals())[0]?.status).toBe('ended');
  });
});

describe('money back', () => {
  const ask = (r: Restaurant, order: string, body: object) =>
    boss.browser.send('POST', `admin/restaurants/${r.id}/pay/${order}/refund`, {
      part: 'all',
      paise: PRICE,
      reason: 'Closed that month',
      ...body,
    });

  test('goes once, and the month is open again', async () => {
    const r = await restaurant(today);
    const { id, paymentId } = await r.payOnce();
    expect((await ask(r, id, { paise: 100_00 })).body.error.code).toBe('CHANGED_MEANWHILE');
    expect((await ask(r, id, {})).status).toBeLessThan(300);
    expect((await ask(r, id, {})).body.error.code).toBe('CHANGED_MEANWHILE');
    clock += MINUTE;
    await r.work();
    await r.work();
    expect([...bank.refunds.values()]).toMatchObject([{ paise: PRICE }]);
    expect(await r.entries()).toMatchObject([
      { id, paise: PRICE },
      { corrects: id, paise: 0, reference: paymentId, recorded_by: boss.id },
    ]);
    expect((await r.view()).now).toMatchObject({ paise: PRICE });
    expect(r.told()).toContain('Flicker: Refund of ₹499');
  });

  test('of the setup leaves the days paid, and the setup is not due again', async () => {
    const r = await restaurant(today, { setup: 5_000_00 });
    const { id } = await r.payOnce();
    expect((await ask(r, id, { part: 'setup', paise: 5_000_00 })).status).toBeLessThan(300);
    clock += MINUTE;
    await r.work();
    expect(await r.entries()).toMatchObject([{}, { corrects: id, paise: PRICE, setup: 0 }]);
    expect((await r.view()).now).toBeNull();
  });

  test('needs the right to record payments, and an entry of the service is not changed by hand', async () => {
    const r = await restaurant(today);
    const { id } = await r.payOnce();
    const helper = await member('admin');
    await sql(`INSERT INTO admin_assignments (user_id, tenant_id) VALUES ($1, $2)`, [
      helper.id,
      r.id,
    ]);
    await helper.browser.refused(
      'POST',
      `admin/restaurants/${r.id}/pay/${id}/refund`,
      { part: 'all', paise: PRICE, reason: 'Because I say so' },
      'FORBIDDEN',
    );
    await boss.browser.refused(
      'POST',
      `admin/restaurants/${r.id}/payments`,
      {
        amountPaise: 0,
        paidOn: dayInIndia(Date.now()),
        reference: randomUUID(),
        from: today,
        to: addDays(today, 5),
        corrects: id,
        note: 'By mistake',
      },
      'VALIDATION_FAILED',
    );
    expect(await r.entries()).toHaveLength(1);
  });
});

describe('messages', () => {
  test('only signed ones are heard, and what they say is not believed', async () => {
    const r = await restaurant(today);
    const order = await r.desk.startOnce(r.id, randomUUID(), PRICE);
    const paid = {
      payment: {
        entity: { id: newId('pay'), order_id: order.orderId, status: 'captured', amount: PRICE },
      },
    };
    expect((await message(paid, 'other')).status).toBe(403);
    // The log says why in one word, and nothing of the signature.
    const refused = () =>
      lines
        .map((line) => JSON.parse(line) as Record<string, unknown>)
        .filter(({ event }) => event === 'pay.message_refused')
        .map(({ eventType }) => eventType);
    expect(refused()).toEqual(['wrong']);
    for (const signature of [undefined, 'not-a-signature']) {
      const res = await fetch(`http://127.0.0.1:${api.port}/api/pay/messages`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(signature === undefined ? {} : { 'x-razorpay-signature': signature }),
        },
        body: '{}',
      });
      expect(res.status).toBe(403);
    }
    expect(refused()).toEqual(['wrong', 'missing', 'malformed']);
    expect(lines.join('')).not.toContain('not-a-signature');
    expect((await message(paid)).status).toBe(200);
    clock += 5 * MINUTE;
    await r.work();
    expect(await r.entries()).toEqual([]);
    for (const strange of [{}, { payment: 5 }, { order: { entity: { id: newId('order') } } }]) {
      expect((await message(strange)).status).toBe(200);
    }
    expect((await boss.browser.ok('GET', 'admin/pay')).lastMessageAt).not.toBeNull();
  });
});

describe('who may do what', () => {
  test('an owner sees and changes only their own restaurant', async () => {
    const [mine, theirs] = [await restaurant(today), await restaurant(today)];
    const { id } = await theirs.payOnce();
    const owner = await mine.owner();
    await owner.refused('POST', `pay/orders/${id}/check`, undefined, 'NOT_FOUND');
    expect((await owner.ok('GET', 'pay')).payments).toEqual([]);
    const start = await owner.ok('POST', 'pay/once', { paise: PRICE });
    expect((await mine.orders()).map((o) => o.id)).toEqual([start.id]);
    expect(await theirs.orders()).toHaveLength(1);
  });

  test('nobody without the owner sign-in', async () => {
    const res = await new Browser().send('GET', 'pay');
    expect(res.status).toBe(401);
    expect((await boss.browser.send('POST', 'pay/once', { paise: PRICE })).status).toBeGreaterThan(
      400,
    );
    const helper = await member('admin', true);
    const all = { cardAutopay: true, upiAutopay: true, oneTime: true, realCharges: true };
    await helper.browser.refused('POST', 'admin/pay/settings', all, 'FORBIDDEN');
  });

  test('a new server offers paying by hand, and no autopay', () => {
    expect(fresh).toEqual({
      cardAutopay: false,
      upiAutopay: false,
      oneTime: true,
      realCharges: false,
    });
  });

  test('a way to pay that is switched off is refused', async () => {
    const r = await restaurant(today);
    const seen = { paise: PRICE, maxPaise: 700_00 };
    await settings({ upiAutopay: false, oneTime: false });
    try {
      expect((await r.view()).ways).toEqual({ card: true, upi: false, once: false });
      const no = { code: 'PAYMENTS_UNAVAILABLE' };
      await expect(r.desk.startOnce(r.id, randomUUID(), PRICE)).rejects.toMatchObject(no);
      await expect(r.desk.startApproval(r.id, randomUUID(), 'upi', seen)).rejects.toMatchObject(no);
    } finally {
      await settings();
    }
  });

  test('test keys are refused, unless the server says that it is for tests', async () => {
    expect(() => newDesk(false)).toThrow('Test keys');
    bank = new Bank(() => clock, true);
    expect(() => newDesk(false)).not.toThrow();
    await expect(
      startApi({
        urls: {
          control: cluster.url('flicker_app', 'control'),
          data: cluster.url('flicker_app', 'data'),
          auth: cluster.url('flicker_auth', 'control'),
          admin: cluster.url('flicker_admin', 'control'),
          jobs: cluster.url('flicker_jobs', 'control'),
        },
        secret: 'unit-test-placeholder-only-value-not-real',
        baseUrl: ORIGIN,
        allowedOrigins: [ORIGIN],
        emailAdapter: mail,
        logger,
        port: 0,
        docks: [],
        pay: { service: new Bank(() => clock) },
      }),
    ).rejects.toThrow('Test keys');
  });

  test('live keys do nothing until real charges are switched on, in the database too', async () => {
    bank = new Bank(() => clock, true);
    const r = await restaurant(today);
    expect((await r.view()).ways).toEqual({ card: false, upi: false, once: false });
    await expect(r.desk.startOnce(r.id, randomUUID(), PRICE)).rejects.toMatchObject({
      code: 'PAYMENTS_UNAVAILABLE',
    });
    await expect(
      sql(
        `INSERT INTO pay_orders (tenant_id, id, live, kind, amount_paise, period_from, period_to, status)
         VALUES ($1, gen_random_uuid(), true, 'once', 49900, $2, $2, 'open')`,
        [r.id, today],
      ),
    ).rejects.toMatchObject({ code: '42501' });
    expect(bank.orders.size).toBe(0);
  });
});

describe('the roles in the database', () => {
  const as = (
    role: 'flicker_app' | 'flicker_jobs' | 'flicker_auth',
    tenant: string,
    text: string,
  ) =>
    withClient(cluster.url(role, 'control'), async (c) => {
      await c.query(`SELECT set_config('app.tenant_id', $1, false)`, [tenant]);
      return (await c.query(text)).rows;
    });
  const no = { code: '42501' };

  test('no restaurant reaches the payments of another', async () => {
    const [mine, theirs] = [await onAutopay(), await onAutopay()];
    for (const table of ['pay_customers', 'pay_approvals', 'pay_orders']) {
      const ask = `SELECT tenant_id FROM ${table}`;
      expect(await as('flicker_jobs', mine.id, ask)).toEqual([{ tenant_id: mine.id }]);
      for (const role of ['flicker_app', 'flicker_auth'] as const) {
        await expect(as(role, mine.id, ask), `${role} ${table}`).rejects.toMatchObject(no);
      }
    }
    await as('flicker_jobs', mine.id, `UPDATE pay_approvals SET max_paise = 100`);
    expect((await theirs.approvals())[0]?.max_paise).toBe('70000');
    await expect(
      as(
        'flicker_jobs',
        mine.id,
        `INSERT INTO pay_customers VALUES ('${theirs.id}', true, 'cust_madeup01')`,
      ),
    ).rejects.toMatchObject(no);
  });

  test('a paid order stays as it is, and no payment is made up', async () => {
    const r = await restaurant(today);
    const { id } = await r.payOnce();
    for (const change of [
      `UPDATE pay_orders SET amount_paise = 100`,
      `UPDATE pay_orders SET status = 'failed', payment_id = NULL, paid_at = NULL, counted = NULL`,
      `DELETE FROM pay_orders`,
      `UPDATE tenant_payments SET amount_paise = 1`,
      `DELETE FROM tenant_payments`,
      `INSERT INTO tenant_payments (tenant_id, id, amount_paise, setup_paise, paid_on, reference, period_from, period_to)
       VALUES ('${r.id}', gen_random_uuid(), 49900, 0, '${today}', 'pay_madeup0001', '2030-01-01', '2030-01-31')`,
      `INSERT INTO tenant_payments (tenant_id, id, amount_paise, setup_paise, paid_on, reference, period_from, period_to, corrects, note, recorded_by)
       VALUES ('${r.id}', gen_random_uuid(), 0, 0, '${today}', 'pay_madeup0001', '2030-01-01', '2030-01-31', '${id}', 'Made up', '${boss.id}')`,
    ]) {
      await expect(as('flicker_jobs', r.id, change), change).rejects.toMatchObject(no);
    }
  });
});
