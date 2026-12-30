import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, expect, test, type BrowserContext, type Page } from '@playwright/test';
import {
  accessible,
  add,
  addMenu,
  button,
  call,
  CASHIER,
  heading,
  MANAGER,
  post,
  setUp,
  signIn,
} from './till';

/** Bills made without internet, in a real browser profile against the real server. */

test.use({ actionTimeout: 10_000 });

let profile: string;
let context: BrowserContext;

async function openBrowser(offline = false): Promise<Page> {
  context = await chromium.launchPersistentContext(profile, {
    baseURL: 'http://localhost:4173',
    viewport: { width: 360, height: 780 },
    offline,
  });
  const page = context.pages()[0] ?? (await context.newPage());
  await page.goto('/');
  return page;
}
test.beforeEach(async () => {
  profile = await mkdtemp(join(tmpdir(), 'flicker-bills-'));
});
test.afterEach(async () => {
  await context.close();
  await rm(profile, { recursive: true, force: true });
});

const bills = '/#/d/billing/bills';
const sync = (page: Page) => page.getByRole('status', { name: 'Sync' });
const toBill = (page: Page) => page.getByRole('list', { name: 'To bill' });
const made = (page: Page) => page.getByRole('list', { name: 'Bills', exact: true });
const paper = (page: Page) => page.getByRole('region', { name: /^Bill / });
const number = async (page: Page) =>
  Number(/\/(\d+)$/.exec((await paper(page).getAttribute('aria-label')) ?? '')?.[1]);
interface Listed {
  number: string;
  payablePaise: number;
  totalPaise: number;
  split: { parts: unknown[] } | null;
  discount: { amountPaise: number } | null;
  void: unknown;
}

async function takeOrder(page: Page, item: string) {
  await page.goto('/#/d/orders/pad');
  await expect(heading(page, 'Counter')).toBeVisible();
  await add(page, item);
  await button(page, /Review order/).click();
  await button(page, 'Send order').click();
  await expect(heading(page, 'Order taken')).toBeVisible();
}

