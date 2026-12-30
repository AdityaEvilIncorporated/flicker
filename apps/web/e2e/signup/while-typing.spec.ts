import { expect, test, type Page } from '@playwright/test';
import { ownAddress } from '../address';

/** What an owner types while their request waits stays, whatever the server says meanwhile. */

const WEB = 'http://localhost:4173';
const HELPER = 'http://127.0.0.1:3002';
const APPROVED = 'Your restaurant is approved. You can go on here.';

async function helper<T>(path: string): Promise<T> {
  const res = await fetch(`${HELPER}/${path}`);
  if (!res.ok) throw new Error(`${path}: ${res.status}`);
  return (await res.json()) as T;
}

/** An owner with a request, signed in and on the setup list. */
async function preparing(page: Page): Promise<string> {
  await helper('legal');
  const { id, email } = await helper<{ id: string; email: string }>('request?docks=menu,tables');
  await page.setExtraHTTPHeaders(ownAddress());
  await page.goto(`${WEB}/#signup`);
  await page.getByLabel('Email address').fill(email);
  await page.getByRole('button', { name: 'Send code' }).click();
  let otp: string | null = null;
  await expect.poll(async () => (otp = await helper(`otp?email=${email}`))).toBeTruthy();
  await page.getByLabel('6-digit code').fill(otp ?? '');
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.getByRole('button', { name: 'Start setting up' }).click();
  await expect(page.getByText(/^\d of \d done$/)).toBeVisible();
  return id;
}

const decide = (id: string, approve: boolean) => helper(`decide?id=${id}&approve=${approve}`);
/** What the app does when its tab comes to the front. */
const comeBack = (page: Page) =>
  page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
const field = (page: Page) => page.getByLabel('Category name');
async function startCategory(page: Page, name: string) {
  await page.goto(`${WEB}/#/d/menu/items/categories`);
  await page.getByRole('button', { name: 'Add category' }).click();
  await field(page).fill(name);
}
/** The question comes on top of what is being typed. */
async function agree(page: Page) {
  const ask = page.getByRole('dialog', { name: 'Agree to your features and price' });
  await ask.getByRole('checkbox', { name: /I agree/ }).check();
  await ask.getByRole('button', { name: 'Agree', exact: true }).click();
  await expect(ask).toBeHidden();
}
const save = (page: Page) =>
  page
    .getByRole('dialog')
    .getByRole('button', { name: /^(Save|Add)/ })
    .click();

test('too many requests leave the form and the setup as they are', async ({ page }) => {
  await preparing(page);
  await startCategory(page, 'Half a na');
  await page.route('**/api/staff-session', (route) =>
    route.fulfill({
      status: 429,
      json: { error: { code: 'RATE_LIMITED', message: 'Too many requests' } },
    }),
  );
  const refused = page.waitForResponse((r) => r.url().endsWith('/api/staff-session'));
  await comeBack(page);
  expect((await refused).status()).toBe(429);
  await page.waitForTimeout(500);
  await expect(field(page)).toHaveValue('Half a na');

  // A page opened in that minute says so, and is still the setup afterwards.
  await page.reload();
  await expect(page.getByText('Could not load')).toBeVisible();
  await page.unroute('**/api/staff-session');
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByRole('button', { name: 'Add category' })).toBeVisible();
});

test('approved when the owner comes back to a half-filled form', async ({ page }) => {
  const id = await preparing(page);
  await startCategory(page, 'Breakfast');
  await decide(id, true);
  await comeBack(page);
  await expect(page.getByText(APPROVED)).toBeVisible();
  await agree(page);
  await expect(field(page)).toHaveValue('Breakfast');
  await save(page);
  await expect(page.getByRole('dialog')).toBeHidden();
  await expect(page.getByRole('list', { name: 'Categories' })).toContainText('Breakfast');
  await expect(page.getByRole('link', { name: 'Settings' })).toBeVisible();
});

test('approved just before the owner saves', async ({ page }) => {
  const id = await preparing(page);
  await startCategory(page, 'Breakfast');
  await decide(id, true);
  await save(page);
  await expect(page.getByText('Your request was answered. Try again.')).toBeVisible();
  await expect(page.getByText(APPROVED)).toBeVisible();
  await agree(page);
  await expect(page.getByText('Someone else changed this')).toHaveCount(0);
  await expect(field(page)).toHaveValue('Breakfast');
  await save(page);
  await expect(page.getByRole('dialog')).toBeHidden();
  await expect(page.getByRole('list', { name: 'Categories' })).toContainText('Breakfast');
});

test('approved while an answer on the setup list is being typed', async ({ page }) => {
  const id = await preparing(page);
  // By the menu, which gives the list its short address.
  await page.getByRole('navigation').getByRole('link', { name: 'Set up' }).first().click();
  await page.getByRole('link', { name: /Answer a few questions/ }).click();
  const number = page.getByLabel(/^Which WhatsApp number should orders go to/);
  await number.fill('98765 43210');
  await decide(id, true);
  await comeBack(page);
  await expect(page.getByText(APPROVED)).toBeVisible();
  await agree(page);
  await expect(number).toHaveValue('98765 43210');
  const saved = page.waitForResponse((r) => r.url().endsWith('/api/settings/menu'));
  await number.focus();
  await number.blur();
  expect((await saved).status()).toBe(200);
});

test('after a no the owner is back at the request', async ({ page }) => {
  const id = await preparing(page);
  await startCategory(page, 'Breakfast');
  await decide(id, false);
  await comeBack(page);
  await expect(page.getByRole('heading', { name: 'Request declined' })).toBeVisible();
});

test('signed out elsewhere, the owner signs in again', async ({ page }) => {
  await preparing(page);
  await page.context().clearCookies();
  await comeBack(page);
  await expect(page.getByLabel('Email address')).toBeVisible();
});
