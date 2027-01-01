import { expect, test, type Page } from '@playwright/test';
import { ownAddress } from '../address';

/** One owner, two restaurants, two windows: a save never lands in the other restaurant. */

const WEB = 'http://localhost:4173';
const HELPER = 'http://127.0.0.1:3002';

async function helper<T>(path: string): Promise<T> {
  const res = await fetch(`${HELPER}/${path}`);
  if (!res.ok) throw new Error(`${path}: ${res.status}`);
  return (await res.json()) as T;
}

/** As the app does it when an owner chooses a restaurant. */
const open = (page: Page, tenantId: string) =>
  page.evaluate(async (id) => {
    const res = await fetch('/api/auth/select-tenant', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Record-Id': crypto.randomUUID() },
      body: JSON.stringify({ tenantId: id }),
    });
    if (!res.ok) throw new Error(String(res.status));
  }, tenantId);

test('a save is refused in plain words while another window has a different restaurant open', async ({
  context,
  page,
}) => {
  await helper('legal');
  const first = await helper<{ id: string; email: string }>('request?docks=menu');
  await context.setExtraHTTPHeaders(ownAddress());
  await page.goto(`${WEB}/#signup`);
  await page.getByLabel('Email address').fill(first.email);
  await page.getByRole('button', { name: 'Send code' }).click();
  let otp: string | null = null;
  await expect.poll(async () => (otp = await helper(`otp?email=${first.email}`))).toBeTruthy();
  await page.getByLabel('6-digit code').fill(otp ?? '');
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByRole('heading', { name: 'We have your request' })).toBeVisible();
  await helper(`decide?id=${first.id}&approve=true`);
  const second = await helper<{ id: string }>(`another?id=${first.id}`);
  await open(page, first.id);
  await page.goto(`${WEB}/#/d/menu/items/categories`);
  await page.reload();
  await page.getByRole('checkbox', { name: /I agree/ }).check();
  await page.getByRole('button', { name: /^Agree/ }).click();
  await page.getByRole('button', { name: 'Add category' }).click();
  const name = page.getByLabel('Category name');
  await name.fill('Breakfast');
  const save = page.getByRole('dialog').getByRole('button', { name: /^(Save|Add)/ });

  const other = await context.newPage();
  await other.goto(WEB);
  await open(other, second.id);
  await save.click();
  await expect(page.getByText(/^Nothing was saved: another window has opened/)).toBeVisible();
  // What was typed stays, and nothing went into either restaurant.
  await expect(name).toHaveValue('Breakfast');
  await other.goto(`${WEB}/#/d/menu/items/categories`);
  await other.reload();
  await expect(other.getByRole('button', { name: 'Add category' })).toBeVisible();
  await expect(other.getByText('Breakfast')).toHaveCount(0);

  // As the words say: open this one again there, then save here.
  await open(other, first.id);
  await save.click();
  await expect(page.getByRole('dialog')).toBeHidden();
  await expect(page.getByRole('list', { name: 'Categories' })).toContainText('Breakfast');
  await open(other, second.id);
  await other.reload();
  await expect(other.getByRole('button', { name: 'Add category' })).toBeVisible();
  await expect(other.getByText('Breakfast')).toHaveCount(0);
});
