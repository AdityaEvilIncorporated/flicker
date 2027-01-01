import { randomUUID } from 'node:crypto';
import { expect, test, type Browser, type Page } from '@playwright/test';
import {
  accessible,
  addMenu,
  button,
  call,
  CASHIER,
  heading,
  KITCHEN,
  link,
  MANAGER,
  must,
  nav,
  OWNER,
  ownerSignsIn,
  person,
  post,
  setUp,
  signIn,
  WAITER,
  type Restaurant,
} from './till';

/** Two outlets with one menu, in a real browser on the real server. */

test.use({ actionTimeout: 10_000 });

const PHONE = { width: 360, height: 780 };
const COMPUTER = { width: 1366, height: 768 };
const DOCKS = 'menu,orders,tables,billing,payments,staff,reports,outlets';
const outlets = '/#/d/outlets/outlets';
const compare = '/#/d/outlets/compare';
const chooser = (page: Page) => page.getByRole('combobox', { name: 'Outlet', exact: true });
const list = (page: Page) => page.getByRole('list', { name: 'Outlets', exact: true });
const dish = (page: Page, name: RegExp) => page.getByRole('main').getByRole('button', { name });

async function checked(page: Page, name: string) {
  await page.setViewportSize(PHONE);
  await accessible(page, `outlets-${name}-360`);
  await page.setViewportSize(COMPUTER);
  await accessible(page, `outlets-${name}-1366`);
}

async function shop(page: Page) {
  const r = await setUp(page, DOCKS, { till: false });
  await addMenu(page);
  await post(page, '/api/docks/billing/tax', {
    regime: 'regular',
    typedTaxClass: 'gst_5',
    roundToRupee: true,
    discountLimitPercent: 10,
    serviceCharge: null,
  });
  return r;
}

/** A shared device that stands at one outlet. */
async function deviceAt(browser: Browser, r: Restaurant, outletId: string, name: string) {
  const page = await (await browser.newContext({ viewport: COMPUTER })).newPage();
  await ownerSignsIn(page, r);
  await post(page, '/api/devices', { id: randomUUID(), name, outletId });
  await page.goto('/');
  return page;
}

test('an owner opens a second outlet, with prices of its own', async ({ page, browser }) => {
  test.setTimeout(240_000);
  await page.setViewportSize(PHONE);
  const r = await shop(page);

  // With one outlet there is nothing to choose, here or for the people.
  await page.goto('/#/d/orders/pad');
  await expect(heading(page, 'New order')).toBeVisible();
  await expect(chooser(page)).toBeHidden();
  await page.goto('/#/settings/staff');
  await button(page, /^Add/).first().click();
  await expect(page.getByLabel('Name', { exact: true })).toBeVisible();
  await expect(page.getByLabel('Works at')).toBeHidden();

  await page.goto(outlets);
  await expect(link(page, /^Main/)).toBeVisible();
  await checked(page, 'one');
  await button(page, 'Add an outlet').click();
  await button(page, 'Add outlet').click();
  await expect(page.getByText('Type a name.')).toBeVisible();
  await page.getByLabel('Name', { exact: true }).fill('Beach Road');
  await checked(page, 'add');
  await button(page, 'Add outlet').click();
  await list(page)
    .getByRole('link', { name: /^Beach Road/ })
    .click();
  await expect(heading(page, 'Beach Road')).toBeVisible();
  await checked(page, 'one-outlet');
  const beach = must(page.url().split('/').pop());

  // A price of its own, and a dish that is not sold there.
  await link(page, /^Prices and dishes/).click();
  await dish(page, /Masala dosa/).click();
  await page.getByLabel('Dine-in').fill('160');
  await checked(page, 'dish');
  await button(page, 'Save').click();
  await expect(dish(page, /Masala dosa.*Own price.*160/)).toBeVisible();
  await dish(page, /Medu vada/).click();
  await page.getByRole('switch', { name: 'Sold here' }).click();
  await button(page, 'Save').click();
  await expect(dish(page, /Medu vada.*Not sold here/)).toBeVisible();
  await button(page, /^Different here 2/).click();
  await expect(dish(page, /Filter coffee/)).toBeHidden();
  await checked(page, 'prices');

  // One price for all says first who keeps their own, and leaves it alone without a tick.
  await dish(page, /Masala dosa/).click();
  await link(page, 'Set a price for all outlets').click();
  await page.getByRole('region', { name: 'Price on the menu' }).getByLabel('Dine-in').fill('150');
  await expect(page.getByRole('region', { name: 'Uses the menu price' })).toContainText(
    /Main.*₹140.*₹150/,
  );
  await expect(page.getByText('Keeps ₹160')).toBeVisible();
  await checked(page, 'all');
  await button(page, 'Save price').click();
  await expect(heading(page, 'Prices at Beach Road')).toBeVisible();
  await expect(dish(page, /Masala dosa.*Own price.*160/)).toBeVisible();

  // The order screen follows the outlet that is chosen at the top.
  await page.goto('/#/d/orders/pad');
  await expect(chooser(page)).toBeVisible();
  await chooser(page).selectOption({ label: 'Main' });
  await expect(page.getByRole('main')).toContainText('₹150');
  await expect(page.getByRole('main')).toContainText('Medu vada');
  await chooser(page).selectOption({ label: 'Beach Road' });
  await expect(page.getByRole('main')).toContainText('₹160');
  await expect(page.getByRole('main')).not.toContainText('Medu vada');
  await checked(page, 'pad');

  // Who works only there.
  await page.goto('/#/settings/staff');
  await button(page, /^Add/).first().click();
  await expect(page.getByLabel('Works at')).toBeVisible();
  await checked(page, 'works-at');

  // An order there, then it cannot close.
  const till = await deviceAt(browser, r, beach, 'Beach till');
  await signIn(till, WAITER);
  await till.goto('/#/d/orders/pad');
  await expect(heading(till, 'New order')).toBeVisible();
  await expect(chooser(till)).toBeHidden();
  await expect(till.getByRole('main')).not.toContainText('Medu vada');
  await button(till, 'Add Masala dosa').click();
  await button(till, /Review order/).click();
  await button(till, 'Send order').click();
  await expect
    .poll(async () => JSON.stringify(await call(till, '/api/docks/orders/orders?open=true')))
    .toContain('16000');

  await page.goto(`${outlets}/${beach}`);
  await button(page, 'Close outlet').click();
  await checked(page, 'close');
  await page.getByRole('dialog').getByRole('button', { name: 'Close outlet' }).click();
  await expect(heading(page, 'Not closed yet')).toBeVisible();
  await expect(page.getByRole('dialog')).toContainText(/open/);
  await checked(page, 'not-closed');
  await button(page, 'OK').click();

  await page.goto(compare);
  await expect(heading(page, 'Compare outlets')).toBeVisible();
  await expect(chooser(page)).toBeHidden();
  await expect(page.getByText('Nothing was sold on this day.')).toBeVisible();
  await checked(page, 'compare-empty');

  // Billed and paid there, it counts there.
  await signIn(till, CASHIER);
  await nav(till, 'Orders');
  await till
    .getByRole('main')
    .getByRole('link')
    .filter({ hasText: /Masala dosa|Counter|₹160/ })
    .first()
    .click();
  await button(till, 'Make bill').click();
  await button(till, 'Make bill for ₹168').click();
  await button(till, /^Take payment/).click();
  await button(till, 'Cash').click();
  await button(till, 'Exact').click();
  await button(till, 'Take ₹168').click();
  await expect(button(till, /^Take payment/)).toBeHidden();
  await page.reload();
  await expect(page.getByRole('row', { name: /Beach Road ₹168 1 ₹168/ })).toBeVisible();
  await checked(page, 'compare');
  await page.getByRole('main').getByRole('link', { name: 'Month' }).click();
  await expect(page.getByRole('row', { name: /Beach Road.*168/ })).toBeVisible();
});

