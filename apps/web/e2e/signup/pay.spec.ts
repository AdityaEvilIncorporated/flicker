import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Browser, type Page } from '@playwright/test';
import { ownAddress } from '../address';

/** An owner pays online, and the team sees it. A stand-in for the payment service: no real money. */

const HELPER = 'http://127.0.0.1:3002';
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];
/** Set to a folder to keep pictures of the pages. */
const SHOTS = process.env['SHOTS'];
const crashes: string[] = [];

/** What the site sends with the payment page. Its form must work under it. */
const POLICY =
  /Content-Security-Policy: (.*)/.exec(
    readFileSync(new URL('../../../../infra/edge/_headers_pay', import.meta.url), 'utf8').replace(
      /^\s*!.*$/gm,
      '',
    ),
  )?.[1] ?? '';

/** The payment service's form, as far as our page uses it. */
const FORM = `window.Razorpay = class {
  constructor(options) { this.options = options; }
  open() {
    const { order_id, handler, modal, recurring } = this.options;
    const box = document.createElement('div');
    box.dataset.order = order_id;
    box.dataset.recurring = String(recurring);
    for (const [name, run] of [['Pay now', () => handler({})], ['Close', () => modal.ondismiss()]]) {
      const b = document.createElement('button');
      b.textContent = name;
      b.onclick = run;
      box.append(b);
    }
    document.body.append(box);
  }
};`;

async function helper<T>(path: string): Promise<T> {
  const res = await fetch(`${HELPER}/${path}`);
  if (!res.ok) throw new Error(`${path}: ${res.status}`);
  return (await res.json()) as T;
}

