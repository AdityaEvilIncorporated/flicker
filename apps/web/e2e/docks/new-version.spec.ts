import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';
import { add, addMenu, button, heading, setUp, signIn, WAITER } from './till';

/** When a new version of the app takes over. It changes the built files, so it runs alone. */

const FILE = fileURLToPath(new URL('../../dist/service-worker.js', import.meta.url));
const FRESH = `flicker-app-${'f'.repeat(16)}`;
let built: string;
test.beforeEach(() => void (built = readFileSync(FILE, 'utf8')));
test.afterEach(() => writeFileSync(FILE, built));

const versions = (page: Page) => page.evaluate(() => caches.keys()).catch(() => []);
/** The browser has the new version, and it waits. */
async function release(page: Page) {
  // Of the same length, as the preview server remembers the size.
  writeFileSync(FILE, built.replace(/[0-9a-f]{16}/, 'f'.repeat(16)));
  await page.evaluate(async () => (await navigator.serviceWorker.getRegistration())?.update());
  await expect
    .poll(() =>
      page.evaluate(async () => (await navigator.serviceWorker.getRegistration())?.waiting?.state),
    )
    .toBe('installed');
}
const worker = (page: Page) =>
  page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined));

const main = (page: Page) => page.getByRole('navigation', { name: 'Main' });

test('an owner who loads the page again has the new version, unless another tab is open', async ({
  page,
}) => {
  await setUp(page, 'menu', { till: false });
  await worker(page);
  await page.goto('/#/settings');
  await page.reload();
  const other = await page.context().newPage();
  await other.goto('/');
  await release(page);

  await page.reload();
  await expect(main(page)).toBeVisible();
  await page.waitForTimeout(1_000);
  expect(await versions(page)).toHaveLength(2);

  await other.close();
  await page.reload();
  await expect.poll(() => versions(page)).toEqual([FRESH]);
  await expect(main(page)).toBeVisible();
  expect(page.url()).toMatch(/#\/settings$/);
  // Once, and not round and round.
  let loads = 0;
  page.on('load', () => (loads += 1));
  await page.waitForTimeout(1_000);
  expect(loads).toBe(0);
});

test('a record that waits to be sent is still there in the new version, without internet too', async ({
  browser,
}) => {
  const context = await browser.newContext({ baseURL: 'http://localhost:4173' });
  const page = await context.newPage();
  await setUp(page, 'menu,orders');
  await addMenu(page);
  await worker(page);
  const kept = page.waitForResponse((r) => r.url().includes('channel=parcel'));
  await signIn(page, WAITER);
  await page.goto('/#/d/orders/pad');
  await kept;
  await expect(heading(page, 'New order')).toBeVisible();
  await release(page);

  await context.setOffline(true);
  await add(page, 'Medu vada');
  await button(page, /Review order/).click();
  await button(page, 'Send order').click();
  const badge = page.getByRole('status', { name: 'Sync' });
  await expect(badge).toHaveText('Offline, 1 waiting');
  page.on('dialog', (dialog) => void dialog.accept());
  await page.reload();
  await expect.poll(() => versions(page)).toEqual([FRESH]);
  await expect(page.getByRole('list', { name: 'Staff' })).toBeVisible();
  await expect(badge).toHaveText('Offline, 1 waiting');

  await context.setOffline(false);
  await expect(badge).toHaveText('Synced');
  await context.close();
});

test('a locked till that is left alone takes the new version by itself', async ({ page }) => {
  await setUp(page, 'menu');
  await worker(page);
  await page.reload();
  await expect(page.getByRole('list', { name: 'Staff' })).toBeVisible();
  await page.evaluate(() => Object.assign(window, { before: true }));
  await release(page);
  await expect
    .poll(() => page.evaluate(() => 'before' in window).catch(() => true), { timeout: 20_000 })
    .toBe(false);
  await expect(page.getByRole('list', { name: 'Staff' })).toBeVisible();
});
