import { createHmac, randomUUID } from 'node:crypto';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Browser, type Page } from '@playwright/test';
import { add, addMenu, button, CASHIER, KITCHEN, link, OWNER, post, signIn } from '../docks/till';

/** A restaurant that does not pay, as its owner, its staff and our team see it. */

const HELPER = 'http://127.0.0.1:3002';
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];
/** Set to a folder to keep pictures of the pages. */
const SHOTS = process.env['SHOTS'];
const crashes: string[] = [];

async function helper<T>(path: string): Promise<T> {
  const res = await fetch(`${HELPER}/${path}`);
  if (!res.ok) throw new Error(`${path}: ${res.status}`);
  return (await res.json()) as T;
}
const codeFor = async (email: string) => {
  let otp: string | null = null;
  await expect
    .poll(async () => (otp = await helper<string | null>(`otp?email=${email}`)))
    .not.toBeNull();
  return otp ?? '';
};

async function open(
  browser: Browser,
  baseURL: string,
  viewport: { width: number; height: number },
) {
  const page = await (
    await browser.newContext({ baseURL, viewport, ...(SHOTS ? { deviceScaleFactor: 2 } : {}) })
  ).newPage();
  page.on('pageerror', (error) => crashes.push(String(error)));
  return page;
}

interface Unpaid {
  tenantId: string;
  outletId: string;
  email: string;
}
async function ownerPage(browser: Browser, r: Unpaid): Promise<Page> {
  const page = await open(browser, 'http://localhost:4173', { width: 390, height: 844 });
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  const before = await helper<string | null>(`otp?email=${r.email}`);
  await post(page, '/api/auth/email-otp/send', { email: r.email });
  await expect.poll(() => helper<string | null>(`otp?email=${r.email}`)).not.toBe(before);
  const otp = await codeFor(r.email);
  await post(page, '/api/auth/email-otp/verify', { email: r.email, otp });
  await post(page, '/api/auth/select-tenant', { tenantId: r.tenantId });
  return page;
}