test('bills made without internet keep their numbers and arrive once', async () => {
  test.setTimeout(240_000);
  let page = await openBrowser();
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined));
  await setUp(page, 'menu,orders,billing');
  await addMenu(page);
  await post(page, '/api/docks/billing/tax', {
    regime: 'regular',
    typedTaxClass: 'gst_5',
    roundToRupee: true,
    discountLimitPercent: 10,
    serviceCharge: { percent: 5, taxClass: 'gst_5' },
  });
  // The manager's PIN works on this device after they used it once.
  await signIn(page, MANAGER);
  await signIn(page, CASHIER);
  await takeOrder(page, 'Medu vada');
  await page.goto(bills);
  await toBill(page).getByRole('button').click();
  await button(page, 'Make bill for ₹79').click();
  await expect(paper(page)).toBeVisible();
  const first = await number(page);
  await takeOrder(page, 'Masala dosa');
  await page.goto(bills);
  await expect(toBill(page).getByRole('listitem')).toHaveCount(1);
  await expect(sync(page)).toHaveText('Synced');

  // One order was sent before the internet went, one is taken after.
  await context.setOffline(true);
  await takeOrder(page, 'Filter coffee');
  await page.goto(bills);
  await expect(page.getByText(/^No internet\. Bills that other devices made/)).toBeVisible();
  await expect(toBill(page).getByRole('listitem')).toHaveCount(2);
  await accessible(page, 'billing-offline-list');
  await toBill(page).getByRole('listitem').last().getByRole('button').click();
  await button(page, 'Discount').click();
  await page.getByLabel('Percent', { exact: true }).fill('50');
  await page.getByLabel('Manager', { exact: true }).selectOption({ label: MANAGER.name });
  for (const digit of MANAGER.pin) await button(page, digit).click();
  await button(page, 'Unlock').click();
  await button(page, 'Service charge').click();
  await button(page, 'Guest agreed, add it').click();
  // 140 less half, 3.50 charge, tax 3.68: 77.18.
  await button(page, 'Make bill for ₹77').click();
  await expect(paper(page)).toContainText('₹77');
  expect(await number(page)).toBe(first + 1);
  await expect(page.getByText('Correct, refund and void need the internet.')).toBeVisible();
  await expect(button(page, 'Void')).toBeDisabled();
  await accessible(page, 'billing-offline-bill');
  await button(page, 'Take service charge off').click();
  await expect(paper(page)).toContainText('To pay');
  await button(page, 'Split').click();
  await button(page, 'Save split').click();
  await expect(page.getByRole('region', { name: 'Split between 2' })).toBeVisible();

  await page.goto(bills);
  await expect(toBill(page).getByRole('listitem')).toHaveCount(1);
  await toBill(page).getByRole('button').click();
  await button(page, 'Make bill for ₹47').click();
  await expect(paper(page)).toBeVisible();
  expect(await number(page)).toBe(first + 2);

  // The browser is closed and opened, and still nothing is billed twice.
  await context.close();
  page = await openBrowser(true);
  await signIn(page, CASHIER);
  // Where a cashier starts. Leaving before it opens would be undone.
  await expect(heading(page, 'Counter')).toBeVisible();
  await page.goto(bills);
  await expect(made(page).getByRole('listitem')).toHaveCount(3);
  await expect(made(page).getByText('Not sent')).toHaveCount(2);
  await expect(page.getByText('Nothing to bill.')).toBeVisible();

  await context.setOffline(false);
  await expect(sync(page)).toHaveText('Synced', { timeout: 60_000 });
  // The PIN was only checked by the device, so the server asks for it again.
  await signIn(page, CASHIER);
  await page.goto(bills);
  await expect(made(page).getByRole('listitem')).toHaveCount(3);
  await expect(made(page).getByText('Not sent')).toHaveCount(0);
  const { bills: all } = (await call(page, '/api/docks/billing/bills?limit=20')) as {
    bills: Listed[];
  };
  const by = all.toSorted((a, b) => a.number.localeCompare(b.number));
  expect(by.map((b) => Number(b.number.split('/').at(-1)))).toEqual([first, first + 1, first + 2]);
  expect(by.map((b) => b.totalPaise)).toEqual([7900, 7700, 4700]);
  expect(by.every((b) => b.void === null)).toBe(true);
  expect(by[1]?.discount?.amountPaise).toBe(7000);
  expect(by[1]?.payablePaise).toBe(7400);
  expect(by[1]?.split?.parts).toHaveLength(2);
});

test('a bill whose answer was lost is made once, with the same number', async () => {
  test.setTimeout(180_000);
  const page = await openBrowser();
  await setUp(page, 'menu,orders,billing');
  await addMenu(page);
  await post(page, '/api/docks/billing/tax', {
    regime: 'regular',
    typedTaxClass: 'gst_5',
    roundToRupee: true,
    discountLimitPercent: 10,
    serviceCharge: null,
  });
  await signIn(page, CASHIER);
  await takeOrder(page, 'Medu vada');
  await page.goto(bills);
  await toBill(page).getByRole('button').click();
  await expect(button(page, 'Service charge')).toBeHidden();
  // The server saves it, and the answer does not come back.
  await page.route('**/api/docks/billing/bills', async (route) => {
    await route.fetch();
    await route.abort();
  });
  await button(page, 'Make bill for ₹79').click();
  await expect(paper(page)).toBeVisible();
  const given = await number(page);
  await expect(sync(page)).toHaveText('Synced', { timeout: 60_000 });
  const { bills: all } = (await call(page, '/api/docks/billing/bills?limit=20')) as {
    bills: Listed[];
  };
  expect(all).toHaveLength(1);
  expect(Number(all[0]?.number.split('/').at(-1))).toBe(given);
});
