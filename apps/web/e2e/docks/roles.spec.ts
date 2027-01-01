import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import {
  accessible,
  addMenu,
  CASHIER,
  go,
  heading,
  KITCHEN,
  link,
  MANAGER,
  OWNER,
  post,
  setUp,
  signIn,
  WAITER,
} from './till';

/** What each role is offered, with every feature on. The server's own refusals: apps/api roles.test. */

const bar = (page: Page) => page.getByRole('navigation', { name: 'Main' }).getByRole('link');
const NOT_FOR = {
  waiter: [
    ['#/customers', 'Customers'],
    ['#/d/menu/items', 'Menu'],
    ['#/d/orders/preorders', 'Pre-orders'],
    ['#/d/orders/settings', 'Order settings'],
    ['#/d/tables/bookings', 'Reservations'],
    ['#/d/tables/plan', 'Floor plan'],
    ['#/d/kitchen/stations', 'Kitchen stations'],
    ['#/d/qr/settings', 'QR ordering'],
    ['#/settings/staff', 'Staff and roles'],
    ['#/settings/devices', 'Devices'],
    ['#/settings/features', 'Features'],
  ],
  kitchen: [
    ['#/customers', 'Customers'],
    ['#/d/orders/open', 'Orders'],
    ['#/d/tables/floor', 'Tables'],
    ['#/d/qr/orders', 'QR orders'],
  ],
} as const;

test('each role starts on its own work, and has nothing it may not use', async ({ page }) => {
  test.setTimeout(150_000);
  await setUp(page, 'menu,orders,tables,kitchen,qr');
  await addMenu(page);
  const tables = ['T1', 'T2'].map((name) => ({
    ...{ id: randomUUID() as string, name },
    ...{ sectionId: null, seats: 4 },
  }));
  await post(page, '/api/docks/tables/tables', { id: randomUUID(), sections: [], tables });

  for (const [who, start, inBar] of [
    [WAITER, '#/d/tables/floor', ['Home', 'Tables', 'New order', 'Orders', 'Settings']],
    [CASHIER, '#/d/orders/pad', ['Home', 'New order', 'Orders', 'Tables', 'Settings']],
    [KITCHEN, '#/d/kitchen/board', ['Home', 'Kitchen', 'Sold out', 'Settings']],
    [MANAGER, undefined, ['Home', 'New order', 'Orders', 'Tables', 'Settings']],
    [OWNER, undefined, ['Home', 'New order', 'Orders', 'Tables', 'Settings']],
  ] as const) {
    await page.evaluate(() => history.replaceState(null, '', '/'));
    await signIn(page, who);
    await expect(bar(page).filter({ visible: true })).toHaveText([...inBar]);
    if (start) await expect.poll(() => new URL(page.url()).hash).toBe(start);
    await go(page, '#/');
    await expect(heading(page, who.name)).toBeVisible();
    await accessible(page, `90-home-${who.role}`);
    // The owner's lists say how it stands, in words.
    if (who.role === 'owner') {
      for (const row of ['Waitlist No one waiting', 'Reservations None today'])
        await expect(page.locator('main').getByRole('link', { name: row })).toBeVisible();
      await expect(page.getByRole('link', { name: 'Table problems None open' })).toBeVisible();
    }
    // What is set once is in Settings, and only for who may set it.
    await expect(page.locator('main').getByText('Kitchen stations')).toHaveCount(0);
    await go(page, '#/settings');
    await expect(heading(page, 'You and this device')).toBeVisible();
    await expect(page.locator('main').getByRole('link', { name: 'Kitchen stations' })).toHaveCount(
      who.role === 'owner' || who.role === 'manager' ? 1 : 0,
    );
    await accessible(page, `91-settings-${who.role}`);
    if (who.role !== 'waiter' && who.role !== 'kitchen') continue;
    for (const [address, title] of NOT_FOR[who.role]) {
      await go(page, '#/');
      await expect(heading(page, who.name)).toBeVisible();
      await expect(
        page.locator('main').getByRole('link', { name: title, exact: true }),
      ).toHaveCount(0);
      await expect(page.locator(`main a[href="${address}"]`)).toHaveCount(0);
      await go(page, address);
      await expect(page.getByRole('heading', { level: 1 })).toHaveText(
        address.startsWith('#/settings') ? 'Settings' : who.name,
      );
      await expect(page.locator('main').getByText(title, { exact: true })).toHaveCount(0);
    }
  }
});

test('a waiter who takes over a device leaves the page of the one before', async ({ page }) => {
  await setUp(page, 'menu,orders,tables,kitchen,qr');
  await signIn(page, MANAGER);
  await go(page, '#/d/tables/plan');
  await expect(heading(page, 'Floor plan').first()).toBeVisible();
  await signIn(page, WAITER);
  await expect.poll(() => new URL(page.url()).hash).toBe('#/d/tables/floor');
  await go(page, '#/d/orders/pad');
  await expect(link(page, 'Phone')).toHaveCount(0);
});
