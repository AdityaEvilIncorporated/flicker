import { readFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';
import {
  accessible,
  add,
  addMenu,
  button,
  call,
  CASHIER,
  go,
  heading,
  KITCHEN,
  link,
  MANAGER,
  post,
  setUp,
  signIn,
  WAITER,
} from './till';

/** Expenses, customers who pay later and the accountant's files, by each role on the real server. */

test.use({ actionTimeout: 10_000 });

const PHONE = { width: 360, height: 780 };
const COMPUTER = { width: 1366, height: 768 };

async function checked(page: Page, name: string) {
  await page.setViewportSize(COMPUTER);
  await accessible(page, `accounts-${name}-1366`);
  await page.setViewportSize(PHONE);
  await accessible(page, `accounts-${name}-360`);
}
const list = (page: Page, name: string) => page.getByRole('list', { name, exact: true });
const payment = (page: Page) => page.getByRole('region', { name: 'Payment', exact: true });
const account = (page: Page) => page.getByRole('region', { name: 'On account', exact: true });
const sheet = (page: Page) => page.getByRole('dialog');

async function shop(page: Page) {
  await page.setViewportSize(PHONE);
  const r = await setUp(page, 'menu,orders,billing,payments,accounts');
  await addMenu(page);
  await post(page, '/api/docks/billing/tax', {
    ...{ regime: 'regular', typedTaxClass: 'gst_5', roundToRupee: true },
    ...{ discountLimitPercent: 10, serviceCharge: null },
  });
  await signIn(page, MANAGER);
  return r;
}

/** One dosa at the counter: ₹140, and ₹147 with tax. */
async function billDosa(page: Page) {
  await page.goto('/#/d/orders/pad');
  await expect(heading(page, 'Counter')).toBeVisible();
  await add(page, 'Masala dosa');
  await button(page, /Review order/).click();
  await button(page, 'Send order').click();
  await button(page, 'Make bill').click();
  await button(page, 'Make bill for ₹147').click();
  await expect(page.getByRole('region', { name: /^Bill / })).toContainText('₹147');
}

test('a manager writes down expenses with a receipt, and the month shows what is left', async ({
  page,
}) => {
  test.setTimeout(240_000);
  await shop(page);
  await page.goto('/#/d/accounts/expenses');
  await expect(page.getByText('Nothing spent this month')).toBeVisible();
  await checked(page, 'expenses-empty');
  await link(page, 'Add an expense').click();
  await page.getByLabel('Amount').fill('sixty');
  await button(page, 'Repairs').click();
  await button(page, 'Cash').click();
  await expect(button(page, 'Save expense')).toBeDisabled();
  await page.getByLabel('Amount').fill('60.50');
  await page.getByLabel('Note').fill('Fridge door');
  await checked(page, 'expense-new');
  // A photo of this very screen stands in for the receipt.
  const receipt = { name: 'receipt.png', mimeType: 'image/png', buffer: await page.screenshot() };
  await page.getByLabel('Photo file').setInputFiles(receipt);
  await expect(page.getByRole('img', { name: 'The receipt' })).toBeVisible();
  await button(page, 'Save expense').click();
  await expect(list(page, 'Expenses')).toContainText('₹60.50');

  await link(page, 'Add an expense').click();
  await page.getByLabel('Amount').fill('20');
  await button(page, 'Rent').click();
  await button(page, 'Bank transfer').click();
  await button(page, 'Save expense').click();
  await expect(list(page, 'Expenses').getByRole('listitem')).toHaveCount(2);
  await checked(page, 'expenses');
  await button(page, /^Repairs/).click();
  const photo = sheet(page).getByRole('img', { name: /The receipt/ });
  await expect
    .poll(() => photo.evaluate((i: HTMLImageElement) => i.naturalWidth))
    .toBeGreaterThan(100);
  await checked(page, 'expense');
  await button(page, 'Close').click();
  await button(page, /^Rent/).click();
  await button(page, 'Take back').click();
  await expect(sheet(page).getByRole('button', { name: 'Take back' })).toBeDisabled();
  await button(page, 'Typed twice').click();
  await checked(page, 'expense-back');
  await sheet(page).getByRole('button', { name: 'Take back' }).click();
  await expect(list(page, 'Expenses')).toContainText('taken back');

  await billDosa(page);
  await page.goto('/#/d/accounts/month');
  await expect(page.getByRole('heading', { name: 'Estimated profit' })).toBeVisible();
  // ₹140 without tax, less ₹60.50. The ₹7 of tax is nobody's income.
  await expect(page.getByText('₹79.50').first()).toBeVisible();
  await expect(page.getByText(/₹7 of tax/)).toBeVisible();
  await checked(page, 'month');

  await link(page, 'Files for the accountant').click();
  await expect(page.getByText(/does not file tax returns. An accountant must check/)).toBeVisible();
  await checked(page, 'files');
  const saved = async (name: string) => {
    const [file] = await Promise.all([page.waitForEvent('download'), button(page, name).click()]);
    return [file.suggestedFilename(), await readFile(await file.path(), 'utf8')] as const;
  };
  const [gstName, gst] = await saved('Download');
  expect(gstName).toMatch(/^GSTR1-\d{4}-\d{2}\.json$/);
  expect(JSON.parse(gst)).toMatchObject({ b2cs: [{ rt: 5, txval: 140, camt: 3.5, samt: 3.5 }] });
  const [tallyName, tally] = await saved('Vouchers');
  expect(tallyName).toMatch(/vouchers\.xml$/);
  expect(tally).toContain('Fridge door');
  expect((await saved('Ledgers'))[1]).toContain('<PARENT>Sales Accounts</PARENT>');
  // The way back leads to the month.
  await link(page, 'Back').click();
  await expect(page.getByRole('heading', { name: 'Estimated profit' })).toBeVisible();
});

test('a cashier puts a bill on an account, above the limit with a PIN, and the customer pays later', async ({
  page,
}) => {
  test.setTimeout(240_000);
  await shop(page);
  await page.goto('/#/d/accounts/customers');
  await expect(page.getByText('Nobody pays later yet')).toBeVisible();
  await checked(page, 'customers-empty');
  await link(page, 'Add a customer').click();
  await page.getByLabel(/^Name, or whole/).fill('Sample Office');
  await button(page, 'Find').click();
  await expect(page.getByText('Nobody like that on your list.')).toBeVisible();
  await button(page, 'Somebody new').click();
  await expect(page.getByLabel('Name', { exact: true })).toHaveValue('Sample Office');
  await checked(page, 'customer-new');
  await button(page, 'Next').click();
  await page.getByLabel('May owe up to').fill('200');
  await checked(page, 'customer-limit');
  await button(page, 'Save').click();
  await expect(heading(page, 'Sample Office')).toBeVisible();

  await signIn(page, CASHIER);
  await billDosa(page);
  await button(page, 'Put on a customer’s account').click();
  await page.getByLabel('Customer', { exact: true }).selectOption({ label: 'Sample Office' });
  await expect(page.getByText('Sample Office can still owe ₹200.')).toBeVisible();
  await checked(page, 'put');
  await button(page, 'Sample Office pays later').click();
  await expect(account(page)).toContainText('pays ₹147 later');
  await expect(payment(page)).toContainText('₹147 is on a customer’s account');
  await expect(payment(page).getByText('Paid', { exact: true })).toBeHidden();
  await expect(button(page, /^Take payment/)).toBeHidden();
  await expect(button(page, /^Take off/)).toBeHidden();
  await checked(page, 'bill');

  await billDosa(page);
  await button(page, 'Put on a customer’s account').click();
  await page.getByLabel('Customer', { exact: true }).selectOption({ label: 'Sample Office' });
  await expect(page.getByText(/More than that needs a manager/)).toBeVisible();
  await button(page, 'Sample Office pays later').click();
  await page.getByLabel('Manager', { exact: true }).selectOption({ label: MANAGER.name });
  await checked(page, 'pin');
  for (const digit of '1111') await button(page, digit).click();
  await expect(sheet(page).getByRole('alert')).toBeVisible();
  for (const digit of MANAGER.pin) await button(page, digit).click();
  await expect(account(page)).toContainText('pays ₹147 later');

  await signIn(page, MANAGER);
  await page.goto('/#/d/accounts/customers');
  await expect(list(page, 'Customers')).toContainText('₹294');
  await checked(page, 'customers');
  await link(page, /^Sample Office/).click();
  await expect(page.getByText(/allowed by Farah/)).toBeVisible();
  await checked(page, 'customer');
  await button(page, 'They paid').click();
  await page.getByLabel('Amount').fill('300');
  await expect(page.getByText('They owe ₹294.')).toBeVisible();
  await page.getByLabel('Amount').fill('200');
  await button(page, 'Cash').click();
  await checked(page, 'paid');
  await button(page, 'Save payment').click();
  await expect(page.getByText('₹94', { exact: true })).toBeVisible();
  await button(page, /^Take back Paid by Cash/).click();
  await button(page, 'Wrong amount').click();
  await sheet(page).getByRole('button', { name: 'Take back' }).click();
  await expect(page.getByText('₹294', { exact: true })).toBeVisible();
  await button(page, 'Change limit').click();
  await page.getByLabel('May owe up to').fill('500');
  await button(page, 'Save limit').click();
  await expect(page.getByText('owed, of at most ₹500')).toBeVisible();

  // The manager takes the last bill off again, and it is to pay.
  await link(page, /^Bill /)
    .first()
    .click();
  await button(page, /^Take off the account/).click();
  await checked(page, 'take-off');
  await button(page, 'Take off').click();
  await expect(button(page, 'Take payment, ₹147')).toBeVisible();
});

test('a cashier, a waiter and a cook see no accounts', async ({ page }) => {
  test.setTimeout(120_000);
  await shop(page);
  for (const who of [CASHIER, WAITER, KITCHEN]) {
    await signIn(page, who);
    await go(page, '#/');
    await expect(link(page, /^Accounts|^Expenses|^Paying later/)).toHaveCount(0);
    for (const path of ['month?month=2026-12', 'expenses?month=2026-12', 'customers']) {
      expect(await call(page, `/api/docks/accounts/${path}`)).toMatchObject({
        error: { code: 'FORBIDDEN' },
      });
    }
  }
});
