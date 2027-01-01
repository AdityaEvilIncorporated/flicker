import { expect, test, type Page } from '@playwright/test';
import {
  accessible,
  addMenu,
  button,
  CASHIER,
  go,
  heading,
  link,
  listed,
  nav,
  post,
  setUp,
  signIn,
  WAITER,
} from './till';

/** From a free table to a paid bill without the mouse, on the real server. */

test.use({ actionTimeout: 10_000, viewport: { width: 1366, height: 768 } });

const keys = async (page: Page, ...all: string[]) => {
  for (const key of all) await page.keyboard.press(key);
};
const search = (page: Page) => page.getByLabel('Find an item');
const items = (page: Page) => page.getByRole('list', { name: 'Items' });
const countOf = (page: Page, name: string) => page.getByLabel(new RegExp(`^\\d+ of ${name}$`));
const sheet = (page: Page) => page.getByRole('dialog');

async function shop(page: Page) {
  await setUp(page, 'menu,tables,orders,billing,payments');
  await addMenu(page);
  for (const name of ['T1', 'T2', 'T12']) {
    await post(page, '/api/docks/tables/tables', {
      id: crypto.randomUUID(),
      tables: [{ id: crypto.randomUUID(), name, sectionId: null, seats: 4 }],
    });
  }
  await post(page, '/api/docks/billing/tax', {
    regime: 'regular',
    typedTaxClass: 'gst_5',
    roundToRupee: true,
    discountLimitPercent: 10,
    serviceCharge: { percent: 5, taxClass: 'gst_5' },
  });
}

test('a table is seated, served, billed and paid by keyboard alone', async ({ page }) => {
  test.setTimeout(150_000);
  await shop(page);
  await signIn(page, WAITER);
  await expect(button(page, /^All/)).toBeVisible();

  // "1" is T1, although T12 has a 1 too.
  await keys(page, '1');
  await expect(page.getByLabel('Find a table')).toHaveValue('1');
  await expect(page.getByText('Enter opens T1')).toBeVisible();
  await accessible(page, 'keys-01-find-table');
  await keys(page, 'Enter');
  await expect(sheet(page)).toContainText('Table T1');
  await accessible(page, 'keys-02-seat');
  await keys(page, '3');
  await expect(heading(page, 'Table T1')).toBeVisible();
  await expect(page.getByRole('region', { name: 'Table T1' })).toContainText('3 guests');
  await accessible(page, 'keys-03-table');

  await keys(page, 'a');
  await expect(heading(page, 'T1')).toBeVisible();
  await expect(search(page)).toBeFocused();

  // A stray Enter adds nothing.
  await keys(page, 'Enter');
  await expect(button(page, /Review order/)).toBeHidden();
  await page.keyboard.type('2 md');
  await expect(items(page).getByRole('listitem')).toHaveCount(1);
  await accessible(page, 'keys-04-pad');
  await keys(page, 'Enter');
  await expect(countOf(page, 'Masala dosa')).toHaveText('2');
  await keys(page, '+');
  await expect(countOf(page, 'Masala dosa')).toHaveText('3');
  await keys(page, '-');
  await expect(countOf(page, 'Masala dosa')).toHaveText('2');

  // What is typed next takes the place of the last. A size, a flavour, two of them.
  await page.keyboard.type('lassi');
  await keys(page, 'Enter');
  await expect(sheet(page)).toBeVisible();
  await accessible(page, 'keys-05-choose');
  await keys(page, 'Enter');
  await expect(sheet(page)).toBeVisible();
  await keys(page, '2', '4', '+', 'Enter');
  await expect(sheet(page)).toBeHidden();
  await expect(search(page)).toBeFocused();

  // By weight, the digits are grams.
  await page.keyboard.type('burfi');
  await keys(page, 'Enter', 'b', '2', '5', '5', 'Backspace', '0', 'Enter');
  await expect(sheet(page)).toBeHidden();

  // The arrows go to another item.
  await page.keyboard.type('a');
  await keys(page, 'ArrowDown', 'ArrowUp');
  await expect(page.locator('li[data-marked]')).toHaveCount(1);

  await keys(page, 'Control+Enter');
  const order = page.getByRole('list', { name: 'Order' });
  await expect(order).toContainText('Large, Salted');
  await expect(order).toContainText('250 g');
  await accessible(page, 'keys-06-cart');
  // ₹280, ₹180 and ₹300.
  await expect(page.getByText('₹760')).toBeVisible();
  expect(await listed(page)).toHaveLength(0);
  await keys(page, 'Control+Enter');
  await expect(heading(page, 'Order taken')).toBeVisible();
  expect(await listed(page)).toHaveLength(1);
  await accessible(page, 'keys-07-sent');
  await keys(page, 'Escape');
  await expect(heading(page, 'Table T1')).toBeVisible();

  // The cashier starts on the order pad. A cashier seats nobody, so a free table only says so.
  await signIn(page, CASHIER);
  await nav(page, 'Tables');
  await expect(page.getByLabel('Find a table')).toBeVisible();
  await keys(page, '2');
  await expect(page.getByText('T2 is free')).toBeVisible();
  await keys(page, 'Enter', 'Control+a', '1', 'Enter');
  await expect(heading(page, 'Table T1')).toBeVisible();
  // The bill part comes a moment after the table.
  await expect(button(page, 'Make bill')).toBeVisible();
  await keys(page, 'm');
  await expect(button(page, /^Make bill for ₹/)).toBeVisible();
  await accessible(page, 'keys-08-bill');

  // The service charge needs the guest's yes. No key gives it.
  const before = await button(page, /^Make bill for ₹/).textContent();
  await keys(page, 's');
  await expect(sheet(page)).toContainText('Did the guest agree?');
  await keys(page, 'Control+Enter');
  await expect(sheet(page)).toBeVisible();
  await keys(page, 'Escape');
  await expect(sheet(page)).toBeHidden();
  await expect(button(page, /^Make bill for ₹/)).toHaveText(before ?? '');

  // A discount above the limit needs the manager's PIN, and no key goes round it.
  await keys(page, 'd');
  await page.getByLabel('Percent', { exact: true }).last().fill('50');
  await page.getByLabel('Reason').selectOption('Regular guest');
  await expect(page.getByText('Above 10% needs a manager.')).toBeVisible();
  await keys(page, 'Control+Enter', 'Enter');
  await expect(page.getByText('Above 10% needs a manager.')).toBeVisible();
  await link(page, 'Back').or(button(page, 'Back')).click();
  await expect(button(page, /^Make bill for ₹/)).toHaveText(before ?? '');

  await keys(page, 'Control+Enter');
  await expect(button(page, /^Take payment/)).toBeVisible();
  await keys(page, 'p');
  await expect(sheet(page)).toBeVisible();
  // Nothing is taken before it is said how.
  await keys(page, 'Control+Enter');
  await expect(sheet(page)).toBeVisible();
  await keys(page, 'c', 'e');
  await accessible(page, 'keys-09-take');
  await keys(page, 'Control+Enter');
  await expect(sheet(page)).toBeHidden();
  await expect(page.getByText('Paid', { exact: true }).first()).toBeVisible();
});