async function adminPage(browser: Browser): Promise<Page> {
  const { email } = await helper<{ email: string }>('superadmin?name=Test%20Admin');
  const page = await open(browser, 'http://localhost:4175', { width: 1280, height: 800 });
  await page.goto('/');
  await page.getByLabel('Email').fill(email);
  await page.getByRole('button', { name: 'Send code' }).click();
  await page.getByLabel('6-digit code').fill(await codeFor(email));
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

/** No accessibility faults and nothing sideways, light and dark. */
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
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png` });
}

test('a payment that is due, read-only, and working again', async ({ browser }) => {
  test.setTimeout(180_000);
  const r = await helper<Unpaid>('unpaid?name=Sample%20Kitchen&docks=menu,orders,tables,kitchen');
  const owner = await ownerPage(browser, r);
  await addMenu(owner);
  for (const who of [OWNER, CASHIER, KITCHEN]) await post(owner, '/api/staff', who);

  // The owner is told, and everything works on.
  await owner.goto('/#/');
  await expect(async () => {
    await owner.reload();
    await expect(link(owner, /Payment due.*Pay by/)).toBeVisible({ timeout: 2_000 });
  }).toPass();
  await expect(owner.getByText('Read-only')).toHaveCount(0);
  await check(owner, '1-owner-home-due');
  await link(owner, /Payment due/).click();
  await expect(owner.getByText(/^₹1,996 was due on/)).toBeVisible();
  await expect(owner.getByText(/^Pay by .* After that your paid features/)).toBeVisible();

  const till = await ownerPage(browser, r);
  await post(till, '/api/devices', { id: randomUUID(), name: 'Till', outletId: r.outletId });
  await signIn(till, CASHIER);
  await add(till, 'Masala dosa');
  await button(till, /Review order/).click();
  await button(till, 'Send order').click();
  await expect(till.getByText(/^Token/)).toBeVisible();

  // Our team takes Tables away on a day, and it can be called off.
  const admin = await adminPage(browser);
  await expect(admin.getByText(/^Payment due .* Read-only from/).first()).toBeVisible();
  await check(admin, '8-admin-home');
  await admin.goto(`/#/restaurants/${r.tenantId}/features`);
  await admin.getByRole('checkbox', { name: 'Tables' }).uncheck();
  await admin.getByRole('button', { name: 'Save changes' }).click();
  const dialog = admin.getByRole('dialog');
  await expect(dialog.getByRole('heading', { name: 'Remove Tables' })).toBeVisible();
  await expect(dialog.getByRole('radio', { name: /On a day/ })).toBeChecked();
  await expect(dialog.getByRole('list', { name: 'Unfinished work' })).toBeVisible();
  await check(admin, '7-admin-remove');
  await dialog.getByRole('button', { name: 'Remove', exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(admin.getByText(/Ends /)).toBeVisible();
  await check(admin, '7b-admin-ends');
  await owner.reload();
  await expect(owner.getByText(/^Ends /)).toBeVisible();
  await check(owner, '2-owner-plan');
  await admin.getByRole('button', { name: 'Keep Tables' }).click();
  await expect(admin.getByText(/Ends /)).toBeHidden();

  // The last day to pay is over. The till hears of it by itself.
  await helper(`told?tenant=${r.tenantId}&days=8`);
  await till.goto('/#/d/orders/open');
  const notice = till.getByText(
    'Orders is read-only for now. You can finish what is open. Ask the owner about the rest.',
  );
  await expect(notice).toBeVisible();
  await expect(button(till, 'New order')).toHaveCount(0);
  await expect(link(till, 'New order')).toHaveCount(0);
  await till.getByRole('list', { name: 'Orders' }).getByRole('link').first().click();
  await expect(button(till, 'Add items')).toHaveCount(0);
  await check(till, '4-staff-finishing');

  await button(till, 'Mark ₹140 as paid').click();
  await till.getByRole('dialog').getByRole('button', { name: 'Mark as paid' }).click();
  await expect(till.getByText('Marked as paid')).toBeVisible();

  // Paid, it goes to the kitchen, which finishes it too.
  await signIn(till, KITCHEN);
  await expect(till.getByText(/^Kitchen is read-only for now/)).toBeVisible();
  await expect(link(till, 'New ticket')).toHaveCount(0);
  const ticket = till.getByRole('list', { name: 'Tickets' });
  await check(till, '4b-kitchen-finishing');
  await ticket.getByRole('button', { name: /start/i }).first().click();
  await expect(ticket.getByRole('button', { name: /ready/i }).first()).toBeVisible();

  await signIn(till, CASHIER);
  await till.goto('/#/d/orders/open');
  await till.getByRole('list', { name: 'Orders' }).getByRole('link').first().click();
  await button(till, 'Hand over').click();
  await till.goto('/#/d/orders/pad');
  await expect(till.getByText('Orders is not taking new orders')).toBeVisible();

  await owner.goto('/#/');
  await expect(link(owner, /Read-only until paid/)).toBeVisible();
  await expect(owner.getByText('Read-only', { exact: true }).first()).toBeVisible();
  await check(owner, '3-owner-home-read-only');
  await link(owner, /Read-only until paid/).click();
  await check(owner, '3b-owner-plan-read-only');
  await owner.goto('/#/settings/features');
  await check(owner, '3c-owner-features');
  await owner.goto('/#/');
  await link(owner, /Download your data/).click();
  await expect(button(owner, 'Download my data')).toBeVisible();

  // More days open everything at once, without anybody loading a page again.
  await admin.goto('/#/');
  await admin.reload();
  await expect(admin.getByText(/Read-only since/).first()).toBeVisible();
  await check(admin, '8b-admin-home-read-only');
  await admin.goto(`/#/restaurants/${r.tenantId}/billing`);
  await expect(admin.getByText(/, by email$/)).toBeVisible();
  await check(admin, '5-admin-billing');
  await button(admin, 'Give more days').click();
  await dialog.getByLabel('Why').fill('Bank transfer is on its way');
  await check(admin, '6-admin-more-days');
  await dialog.getByRole('button', { name: 'Give more days' }).click();
  await expect(dialog).toBeHidden();
  await expect(till.getByRole('list', { name: 'Items' })).toBeVisible();

  // And so does a payment, for good.
  await button(admin, 'Record payment').click();
  await dialog.getByLabel('Amount').fill('1996');
  await dialog.getByLabel('UPI reference').fill('412345678901');
  await dialog.getByRole('button', { name: 'Save payment' }).click();
  await expect(admin.getByText('Nothing due')).toBeVisible();
  await expect(button(admin, 'Give more days')).toHaveCount(0);
  await admin.getByRole('tab', { name: 'History' }).click();
  await expect(admin.getByText('Gave more days to pay')).toBeVisible();
  await check(admin, '9-admin-history');
  await owner.goto('/#/');
  await owner.reload();
  await expect(link(owner, /^New order/).first()).toBeVisible();
  await expect(link(owner, /Payment due|Read-only/)).toHaveCount(0);
  expect(crashes).toEqual([]);
});