test('a manager of one outlet sees that one, and the others see none of it', async ({
  page,
  browser,
}) => {
  test.setTimeout(240_000);
  const r = await shop(page);
  const beach = randomUUID();
  await post(page, '/api/docks/outlets', { id: beach, name: 'Beach Road' });
  const only = { ...person('Divya', 'manager', '3719'), outletId: beach };
  await post(page, '/api/staff', only);

  const there = await deviceAt(browser, r, beach, 'Beach till');
  await signIn(there, only);
  await there.goto(outlets);
  // Straight to their own, with no list and no way to rename or close.
  await expect(heading(there, 'Beach Road')).toBeVisible();
  await expect(there.getByText('Main', { exact: true })).toBeHidden();
  await expect(button(there, 'Close outlet')).toBeHidden();
  await expect(button(there, 'Rename')).toBeHidden();
  await checked(there, 'tied');
  await link(there, /^Prices and dishes/).click();
  await dish(there, /Filter coffee/).click();
  await expect(link(there, 'Set a price for all outlets')).toBeHidden();
  await there.getByLabel('Dine-in').fill('55');
  await button(there, 'Save').click();
  await expect(dish(there, /Filter coffee.*Own price.*55/)).toBeVisible();
  await there.goto('/#/settings');
  await expect(heading(there, 'Settings')).toBeVisible();
  await expect(link(there, /^Features/)).toBeHidden();
  await checked(there, 'tied-settings');
  // There is nothing to compare for who has one.
  await there.goto(compare);
  await expect(heading(there, 'Compare outlets')).toBeHidden();
  await expect(
    there
      .getByRole('navigation', { name: 'Main' })
      .getByRole('link', { name: 'Compare outlets', exact: true }),
  ).toBeHidden();

  // At the other outlet they are not among the names.
  const main = await deviceAt(browser, r, r.outletId, 'Main till');
  const names = main.getByRole('list', { name: 'Staff' });
  await expect(names.getByRole('button', { name: /^Farah/ })).toBeVisible();
  await expect(names.getByRole('button', { name: /^Divya/ })).toBeHidden();

  // A manager of all outlets prices each of them, and opens or closes none.
  await signIn(main, MANAGER);
  await main.goto(outlets);
  await expect(heading(main, 'Outlets')).toBeVisible();
  await expect(button(main, 'Add an outlet')).toBeHidden();
  await checked(main, 'manager');
  for (const who of [WAITER, CASHIER, KITCHEN]) {
    await signIn(main, who);
    await expect(
      main
        .getByRole('navigation', { name: 'Main' })
        .getByRole('link', { name: 'Compare outlets', exact: true }),
    ).toBeHidden();
    await main.goto(outlets);
    await expect(heading(main, 'Outlets')).toBeHidden();
  }
  await signIn(main, OWNER);
  await main.goto(outlets);
  await expect(list(main).getByRole('link')).toHaveCount(2);
});
