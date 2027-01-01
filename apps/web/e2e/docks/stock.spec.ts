import { expect, test, type Page } from '@playwright/test';
import {
  accessible,
  add,
  addMenu,
  button,
  call,
  CASHIER,
  comeBack,
  go,
  heading,
  KITCHEN,
  link,
  lookUp,
  MANAGER,
  OWNER,
  setUp,
  signIn,
  WAITER,
} from './till';

/** Purchases, counts, wastage and recipes, by each role in a real browser on the real server. */

test.use({ actionTimeout: 10_000 });

const PHONE = { width: 360, height: 780 };
const COMPUTER = { width: 1366, height: 768 };
const LIST = '/#/d/stock/list';

async function checked(page: Page, name: string) {
  await page.setViewportSize(COMPUTER);
  await accessible(page, `stock-${name}-1366`);
  await page.setViewportSize(PHONE);
  await accessible(page, `stock-${name}-360`);
}
const list = (page: Page, name: string) => page.getByRole('list', { name, exact: true });
const row = (page: Page, in_: string, name: string) =>
  list(page, in_).getByRole('listitem').filter({ hasText: name });
/** Item names and amounts, as a manager would have them. */
async function addItems(
  page: Page,
  items: readonly [name: string, unit: string, amount: number][],
) {
  for (const [name, unit, amount] of items) {
    await call(page, '/api/docks/stock/items', { name, unit, low: null, amount });
  }
}
async function shop(page: Page, docks = 'stock') {
  await page.setViewportSize(PHONE);
  const r = await setUp(page, docks);
  await signIn(page, MANAGER);
  return r;
}

test('a manager starts a list, buys, and takes a wrong purchase back', async ({ page }) => {
  test.setTimeout(240_000);
  await shop(page);
  await page.goto(LIST);
  await expect(page.getByText('Nothing on the list yet')).toBeVisible();
  await checked(page, 'empty');
  await link(page, 'Add an item').click();
  await page.getByLabel('Name').fill('Ghee');
  await page.getByLabel(/^Tell me/).fill('5');
  await page.getByLabel(/^In stock now/).fill('four');
  await expect(button(page, 'Add item')).toBeDisabled();
  await page.getByLabel(/^In stock now/).fill('3.8');
  await checked(page, 'new');
  await button(page, 'Add item').click();
  await expect(row(page, 'Items', 'Ghee')).toContainText('3.8 kg');
  await expect(row(page, 'Items', 'Ghee')).toContainText('Low, the mark is 5 kg');

  await go(page, '#/');
  await expect(link(page, 'Ghee is low')).toBeVisible();
  await expect(link(page, /^Stock/)).toContainText('1 low');
  await link(page, /^Purchases/).click();
  await checked(page, 'no-purchases');
  await link(page, 'Add a purchase').click();
  await page.getByLabel('Supplier').fill('Sample Traders');
  await page.getByLabel('Bill number').fill('ST-1042');
  await button(page, 'Add an item').click();
  await page.getByLabel('What').selectOption({ label: 'Ghee' });
  await page.getByLabel(/^How much/).fill('5');
  await page.getByLabel('Price for all of it').fill('3000');
  await button(page, 'Add item').click();
  await button(page, 'Add an item').click();
  await page.getByLabel('What').selectOption({ label: 'Something new' });
  await page.getByLabel('Name').fill('Milk');
  await page.getByLabel('Counted in').selectOption({ label: 'Litres (L)' });
  await page.getByLabel(/^How much/).fill('40');
  await page.getByLabel('Price for all of it').fill('2,400.50');
  await checked(page, 'purchase-line');
  await button(page, 'Add item').click();
  await expect(page.getByText('₹5,400.50')).toBeVisible();
  await checked(page, 'purchase-new');
  await button(page, 'Save purchase').click();
  await expect(heading(page, 'Sample Traders')).toBeVisible();
  await expect(page.getByText(/by Farah/)).toBeVisible();
  await checked(page, 'purchase');

  await page.goto(LIST);
  await expect(row(page, 'Items', 'Ghee')).toContainText('8.8 kg');
  await expect(row(page, 'Items', 'Milk')).toContainText('40 L');
  await checked(page, 'list');
  await page.goto('/#/d/stock/purchases');
  await checked(page, 'purchases');
  await link(page, /^Sample Traders/).click();
  await button(page, 'Take back').click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('button', { name: 'Take back' })).toBeDisabled();
  await button(page, 'Typed twice').click();
  await checked(page, 'take-back');
  await dialog.getByRole('button', { name: 'Take back' }).click();
  await expect(page.getByText(/^Taken back .*by Farah: Typed twice/)).toBeVisible();
  await expect(button(page, 'Take back')).toBeHidden();

  await page.goto(LIST);
  await link(page, /^Ghee/).click();
  await expect(page.getByText('3.8 kg', { exact: true }).first()).toBeVisible();
  await expect(page.getByRole('region', { name: 'History' })).toContainText('−5 kg');
  await checked(page, 'item');
  await button(page, 'Change item').click();
  await page.getByLabel('Name').fill('Cow ghee');
  await checked(page, 'item-change');
  await button(page, 'Save item').click();
  await expect(heading(page, 'Cow ghee')).toBeVisible();
  await button(page, 'Change item').click();
  await button(page, 'Take off the list').click();
  await button(page, 'Take it off').click();
  await expect(row(page, 'Items', 'Milk')).toBeVisible();
  await expect(row(page, 'Items', 'Cow ghee')).toBeHidden();
});