/** What an authenticator app shows (RFC 6238). */
function totp(secret: string): string {
  const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const bits = [...secret].map((l) => letters.indexOf(l).toString(2).padStart(5, '0')).join('');
  const key = Buffer.from((bits.match(/.{8}/g) ?? []).map((byte) => parseInt(byte, 2)));
  const step = Buffer.alloc(8);
  step.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000)));
  const hash = createHmac('sha1', key).update(step).digest();
  const at = (hash.at(-1) ?? 0) & 15;
  return String((hash.readUInt32BE(at) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

async function open(browser: Browser, base: string, width: number, height: number) {
  const context = await browser.newContext({
    baseURL: base,
    viewport: { width, height },
    extraHTTPHeaders: ownAddress(),
    ...(SHOTS ? { deviceScaleFactor: 2 } : {}),
  });
  const page = await context.newPage();
  page.on('pageerror', (error) => crashes.push(String(error)));
  page.on('console', (m) => {
    if (/Content Security Policy/i.test(m.text())) crashes.push(m.text());
  });
  return page;
}

async function code(email: string) {
  let otp: string | null = null;
  await expect
    .poll(async () => (otp = await helper<string | null>(`otp?email=${email}`)))
    .not.toBeNull();
  return otp ?? '';
}

async function check(page: Page, name: string) {
  for (const colorScheme of ['dark', 'light'] as const) {
    await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
    const { violations } = await new AxeBuilder({ page }).withTags(TAGS).analyze();
    expect
      .soft(
        violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`),
        `${name} ${colorScheme}`,
      )
      .toEqual([]);
  }
  const sideways = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  expect.soft(sideways, `${name} scrolls sideways`).toBeLessThanOrEqual(0);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
}

async function adminPage(browser: Browser): Promise<Page> {
  const { email } = await helper<{ email: string }>('superadmin?name=Test%20Admin');
  const page = await open(browser, 'http://localhost:4175', 1280, 800);
  await page.goto('/');
  await page.getByLabel('Email').fill(email);
  await page.getByRole('button', { name: 'Send code' }).click();
  await page.getByLabel('6-digit code').fill(await code(email));
  await page.getByRole('button', { name: 'Go on' }).click();
  await page.getByRole('button', { name: 'Show the QR code' }).click();
  await page.getByText('Type it in instead').click();
  const secret = (await page.locator('details p').innerText()).replace(/\s/g, '');
  await page.getByLabel('I have saved the recovery codes').check();
  await page.getByLabel('3. Code from the app').fill(totp(secret));
  await page.getByRole('button', { name: 'Turn it on' }).click();
  await expect(page.getByRole('heading', { name: 'Home', level: 1 })).toBeVisible();
  return page;
}

test('an owner pays once, then by autopay, and a charge that fails', async ({ browser }) => {
  test.setTimeout(150_000);
  const r = await helper<{ tenantId: string; email: string }>('unpaid?name=Sample%20Cafe');
  const owner = await open(browser, 'http://localhost:4173', 390, 844);
  await owner.route('https://checkout.razorpay.com/**', (route) =>
    route.fulfill({ contentType: 'text/javascript', body: FORM }),
  );
  await owner.route(/\/pay$/, async (route) => {
    if (route.request().resourceType() !== 'document') return route.fallback();
    const response = await route.fetch();
    return route.fulfill({
      response,
      headers: { ...response.headers(), 'content-security-policy': POLICY },
    });
  });
  const send = (path: string, data: object) =>
    owner.request.post(path, {
      data,
      headers: { 'X-Record-Id': crypto.randomUUID(), Origin: 'http://localhost:4173' },
    });
  await owner.goto('/');
  expect((await send('/api/auth/email-otp/send', { email: r.email })).ok()).toBe(true);
  await expect(async () => {
    const otp = await code(r.email);
    expect((await send('/api/auth/email-otp/verify', { email: r.email, otp })).ok()).toBe(true);
  }).toPass();
  await send('/api/auth/select-tenant', { tenantId: r.tenantId });
  await owner.goto('/#/settings/plan');
  await owner.reload();
  const button = (name: string | RegExp) => owner.getByRole('button', { name });
  /** The form is open. Pays the order there, then goes back to us. */
  const payInForm = async (answer = '') => {
    const box = owner.locator('[data-order]');
    await expect(box).toBeVisible();
    await helper(`pay?order=${await box.getAttribute('data-order')}${answer}`);
    await button('Pay now').click();
  };

  // Agreed late in the evening: due, and no email went out yet. And a server that takes no payments.
  await owner.route('**/api/plan', async (route) => {
    const response = await route.fetch();
    const plan = (await response.json()) as { due: object };
    return route.fulfill({ response, json: { ...plan, due: { ...plan.due, payBy: null } } });
  });
  await owner.goto('/#/');
  await owner.reload();
  await owner.getByRole('link', { name: /Payment due.*₹499 for your plan/ }).click();
  await expect(owner.getByText('₹499 is due')).toBeVisible();
  await expect(button('Pay ₹499')).toBeVisible();
  await owner.route('**/api/pay', (route) => route.fulfill({ status: 404, json: {} }));
  await owner.reload();
  await expect(owner.getByText(/^You cannot pay online yet/)).toBeVisible();
  await expect(button(/^Pay/)).toHaveCount(0);
  await check(owner, 'pay-0-not-online');
  await owner.unroute('**/api/pay');
  await owner.unroute('**/api/plan');
  await owner.reload();

  // Once, first closed and then paid.
  await expect(button('Turn on autopay')).toHaveCount(0);
  await check(owner, 'pay-0-plan');
  await button('Pay ₹499').click();
  await expect(owner.getByText('Only this payment is taken.')).toBeVisible();
  await check(owner, 'pay-1-once');
  await button('Pay ₹499').click();
  await expect(owner.locator('[data-order]')).toBeVisible();
  await check(owner, 'pay-2-form-page');
  await button('Close').click();
  await expect(owner.getByRole('heading', { name: 'Not paid' })).toBeVisible();
  await check(owner, 'pay-3-not-paid');
  await button('Try again').click();
  await button('Pay ₹499').click();
  // The service is slow to say so: the page waits, and says not to pay again.
  await button('Pay now').click();
  await expect(owner.getByRole('heading', { name: 'Checking your payment' })).toBeVisible();
  await check(owner, 'pay-4-checking');
  await owner.goBack();
  await expect(owner.locator('[data-order]')).toHaveCount(0);
  await owner.goto('/#/settings/plan/pay');
  await button('Pay ₹499').click();
  await payInForm();
  await expect(owner.getByRole('heading', { name: '₹499 paid' })).toBeVisible();
  await check(owner, 'pay-5-paid');
  await button('Done').click();
  await owner.getByRole('link', { name: /₹499, Paid/ }).click();
  await expect(owner.getByText(/^pay_/)).toBeVisible();
  await check(owner, 'pay-6-receipt');

  // The team sends it back, so the month is open again.
  const admin = await adminPage(browser);
  await admin.goto(`/#/restaurants/${r.tenantId}/billing`);
  await expect(admin.getByText(/Paid online/)).toBeVisible();
  await expect(admin.getByRole('button', { name: /^Correct/ })).toHaveCount(0);
  await admin.getByRole('button', { name: /^Refund/ }).click();
  const dialog = admin.getByRole('dialog');
  await dialog.getByLabel('Why').fill('Closed that month');
  await check(admin, 'pay-7-admin-refund');
  await dialog.getByRole('button', { name: 'Send ₹499 back' }).click();
  await expect(dialog).toBeHidden();
  await expect(async () => {
    await admin.reload();
    await expect(admin.getByText(/₹499 sent back/).first()).toBeVisible({ timeout: 2_000 });
  }).toPass();

  // Autopay is off on a new server. The team switches it on.
  await admin.goto('/#/ways');
  await admin.getByRole('switch', { name: 'Autopay by card' }).click();
  await expect(admin.getByRole('switch', { name: 'Autopay by card' })).toBeChecked();
  await admin.goto(`/#/restaurants/${r.tenantId}/billing`);

  // Autopay by card, with the phone number that signup did not have.
  await owner.goto('/#/settings/plan');
  await owner.reload();
  await expect(owner.getByRole('link', { name: /₹499, Sent back/ })).toBeVisible();
  await expect(button('Pay ₹499')).toBeVisible();
  await check(owner, 'pay-7b-plan-both');
  await button('Turn on autopay').click();
  await owner.getByLabel('Mobile number').fill('12');
  await button('Approve and pay ₹499').click();
  await expect(owner.getByText('Check the mobile number.')).toBeVisible();
  await owner.getByLabel('Mobile number').fill('98765 43210');
  await expect(owner.getByText('₹700 a month')).toBeVisible();
  await check(owner, 'pay-8-approve');
  await button('Approve and pay ₹499').click();
  await expect(owner.locator('[data-recurring="1"]')).toBeVisible();
  await payInForm();
  await expect(owner.getByRole('heading', { name: '₹499 paid' })).toBeVisible();
  await button('Done').click();
  await expect(async () => {
    await owner.reload();
    await expect(owner.getByText('Visa ending 1111')).toBeVisible({ timeout: 2_000 });
  }).toPass();
  await check(owner, 'pay-9-autopay');

  // Another card, which the bank refuses for monthly payments. The first one goes on.
  await button('Use another card').click();
  await owner.getByLabel('Mobile number').fill('98765 43210');
  await button('Approve').click();
  await expect(owner.locator('[data-recurring="1"]')).toBeVisible();
  await payInForm('&refused');
  await expect(owner.getByRole('heading', { name: 'Not approved by your bank' })).toBeVisible();
  await expect(owner.getByText(/Until then autopay goes on as before/)).toBeVisible();
  await check(owner, 'pay-9b-refused');
  await button('Done').click();
  await expect(owner.getByText('Visa ending 1111')).toBeVisible();
  // The same without one that goes on.
  await owner.route('**/api/pay', async (route) => {
    const response = await route.fetch();
    return route.fulfill({ response, json: { ...(await response.json()), autopay: null } });
  });
  await owner.reload();
  await expect(owner.getByText(/^Autopay is not on\. Your bank did not accept/)).toBeVisible();
  await check(owner, 'pay-9c-plan-refused');
  await owner.unroute('**/api/pay');
  await admin.reload();
  await expect(admin.getByText(/^Refused .*rejected/)).toBeVisible();

  // The next month cannot be taken.
  await helper('later?days=9&charge=failed');
  await admin.reload();
  await expect(async () => {
    await admin.reload();
    await expect(admin.getByText('Next charge')).toBeVisible({ timeout: 2_000 });
  }).toPass();
  await check(admin, 'pay-10-admin-billing');
  await helper('later?days=3&charge=failed');
  await expect(async () => {
    await owner.reload();
    await expect(owner.getByText('₹499 could not be taken')).toBeVisible({ timeout: 2_000 });
  }).toPass();
  await expect(owner.getByText(/not enough balance\. We try again on .* and /)).toBeVisible();
  await check(owner, 'pay-11-failed');

  // Then the bank ends it, and the team sees that.
  await helper('bank-ends');
  await helper('later?days=2');
  await admin.goto('/#/');
  await expect(async () => {
    await admin.reload();
    await expect(admin.getByText(/Autopay turned off at the bank/)).toBeVisible({ timeout: 2_000 });
  }).toPass();
  await check(admin, 'pay-12-admin-home');

  await admin.goto('/#/ways');
  await expect(admin.getByText('Test mode, no real money')).toBeVisible();
  await admin.getByRole('switch', { name: 'Autopay by UPI' }).click();
  await expect(admin.getByRole('switch', { name: 'Autopay by UPI' })).toBeChecked();
  await admin.getByRole('switch', { name: 'Take real money' }).click();
  await admin.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click();
  await expect(admin.getByRole('switch', { name: 'Take real money' })).not.toBeChecked();
  await check(admin, 'pay-13-ways');
  expect(crashes).toEqual([]);
});
