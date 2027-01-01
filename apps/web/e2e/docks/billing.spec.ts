import { readFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';
import {
  accessible,
  add,
  addMenu,
  button,
  call,
  CASHIER,
  heading,
  KITCHEN,
  link,
  lookUp,
  MANAGER,
  nav,
  OWNER,
  ownerSignsIn,
  post,
  setUp,
  signIn,
  WAITER,
} from './till';

/** Bills in a real browser on the real server, by every role. */

test.use({ actionTimeout: 10_000 });

const PHONE = { width: 360, height: 780 };
const COMPUTER = { width: 1366, height: 768 };

/** On a small phone and on a computer. */
async function checked(page: Page, name: string) {
  await page.setViewportSize(COMPUTER);
  await accessible(page, `billing-${name}-1366`);
  await page.setViewportSize(PHONE);
  await accessible(page, `billing-${name}-360`);
}

const RULES = {
  regime: 'regular',
  typedTaxClass: 'gst_5',
  roundToRupee: true,
  discountLimitPercent: 10,
  serviceCharge: { percent: 5, taxClass: 'gst_5' },
};
const bills = '/#/d/billing/bills';
const toBill = (page: Page) => page.getByRole('list', { name: 'To bill' });
const made = (page: Page) => page.getByRole('list', { name: 'Bills', exact: true });
const paper = (page: Page) => page.getByRole('region', { name: /^Bill / });
const pin = async (page: Page, who: typeof MANAGER) => {
  await page.getByLabel('Manager', { exact: true }).selectOption({ label: who.name });
  for (const digit of who.pin) await button(page, digit).click();
};

/** Two dosas, a vada and three coffees: ₹490, and ₹515 with tax. */
async function takeOrder(page: Page) {
  await page.goto('/#/d/orders/pad');
  await expect(heading(page, 'New order')).toBeVisible();
  for (const name of ['Masala dosa', 'Medu vada', 'Filter coffee']) await add(page, name);
  await button(page, 'One more Masala dosa').click();
  for (let i = 0; i < 2; i++) await button(page, 'One more Filter coffee').click();
  await button(page, /Review order/).click();
  await button(page, 'Send order').click();
  await expect(heading(page, 'Order taken')).toBeVisible();
}

async function shop(page: Page, docks = 'menu,orders,billing') {
  await page.setViewportSize(PHONE);
  const r = await setUp(page, docks);
  await addMenu(page);
  await post(page, '/api/docks/billing/tax', RULES);
  return r;
}

test('the owner sets the tax, and until then no bill can be made', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize(PHONE);
  await setUp(page, 'menu,orders,billing');
  await signIn(page, CASHIER);
  await page.goto(`${bills}/new`);
  await expect(page.getByText('The tax is not set yet')).toBeVisible();
  await checked(page, 'tax-not-set');

  await signIn(page, OWNER);
  await page.goto(`${bills}/new`);
  await button(page, 'Set tax').click();
  await expect(page.getByText(/^08ABCDE1234F1Z/)).toBeVisible();
  // Nothing about a service charge is on by itself.
  const offer = page.getByRole('switch', { name: 'Offer a service charge' });
  await expect(offer).not.toBeChecked();
  await expect(page.getByLabel('Service charge', { exact: true })).toBeHidden();
  await offer.click();
  await expect(button(page, 'Save')).toBeDisabled();
  await page.getByLabel('Service charge', { exact: true }).fill('5');
  await checked(page, 'tax');
  await button(page, 'Save').click();
  await expect(page.getByText('Saved. It counts for new bills.')).toBeVisible();

  await signIn(page, CASHIER);
  await page.goto(bills);
  await page.goto(`${bills}/new`);
  await page.getByLabel('Item', { exact: true }).fill('Birthday cake');
  await page.getByLabel('Price', { exact: true }).fill('800');
  await button(page, 'Add item').click();
  await expect(button(page, 'Make bill for ₹840')).toBeVisible();
  await checked(page, 'typed');
  await button(page, 'Make bill for ₹840').click();
  await expect(paper(page)).toContainText('Birthday cake');
  await expect(paper(page)).toContainText('₹840');
  await expect(paper(page)).not.toContainText('Service charge');
  // The bill took the place of the form, so the arrow finds the list right behind it.
  await link(page, 'Back').click();
  await expect(page).toHaveURL(/#\/d\/billing\/bills$/);
  await expect(made(page)).toBeVisible();
});

test('a cashier bills an order, splits it, and corrects, refunds and voids with a PIN', async ({
  page,
}) => {
  test.setTimeout(240_000);
  await shop(page);
  await signIn(page, CASHIER);
  await takeOrder(page);
  await nav(page, 'Bills');
  await expect(toBill(page)).toContainText('6 items');
  await checked(page, 'list');
  await toBill(page).getByRole('button').click();
  await expect(button(page, 'Make bill for ₹515')).toBeVisible();
  await expect(page.getByText(/^Service charge \d/)).toBeHidden();
  await checked(page, 'make');

  // Up to ten percent alone, above it with a manager's PIN for exactly that amount.
  await button(page, 'Discount').click();
  await page.getByLabel('Percent', { exact: true }).fill('10');
  await expect(page.getByLabel('Manager', { exact: true })).toBeHidden();
  await page.getByLabel('Percent', { exact: true }).fill('20');
  await expect(page.getByLabel('Manager', { exact: true })).toBeVisible();
  await checked(page, 'discount-pin');
  await pin(page, { ...MANAGER, pin: '1111' });
  await expect(page.getByRole('alert')).toBeVisible();
  await pin(page, MANAGER);
  await expect(button(page, 'Make bill for ₹412')).toBeVisible();

  // The service charge only once the guest agreed.
  await button(page, 'Service charge').click();
  await expect(heading(page, 'Did the guest agree?')).toBeVisible();
  await checked(page, 'charge');
  await button(page, 'Leave it off').click();
  await expect(button(page, 'Make bill for ₹412')).toBeVisible();
  await button(page, 'Service charge').click();
  await button(page, 'Guest agreed, add it').click();
  await button(page, 'Make bill for ₹432').click();
  await expect(paper(page)).toContainText('₹432');
  await expect(paper(page)).toContainText('Service charge 5%');
  await checked(page, 'bill');

  await button(page, 'Take service charge off').click();
  await expect(paper(page)).toContainText('To pay');
  await expect(button(page, 'Take service charge off')).toBeHidden();

  await button(page, 'Split').click();
  await button(page, 'More people').click();
  await checked(page, 'split-equal');
  await button(page, 'Save split').click();
  const shares = page.getByRole('region', { name: 'Split between 3' });
  await expect(shares).toContainText('₹137.34');
  await button(page, 'Split').click();
  await button(page, 'By item').click();
  await expect(button(page, 'Save split')).toBeDisabled();
  await button(page, 'Person 1: 2× Masala dosa').click();
  await button(page, 'Person 2: 1× Medu vada').click();
  await button(page, 'Person 1: 3× Filter coffee').click();
  await button(page, 'Person 2: 3× Filter coffee').click();
  await checked(page, 'split-items');
  await button(page, 'Save split').click();
  await expect(page.getByRole('region', { name: 'Split between 2' })).toBeVisible();
  // The charge that came off has its credit note, so this bill stays.
  await expect(page.getByRole('region', { name: 'Credit notes' })).toContainText('Credit note C-');
  await expect(button(page, 'Correct')).toBeHidden();
  await expect(
    page.getByText(/^This bill has a credit note, so it cannot be corrected/),
  ).toBeVisible();
  await checked(page, 'credit-note');

  await takeOrder(page);
  await page.goto(bills);
  await toBill(page).getByRole('button').click();
  await button(page, 'Make bill for ₹515').click();
  await expect(paper(page)).toContainText('₹515');
  const wrong = page.url();
  await button(page, 'Correct').click();
  await expect(button(page, /^Next: manager/)).toBeVisible();
  await checked(page, 'correct');
  await button(page, /^Next: manager/).click();
  await checked(page, 'correct-pin');
  await pin(page, OWNER);
  await expect(page).not.toHaveURL(wrong);
  await expect(paper(page)).toContainText('₹515');
  const second = page.url();
  await page.goto(wrong);
  await expect(page.getByText(/Replaced .* by Kiran, approved by Meera/)).toBeVisible();
  await expect(button(page, 'Split')).toBeHidden();
  await checked(page, 'replaced');
  await page.getByRole('link', { name: /^See the new bill/ }).click();
  await expect(page).toHaveURL(second);

  await button(page, 'Refund').click();
  await button(page, 'Amount').click();
  await page.getByLabel('Amount', { exact: true }).fill('600');
  await expect(page.getByText('At most ₹515 is left on the bill.')).toBeVisible();
  await page.getByLabel('Amount', { exact: true }).fill('75');
  await checked(page, 'refund');
  await pin(page, MANAGER);
  await expect(page.getByRole('region', { name: 'Refunds' })).toContainText('₹440');
  const notes = page.getByRole('region', { name: 'Credit notes' });
  await expect(notes).toContainText(/Credit note C-[A-Z]\/\d{4}\/000002.*−₹75\.00/);
  await expect(paper(page)).toContainText('SAC 9963');
  await expect(button(page, 'Void')).toBeHidden();
  await checked(page, 'refunded');

  await takeOrder(page);
  await page.goto(bills);
  await toBill(page).getByRole('button').click();
  await button(page, 'Make bill for ₹515').click();
  await button(page, 'Void').click();
  await checked(page, 'void');
  await pin(page, MANAGER);
  await expect(page.getByText(/Voided .* by Kiran, approved by Farah/)).toBeVisible();
  await page.goto(bills);
  await expect(made(page).getByRole('listitem')).toHaveCount(4);
  // What is on a void bill can be billed again.
  await expect(toBill(page).getByRole('listitem')).toHaveCount(1);
  await checked(page, 'list-made');
});

test('each role sees what it may do', async ({ page, browser }) => {
  test.setTimeout(180_000);
  const r = await shop(page);
  await takeOrder(page);
  await signIn(page, MANAGER);
  await page.goto(bills);
  await toBill(page).getByRole('button').click();
  await button(page, 'Discount').click();
  await page.getByLabel('Percent', { exact: true }).fill('50');
  await expect(page.getByLabel('Manager', { exact: true })).toBeHidden();
  await button(page, 'Add discount').click();
  await button(page, 'Make bill for ₹257').click();
  await expect(paper(page)).toBeVisible();
  const url = page.url();
  await button(page, 'Refund').click();
  await expect(page.getByLabel('Manager', { exact: true })).toBeHidden();
  await page.goto(url);
  await button(page, 'Correct').click();
  await button(page, 'Replace with a bill for ₹515').click();
  await expect(paper(page)).toContainText('₹515');
  const now = page.url();

  await signIn(page, WAITER);
  await expect(page.getByRole('link', { name: /^Bills/ })).toBeHidden();
  await page.goto(bills);
  await expect(heading(page, /Open a bill from its table/)).toBeVisible();
  await expect(made(page)).toBeHidden();
  expect(await call(page, '/api/docks/billing/bills?limit=1')).not.toHaveProperty('bills');
  await page.goto(now);
  await expect(button(page, 'Split')).toBeVisible();
  for (const name of ['Correct', 'Refund', 'Void']) await expect(button(page, name)).toBeHidden();
  await checked(page, 'waiter');

  await signIn(page, KITCHEN);
  await page.goto(bills);
  await expect(paper(page)).toBeHidden();
  await expect(made(page)).toBeHidden();
  const refused = (await call(page, '/api/docks/billing/bills?limit=1')) as object;
  expect(refused).not.toHaveProperty('bills');

  // The owner's own browser is no till: it reads, voids and refunds, and makes no bill.
  const own = await browser.newContext({ viewport: PHONE });
  const mine = await own.newPage();
  await ownerSignsIn(mine, r);
  await mine.goto('/');
  await expect(mine.getByRole('navigation', { name: 'Main' })).toBeVisible();
  await mine.goto(now);
  await expect(button(mine, 'Void')).toBeVisible();
  await expect(button(mine, 'Correct')).toBeHidden();
  await button(mine, 'Void').click();
  await button(mine, 'Void bill').click();
  await expect(mine.getByText(/^Voided .* by the owner/)).toBeVisible();
  await mine.goto(bills);
  await expect(
    mine.getByText('Bills are made on a shared device of the restaurant.'),
  ).toBeVisible();
  await own.close();
});

test('a business guest gets a bill with their GSTIN, and a credit note for one dish', async ({
  page,
  browser,
}) => {
  test.setTimeout(240_000);
  const r = await shop(page);
  await signIn(page, CASHIER);
  await takeOrder(page);
  await page.goto(bills);
  await toBill(page).getByRole('button').click();
  await button(page, 'Business guest').click();
  const gstin = page.getByLabel('GSTIN', { exact: true });
  await gstin.fill('09AAAAA0000A1Z5');
  await page.getByLabel('Business name', { exact: true }).fill('Made Up Traders');
  await page.getByLabel('Address', { exact: true }).fill('12 Sample Road, Jaipur');
  await expect(page.getByText(/^Check this GSTIN/)).toBeVisible();
  await expect(button(page, 'Put on the bill')).toBeDisabled();
  await checked(page, 'buyer-wrong');
  await gstin.fill('09AAAAA0000A1Z0'.toLowerCase());
  await checked(page, 'buyer');
  await button(page, 'Put on the bill').click();
  await expect(page.getByText('Made Up Traders')).toBeVisible();
  await checked(page, 'buyer-draft');
  await button(page, 'Make bill for ₹515').click();
  await expect(paper(page)).toContainText('GSTIN 09AAAAA0000A1Z0');
  await checked(page, 'buyer-bill');
  const url = page.url();

  // On paper there is the bill alone.
  await page.emulateMedia({ media: 'screen', colorScheme: 'light' });
  const ink = await paper(page).evaluate((e) => getComputedStyle(e).color);
  // Also from a device in dark mode, whose light letters nobody could read there.
  await page.emulateMedia({ media: 'screen', colorScheme: 'dark' });
  await expect(paper(page)).not.toHaveCSS('color', ink);
  await page.emulateMedia({ media: 'print', colorScheme: 'dark' });
  await expect(paper(page)).toHaveCSS('color', ink);
  await expect(paper(page)).toBeVisible();
  await expect(button(page, 'Refund')).toBeHidden();
  await expect(link(page, 'Back')).toBeHidden();
  await page.setViewportSize(COMPUTER);
  await expect(made(page)).toBeHidden();
  await page.emulateMedia({ media: null, colorScheme: null });
  await page.setViewportSize(PHONE);

  // One of the two dosas: ₹140 and its tax.
  await button(page, 'Refund').click();
  await button(page, 'Items').click();
  await button(page, 'More 2× Masala dosa').click();
  await expect(page.getByText('₹147.00 back')).toBeVisible();
  await checked(page, 'refund-items');
  await pin(page, MANAGER);
  await expect(page.getByRole('region', { name: 'Refunds' })).toContainText('₹368');
  const why = page.getByText(/^This bill has a refund, so it cannot be corrected or voided/);
  await why.scrollIntoViewIfNeeded();
  await checked(page, 'refunded-item');
  await link(page, /^Credit note C-/).click();
  const note = page.getByRole('region', { name: /^Credit note C-/ });
  await expect(note).toContainText('From 2× Masala dosa₹140.00');
  await expect(note).toContainText('CGST 2.5% on ₹140.00₹3.50');
  await expect(note).toContainText('Total given back₹147');
  await expect(note).toContainText('09AAAAA0000A1Z0');
  await expect(note).toContainText(/For bill [A-Z]\/\d{4}\/000001 of/);
  await checked(page, 'note');
  await page.evaluate(() => {
    window.print = () => (document.title = 'printed');
  });
  await button(page, 'Print or save as PDF').click();
  await expect(page).toHaveTitle('printed');
  await page.emulateMedia({ media: 'print' });
  await expect(button(page, 'Print or save as PDF')).toBeHidden();
  await expect(note).toBeVisible();
  await page.emulateMedia({ media: null });

  // The rest of the bill goes back with its rounding, and then nothing is left.
  await page.goto(`${url}/refund`);
  await button(page, 'Items').click();
  await button(page, 'More 2× Masala dosa').click();
  await expect(button(page, 'More 2× Masala dosa')).toBeDisabled();
  await button(page, 'More 1× Medu vada').click();
  for (let i = 0; i < 3; i++) await button(page, 'More 3× Filter coffee').click();
  await pin(page, MANAGER);
  await expect(page.getByRole('region', { name: 'Refunds' })).toContainText('Left₹0');
  await expect(button(page, 'Refund')).toBeDisabled();

  // The month's numbers are for the owner and managers.
  const numbers = '/#/d/billing/numbers';
  await page.goto(numbers);
  await expect(page.getByLabel('Month', { exact: true })).toBeHidden();
  const refused = (await call(page, '/api/docks/billing/numbers/used?month=2026-12')) as object;
  expect(refused).not.toHaveProperty('series');
  await signIn(page, MANAGER);
  await page.goto(numbers);
  await expect(page.getByRole('region', { name: /^Bills / })).toContainText('Made1');
  await expect(page.getByRole('region', { name: /^Credit notes / })).toContainText('Given2');
  await checked(page, 'numbers');
  const [file] = await Promise.all([
    page.waitForEvent('download'),
    link(page, 'Download for your accountant').click(),
  ]);
  expect(file.suggestedFilename()).toMatch(/^bill-numbers-\d{4}-\d{2}\.csv$/);
  const text = await readFile(await file.path(), 'utf8');
  expect(text).toMatch(/Bills,[A-Z]\/\d{4}\/000001,[A-Z]\/\d{4}\/000001,1,0,/);
  expect(text).toMatch(/Credit notes,C-[A-Z]\/\d{4}\/000001,C-[A-Z]\/\d{4}\/000002,2,0,/);

  const own = await browser.newContext({ viewport: PHONE });
  const mine = await own.newPage();
  await ownerSignsIn(mine, r);
  await mine.goto('/');
  await expect(mine.getByRole('navigation', { name: 'Main' })).toBeVisible();
  await mine.goto(numbers);
  await expect(mine.getByRole('region', { name: /^Bills / })).toContainText('Made1');
  await mine.goto(url);
  await link(mine, /^Credit note C-.*000001/).click();
  await expect(mine.getByRole('region', { name: /^Credit note C-/ })).toContainText('₹147');
  await own.close();
});

test('a table gets one bill for all its orders, and another for what came later', async ({
  page,
}) => {
  test.setTimeout(180_000);
  await shop(page, 'menu,orders,tables,billing');
  const id = crypto.randomUUID();
  await post(page, '/api/docks/tables/tables', {
    id: crypto.randomUUID(),
    tables: [{ id, name: 'T-3', sectionId: null, seats: 4, shape: 'square' }],
  });
  const order = async (name: string) => {
    await page.goto(`/#/d/orders/pad/table/${id}`);
    await expect(heading(page, 'T-3')).toBeVisible();
    await add(page, name);
    await button(page, /Review order/).click();
    await button(page, 'Send order').click();
    await expect(heading(page, 'Order taken')).toBeVisible();
  };
  await order('Masala dosa');
  await order('Medu vada');
  await signIn(page, CASHIER);
  await page.goto(bills);
  await expect(toBill(page).getByRole('listitem')).toHaveCount(1);
  await button(page, 'Make bill for T-3').click();
  await expect(button(page, 'Make bill for ₹226')).toBeVisible();
  await button(page, 'Make bill for ₹226').click();
  await expect(paper(page)).toContainText('T-3');
  await order('Filter coffee');
  await page.goto(bills);
  await expect(toBill(page)).toContainText('1 item');
  await button(page, 'Make bill for T-3').click();
  await button(page, 'Make bill for ₹47').click();
  await expect(paper(page)).toContainText('₹47');
  await link(page, 'Back').first().click();
  await expect(made(page).getByRole('listitem')).toHaveCount(2);
  await expect(page.getByText('Nothing to bill.')).toBeVisible();
});

test('while read-only, an open order is billed and finished, and nothing new begins', async ({
  page,
}) => {
  test.setTimeout(120_000);
  const { tenantId } = await shop(page);
  await signIn(page, CASHIER);
  await takeOrder(page);
  await lookUp(`/read-only?id=${tenantId}&dock=orders`);
  await lookUp(`/read-only?id=${tenantId}&dock=billing`);
  // Loaded again, so that the app asks which features are on. That locks the screen.
  await page.goto('/');
  await signIn(page, CASHIER);
  await nav(page, 'Bills');
  await expect(toBill(page)).toContainText('6 items');
  await expect(button(page, 'Bill without an order')).toBeHidden();
  await checked(page, 'read-only');
  await toBill(page).getByRole('button').click();
  await button(page, 'Make bill for ₹515').click();
  await expect(paper(page)).toContainText('₹515');
  await button(page, 'Split').click();
  await button(page, 'Save split').click();
  await expect(page.getByRole('region', { name: 'Split between 2' })).toBeVisible();
  // Finished: a correction adds no service charge to it, and says why.
  await button(page, 'Correct').click();
  await button(page, 'Service charge').click();
  await button(page, 'Guest agreed, add it').click();
  await button(page, /^Next: manager/).click();
  await pin(page, MANAGER);
  await expect(page.getByRole('alert')).toContainText('Billing is read-only');
  await page.goto(`${bills}/new`);
  await expect(page.getByLabel('Item', { exact: true })).toBeHidden();
});