test('a cook counts and records wastage, also without internet, and sees no price', async ({
  page,
  context,
}) => {
  test.setTimeout(240_000);
  const r = await shop(page);
  await addItems(
    page,
    [
      ['Rice', 'kg', 18],
      ['Eggs', 'piece', 60],
    ].map(([name, unit, n]) => [
      String(name),
      String(unit),
      Number(n) * (unit === 'kg' ? 1_000_000 : 1_000),
    ]),
  );
  const { items } = (await call(page, '/api/docks/stock/items')) as { items: { id: string }[] };
  const [eggs, rice] = items;
  await call(page, '/api/docks/stock/purchases', {
    ...{ supplier: 'Sample Traders', billNumber: null },
    day: new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10),
    lines: [{ itemId: rice?.id, amount: 1_000_000, pricePaise: 6_000 }],
  });

  await signIn(page, KITCHEN);
  await go(page, '#/');
  await expect(link(page, /^Purchases/)).toBeHidden();
  await expect(link(page, /^Recipes/)).toBeHidden();
  await page.goto(LIST);
  await expect(link(page, 'Add an item')).toBeHidden();
  await checked(page, 'cook-list');
  await link(page, 'Count stock').click();
  await page.getByLabel('Rice, in kg').fill('18.5');
  await expect(page.getByText('Expected 19 kg, 0.5 kg missing')).toBeVisible();
  // A locked screen or another page does not lose a half-done count.
  await page.goto(LIST);
  await link(page, 'Count stock').click();
  await expect(page.getByLabel('Rice, in kg')).toHaveValue('18.5');
  await page.getByLabel('Eggs, in pcs').fill('lots');
  await expect(button(page, 'Correct 1 amount')).toBeDisabled();
  await page.getByLabel('Eggs, in pcs').fill('');
  await checked(page, 'count');
  await button(page, 'Save count, 1 of 2').click();
  await expect(row(page, 'Items', 'Rice')).toContainText('18.5 kg');

  await context.setOffline(true);
  await link(page, 'Record wastage').click();
  await page.getByLabel('What').selectOption({ label: 'Rice' });
  await button(page, 'g').click();
  await page.getByLabel('How much, in g').fill('500');
  await button(page, 'Burnt').click();
  await checked(page, 'waste');
  await button(page, 'Save wastage').click();
  await expect(row(page, 'Items', 'Rice')).toContainText('18 kg');
  await link(page, 'Count stock').click();
  await page.getByLabel('Eggs, in pcs').fill('58');
  await button(page, 'Save count, 1 of 2').click();
  await expect(row(page, 'Items', 'Eggs')).toContainText('58 pcs');
  await checked(page, 'offline');
  await context.setOffline(false);
  await comeBack(page);
  await expect(page.getByText('What you saved here sends')).toBeHidden({ timeout: 60_000 });
  const read = async (id: string | undefined) =>
    (await call(page, `/api/docks/stock/items/${id}`)) as {
      item: { amount: number };
      moves: { kind: string }[];
    };
  expect((await read(rice?.id)).item.amount).toBe(18_000_000);
  expect((await read(rice?.id)).moves.filter((one) => one.kind === 'wasted')).toHaveLength(1);
  expect((await read(eggs?.id)).item.amount).toBe(58_000);
  await link(page, 'What was wasted').click();
  await expect(row(page, 'Wasted', 'Burnt')).toContainText('0.5 kg');
  await expect(page.getByText('₹')).toHaveCount(0);

  await signIn(page, MANAGER);
  await page.goto(`${LIST}/wasted`);
  await expect(page.getByText('₹30').first()).toBeVisible();
  await checked(page, 'wasted');

  for (const who of [WAITER, CASHIER]) {
    await signIn(page, who);
    await go(page, '#/');
    await expect(link(page, /^Stock/)).toBeHidden();
    await page.goto(LIST);
    await expect(heading(page, 'Stock')).toBeHidden();
  }
  await lookUp(`/read-only?id=${r.tenantId}&dock=stock`);
  await signIn(page, OWNER);
  await page.goto(LIST);
  await expect(row(page, 'Items', 'Rice')).toBeVisible();
  await expect(link(page, 'Count stock')).toBeHidden();
  await expect(link(page, 'Add an item')).toBeHidden();
});

