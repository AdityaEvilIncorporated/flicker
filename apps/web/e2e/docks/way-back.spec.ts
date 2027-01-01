import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import {
  add,
  addMenu,
  button,
  go,
  heading,
  link,
  nav,
  OWNER,
  post,
  setUp,
  signIn,
  WAITER,
} from './till';

/** An order taken at a table never leaves the person without a way to that table. */

/** Set to a folder to keep pictures of the pages. */
const SHOTS = process.env['SHOTS'];
async function shot(page: Page, name: string) {
  if (!SHOTS) return;
  await expect(page.getByRole('status', { name: 'Loading' })).toHaveCount(0);
  await page.waitForTimeout(700);
  for (const [size, width, height] of [
    ['phone', 390, 844],
    ['wide', 1280, 800],
  ] as const) {
    await page.setViewportSize({ width, height });
    await page.screenshot({ path: `${SHOTS}/${name}-${size}.png` });
  }
  await page.setViewportSize({ width: 390, height: 844 });
}

test('from a table to its order and back again', async ({ page }) => {
  test.setTimeout(120_000);
  await setUp(page, 'orders,tables,kitchen,qr');
  await addMenu(page);
  await post(page, '/api/docks/tables/tables', {
    id: randomUUID(),
    tables: ['T1', 'T2', 'T3', 'T4'].map((name) => ({
      id: randomUUID(),
      name,
      sectionId: null,
      seats: 4,
    })),
  });
  await go(page, '#/');
  await shot(page, '01-home');
  const back = link(page, 'Back');
  const card = page.getByRole('region', { name: 'Table T1' });

  // The floor is in the bar of a phone.
  await nav(page, 'Tables');
  const tile = page.getByRole('button', { name: /T1/ });
  await expect(tile).toBeVisible();
  await shot(page, '02-floor');
  await tile.click();
  await button(page, /^Seat/).click();
  await expect(card).toBeVisible();
  await shot(page, '03-table');

  // Into the order and out again, before anything is sent.
  await button(page, 'Take order').click();
  await add(page, 'Masala dosa');
  await shot(page, '04-pad');
  await back.click();
  await expect(card).toBeVisible();

  // Sent: the page says how to get back to the table, and so does the arrow.
  await button(page, 'Take order').click();
  await button(page, /^(See cart|Cart|Review)|item/).click();
  await shot(page, '05-cart');
  await button(page, /^Send/).click();
  await expect(page.getByText('Order taken')).toBeVisible();
  await shot(page, '06-sent');
  await button(page, 'Back to T1').click();
  await expect(card).toBeVisible();
  // The browser's own back button leads on to the floor, not to the order pad again.
  await page.goBack();
  await expect(card).toBeHidden();
  await expect(page).toHaveURL(/#\/d\/tables\/floor$/);
  await page.goForward();
  await expect(card).toBeVisible();
  await shot(page, '07-table-with-order');

  // The same from the order itself.
  await card.getByRole('link', { name: /1 item/ }).click();
  await expect(card).toBeHidden();
  await shot(page, '08-order');
  await back.click();
  await expect(card).toBeVisible();
  // And from there to the floor and home.
  await back.click();
  await expect(card).toBeHidden();
  await back.click();
  await expect(page.getByRole('heading', { level: 1, name: 'Meera' })).toBeVisible();

  // A counter order: after "Order taken" the browser's back button leaves the pad, which is empty.
  await nav(page, 'New order');
  await add(page, 'Masala dosa');
  await button(page, /^(See cart|Cart|Review)|item/).click();
  await button(page, /^Send/).click();
  await expect(page.getByText('Order taken')).toBeVisible();
  await page.goBack();
  await expect(page.getByRole('heading', { level: 1, name: 'Meera' })).toBeVisible();
  await page.goForward();
  await expect(page.getByText('Order taken')).toBeVisible();

  if (!SHOTS) return;
  for (const [at, name] of [
    ['#/d/kitchen/board', '09-kitchen'],
    ['#/d/orders/open', '10-orders'],
    ['#/d/menu/items', '11-menu'],
    ['#/d/menu/sold-out', '12-sold-out'],
    ['#/d/menu/public', '13-public'],
    ['#/customers', '14-customers'],
    ['#/settings', '15-settings'],
    ['#/settings/staff', '16-staff'],
    ['#/d/tables/plan', '17-plan'],
  ] as const) {
    await go(page, at);
    await shot(page, name);
  }
});

test('the arrow stays in the app after a switch, a lock and a reload', async ({ page }) => {
  await setUp(page, 'orders,tables,kitchen,qr');
  const back = link(page, 'Back');
  const at = (hash: string) => expect.poll(() => new URL(page.url()).hash || '#/').toBe(hash);
  const home = async (name: string) => {
    await back.click();
    await expect(heading(page, name)).toBeVisible();
    await at('#/');
  };

  await signIn(page, OWNER);
  await nav(page, 'Tables');
  await at('#/d/tables/floor');
  // A waiter starts on the floor, without having seen Home.
  await signIn(page, WAITER);
  await at('#/d/tables/floor');
  await home('Ravi');
  // The bar, then the arrow.
  await nav(page, 'Orders');
  await at('#/d/orders/open');
  await home('Ravi');

  // Locked, on a page some way into the app.
  await nav(page, 'Tables');
  await nav(page, 'Orders');
  await nav(page, 'Settings');
  await button(page, 'Lock screen').click();
  await signIn(page, OWNER);
  await nav(page, 'Tables');
  await at('#/d/tables/floor');
  await home('Meera');

  // Loaded again, which also locks a shared device.
  await nav(page, 'Orders');
  await page.reload();
  await signIn(page, WAITER);
  await at('#/d/tables/floor');
  await home('Ravi');

  // One list opened from another leads back to that one.
  await signIn(page, OWNER);
  await go(page, '#/d/orders/open');
  await go(page, '#/d/orders/tokens');
  await back.click();
  await at('#/d/orders/open');
});