test('the list of keys, and switching the letters off', async ({ page }) => {
  test.setTimeout(120_000);
  await shop(page);
  await signIn(page, WAITER);
  await expect(button(page, /^All/)).toBeVisible();
  await keys(page, '?');
  await expect(sheet(page)).toContainText('Keyboard shortcuts');
  const menu = sheet(page).getByRole('region', { name: 'Go to' });
  await expect(menu).toContainText('New order');
  await accessible(page, 'keys-10-list');
  // A question that is open keeps the keys from the page behind it.
  await keys(page, 'n');
  await expect(sheet(page)).toBeVisible();

  await page.getByRole('switch', { name: 'Letter and number keys' }).click();
  await expect(menu).toBeHidden();
  await keys(page, 'Escape', 'n', '1', '?');
  await expect(sheet(page)).toBeHidden();
  await expect(button(page, /^All/)).toBeVisible();
  await expect(page.getByLabel('Find a table')).toHaveValue('');

  // It holds on this device, and the button brings them back.
  await page.reload();
  await signIn(page, WAITER);
  await button(page, 'Keyboard shortcuts').click();
  await page.getByRole('switch', { name: 'Letter and number keys' }).click();
  await keys(page, 'Escape', 'n');
  await expect(heading(page, 'New order')).toBeVisible();
  await expect(search(page)).toBeFocused();
  await page.keyboard.type('pad');
  await go(page, '#/d/orders/pad/quick');
  await expect(heading(page, 'Quick sell')).toBeVisible();
  await accessible(page, 'keys-11-quick');
  await keys(page, 'Escape');
  await expect(heading(page, 'New order')).toBeVisible();
});

test('a phone shows no keys and opens no keyboard by itself', async ({ browser }) => {
  test.setTimeout(120_000);
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  });
  const page = await context.newPage();
  await shop(page);
  await signIn(page, CASHIER);
  await nav(page, 'New order');
  await expect(items(page)).toBeVisible();
  await expect(search(page)).not.toBeFocused();
  await expect(button(page, 'Keyboard shortcuts')).toBeHidden();
  for (const cap of await page.locator('kbd').all()) await expect(cap).toBeHidden();
  await accessible(page, 'keys-12-phone');
  await context.close();
});