test('a recipe takes out what an order uses, and a file fills the list', async ({ page }) => {
  test.setTimeout(240_000);
  await shop(page, 'stock,menu,orders');
  await addMenu(page);
  await page.goto(`${LIST}/file`);
  const text =
    'Item,Unit,In stock,Low level\nDosa batter,kg,10,2\nPotato,,8,1\nGhee,kg,some,1\nghee,kg,1,1';
  const choose = (body: string) =>
    page.locator('input[type=file]').setInputFiles({
      ...{ name: 'stock.csv', mimeType: 'text/csv', buffer: Buffer.from(body) },
    });
  await choose('Dosa,140\nVada,60');
  await expect(page.getByRole('alert')).toContainText('No items were found');
  await choose(text);
  await expect(page.getByText('1 item ready, 2 to correct')).toBeVisible();
  await page.getByLabel('Unit of Potato').selectOption({ label: 'kg' });
  await checked(page, 'file');
  await page.getByLabel('In stock of Ghee').fill('4');
  await button(page, 'Add 3 items').click();
  await expect(row(page, 'Items', 'Potato')).toContainText('8 kg');

  await link(page, 'Recipes').click();
  await checked(page, 'recipes');
  await link(page, /^Masala dosa/).click();
  await page.getByLabel('Add an item').selectOption({ label: 'Dosa batter' });
  await page.getByLabel('Dosa batter, in g').fill('150');
  await page.getByLabel('Add an item').selectOption({ label: 'Potato' });
  await expect(button(page, 'Save recipe')).toBeDisabled();
  await page.getByLabel('Potato, in g').fill('100');
  await checked(page, 'recipe');
  await button(page, 'Save recipe').click();
  await expect(link(page, /^Masala dosa/)).toContainText('Uses 2 items');

  await page.goto('/#/d/orders/pad');
  await add(page, 'Masala dosa');
  await button(page, 'One more Masala dosa').click();
  await button(page, /Review order/).click();
  await button(page, 'Send order').click();
  await expect(heading(page, 'Order taken')).toBeVisible();
  // At the counter an order counts once it is paid.
  await button(page, 'Mark ₹280 as paid').click();
  await expect(page.getByText('Marked as paid')).toBeVisible();
  await page.goto(LIST);
  await expect(row(page, 'Items', 'Dosa batter')).toContainText('9.7 kg', { timeout: 20_000 });
  await expect(row(page, 'Items', 'Potato')).toContainText('7.8 kg');
  await link(page, /^Potato/).click();
  await expect(page.getByRole('region', { name: 'Used by orders' })).toContainText('0.2 kg');
  await checked(page, 'item-used');
});
