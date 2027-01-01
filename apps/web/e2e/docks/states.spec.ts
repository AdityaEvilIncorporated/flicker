import { expect, test, type Page } from '@playwright/test';
import { accessible, button, heading, link, nav, setUp } from './till';

/** What a page says while it waits, and when it cannot open. */

const SHOTS = process.env['SHOTS'];
const shot = async (page: Page, name: string) => {
  await accessible(page, `states-${name}`);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png` });
};
const FLOOR = /\/api\/docks\/tables(\?|$)/;

test('a slow screen keeps its shape, then says so', async ({ page }) => {
  // From the start, so that this device has no saved copy to show instead.
  let hold = true;
  await page.route(FLOOR, (route) => (hold ? undefined : route.continue()));
  await setUp(page, 'menu,orders,tables,kitchen');
  await nav(page, 'Tables');
  await page.waitForTimeout(1_000);
  await expect(page.getByText('Still loading.')).toBeHidden();
  await shot(page, 'floor-loading');
  await expect(page.getByText('Still loading.')).toBeVisible({ timeout: 10_000 });
  await shot(page, 'floor-slow');
  hold = false;
  await button(page, 'Try again').click();
  await expect(page.getByText('Still loading.')).toBeHidden();
  await expect(link(page, 'Waitlist')).toBeVisible();
});

test('a screen that breaks leaves the rest of the app', async ({ page }) => {
  await page.route(FLOOR, (route) => route.fulfill({ json: {} }));
  await setUp(page, 'menu,orders,tables,kitchen');
  await nav(page, 'Tables');
  await expect(heading(page, 'This screen did not open')).toBeVisible();
  await expect(page.getByText(/tell us this code: [0-9A-F]{4}$/)).toBeVisible();
  await shot(page, 'broken');
  await page.getByRole('main').getByRole('link', { name: 'Home' }).click();
  await expect(heading(page, 'This screen did not open')).toBeHidden();
  await nav(page, 'Orders');
  await expect(heading(page, 'This screen did not open')).toBeHidden();
});

test('without an answer from the server the app says so, and opens by itself', async ({ page }) => {
  test.setTimeout(60_000);
  await page.route('**/api/**', (route) =>
    route.fulfill({
      status: 503,
      json: { error: { code: 'SERVICE_UNAVAILABLE', message: 'Service temporarily unavailable' } },
    }),
  );
  await page.goto('/');
  await expect(heading(page, 'Closed for a few minutes')).toBeVisible();
  await shot(page, 'down');
  await page.unroute('**/api/**');
  await expect(heading(page, 'Sign in to your restaurant')).toBeVisible({ timeout: 35_000 });

  await page.route('**/api/**', (route) => route.abort());
  await page.reload();
  await expect(heading(page, 'No internet')).toBeVisible();
  await page.unroute('**/api/**');
  await button(page, 'Try again').click();
  await expect(heading(page, 'Sign in to your restaurant')).toBeVisible();
});

test('with a connection too slow for an answer the app does not blame the server', async ({
  page,
}) => {
  await page.route('**/api/**', () => undefined);
  await page.goto('/');
  await expect(heading(page, 'No answer yet')).toBeVisible({ timeout: 25_000 });
  await expect(page.getByText(/Check the Wi-Fi/)).toBeVisible();
  await shot(page, 'no-answer');
});
