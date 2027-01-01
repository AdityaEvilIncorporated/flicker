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
  MANAGER,
  OWNER,
  post,
  setUp,
  signIn,
  WAITER,
} from './till';

/** Taking the money for a bill, in a real browser on the real server, by every role. */

test.use({ actionTimeout: 10_000 });

const PHONE = { width: 360, height: 780 };
const COMPUTER = { width: 1366, height: 768 };

async function checked(page: Page, name: string) {
  await page.setViewportSize(COMPUTER);
  await accessible(page, `payments-${name}-1366`);
  await page.setViewportSize(PHONE);
  await accessible(page, `payments-${name}-360`);
}

const day = '/#/d/payments/day';
const bills = '/#/d/billing/bills';
const paper = (page: Page) => page.getByRole('region', { name: /^Bill / });
const payment = (page: Page) => page.getByRole('region', { name: 'Payment', exact: true });
const taken = (page: Page) => page.getByRole('list', { name: 'Payments', exact: true });
const pin = async (page: Page, who: typeof MANAGER) => {
  await page.getByLabel('Manager', { exact: true }).selectOption({ label: who.name });
  for (const digit of who.pin) await button(page, digit).click();
};

async function shop(page: Page) {
  await page.setViewportSize(PHONE);
  const r = await setUp(page, 'menu,orders,billing,payments');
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

/** One dosa at the counter: ₹140, and ₹147 with tax. */
async function billDosa(page: Page) {
  await page.goto('/#/d/orders/pad');
  await expect(heading(page, 'New order')).toBeVisible();
  await add(page, 'Masala dosa');
  await button(page, /Review order/).click();
  await button(page, 'Send order').click();
  await expect(heading(page, 'Order taken')).toBeVisible();
  await expect(button(page, /as paid$/)).toBeHidden();
  await button(page, 'Make bill').click();
  await button(page, 'Make bill for ₹147').click();
  await expect(paper(page)).toContainText('₹147');
}

test('a cashier takes a split bill in cash and by UPI, and a manager takes one payment back', async ({
  page,
}) => {
  test.setTimeout(240_000);
  await shop(page);
  await page.goto('/#/d/payments/upi');
  await page.getByLabel('Your UPI ID').fill('not a upi id');
  await expect(button(page, 'Save')).toBeDisabled();
  await page.getByLabel('Your UPI ID').fill('madeup@okbank');
  await checked(page, 'upi-id');
  await button(page, 'Save').click();
  await expect(page.getByText('Saved', { exact: true })).toBeVisible();

  await signIn(page, CASHIER);
  await billDosa(page);
  await button(page, 'Split').click();
  await button(page, 'Save split').click();
  await expect(page.getByRole('region', { name: 'Split between 2' })).toBeVisible();
  await checked(page, 'to-pay');

  await button(page, 'Take payment, ₹147').click();
  await expect(button(page, 'Choose how it is paid')).toBeDisabled();
  await button(page, 'Person 1, ₹73.50').click();
  await button(page, 'Cash').click();
  await button(page, '₹100').click();
  await expect(page.getByText('Give back ₹26.50')).toBeVisible();
  await checked(page, 'cash');
  await button(page, 'Take ₹73.50').click();
  await expect(taken(page)).toContainText('Cash ₹73.50');
  await expect(taken(page)).toContainText('Kiran, Person 1');

  await button(page, 'Take payment, ₹73.50').click();
  await expect(button(page, 'Person 1, ₹73.50')).toBeHidden();
  await button(page, 'UPI').click();
  await expect(page.getByRole('img', { name: 'UPI code for ₹73.50' })).toBeVisible();
  await expect(page.getByText('madeup@okbank')).toBeVisible();
  await checked(page, 'upi');
  await button(page, '₹73.50 has arrived').click();
  await expect(payment(page).getByText('Paid', { exact: true })).toBeVisible();
  await expect(button(page, /^Take payment/)).toBeHidden();
  await checked(page, 'paid');
  const bill = page.url();
  // The order on the bill is paid with it, without anybody marking it.
  const marked = async () => {
    const { orders } = (await call(page, '/api/docks/orders/orders?limit=5')) as {
      orders: { markedPaid: boolean }[];
    };
    return orders.map((o) => o.markedPaid);
  };
  expect(await marked()).toEqual([true]);

  await button(page, 'Take back UPI ₹73.50').click();
  await page.getByLabel('Reason').selectOption('The money did not come');
  await checked(page, 'take-back');
  await pin(page, { ...MANAGER, pin: '1111' });
  await expect(page.getByRole('alert')).toBeVisible();
  await pin(page, MANAGER);
  await expect(taken(page)).toContainText('Taken back: The money did not come');
  expect(await marked()).toEqual([false]);
  await button(page, 'Take payment, ₹73.50').click();
  await button(page, 'Card').click();
  await page.getByLabel(/^Last 4 digits/).fill('4242');
  await checked(page, 'card');
  await button(page, 'Take ₹73.50').click();
  await expect(taken(page)).toContainText('Card 4242');

  // A refund on the bill leaves the guest with too much paid.
  await button(page, 'Refund').click();
  await button(page, 'Amount').click();
  await page.getByLabel('Amount', { exact: true }).fill('20');
  await pin(page, MANAGER);
  await expect(page.getByText('The guest paid ₹20 too much.')).toBeVisible();
  await page.goto(day);
  await expect(page.getByRole('region', { name: 'Paid too much' })).toContainText('₹20');
  await page.goto(bill);
  await button(page, 'Give back ₹20').click();
  await button(page, 'Cash').click();
  await checked(page, 'give-back');
  await button(page, 'I gave it back').click();
  await expect(taken(page)).toContainText('Given back by Cash');
  await expect(payment(page).getByText('Paid', { exact: true })).toBeVisible();

  await billDosa(page);
  await page.goto(day);
  await expect(page.getByRole('region', { name: 'Not paid' })).toContainText('₹147');
  const sums = page.getByRole('region', { name: 'By way of paying' });
  await expect(sums).toContainText('Cash₹53.50');
  await expect(sums).toContainText('UPI₹0');
  await expect(sums).toContainText('Card₹73.50');
  await expect(sums).toContainText('Total₹127');
  await expect(page.getByRole('region', { name: 'Paid too much' })).toBeHidden();
  await checked(page, 'day');
});

test('each role sees what it may do', async ({ page }) => {
  test.setTimeout(180_000);
  await shop(page);
  await signIn(page, CASHIER);
  await billDosa(page);
  const bill = page.url();
  const id = bill.split('/').at(-1) ?? '';

  await signIn(page, WAITER);
  await expect(link(page, /^Payments/)).toBeHidden();
  await page.goto(day);
  await expect(page.getByRole('region', { name: 'Not paid' })).toBeHidden();
  expect(await call(page, '/api/docks/payments/day?day=2026-01-01')).not.toHaveProperty('rows');
  await page.goto(bill);
  await button(page, 'Take payment, ₹147').click();
  await button(page, 'Another amount').click();
  await page.getByLabel('Amount', { exact: true }).fill('200');
  await expect(page.getByText('Only ₹147 is to pay.')).toBeVisible();
  await page.getByLabel('Amount', { exact: true }).fill('100');
  await button(page, 'UPI').click();
  // Nobody has given the restaurant's UPI ID yet.
  await expect(page.getByText(/The owner can add a UPI ID/)).toBeVisible();
  await button(page, '₹100 has arrived').click();
  await expect(taken(page)).toContainText('Ravi');
  await expect(button(page, 'Take payment, ₹47')).toBeVisible();
  await checked(page, 'waiter');

  await signIn(page, KITCHEN);
  await page.goto(bill);
  await expect(payment(page)).toBeHidden();
  expect(await call(page, `/api/docks/payments/bills/${id}`)).not.toHaveProperty('bill');

  for (const who of [MANAGER, OWNER]) {
    await signIn(page, who);
    await page.goto(day);
    await expect(page.getByRole('region', { name: 'Not paid' })).toContainText('₹47');
    await page.goto(bill);
    await button(page, 'Take back UPI ₹100').click();
    // Nobody else has to say yes.
    await expect(page.getByLabel('Manager', { exact: true })).toBeHidden();
    await button(page, 'Close').click();
  }
  await signIn(page, MANAGER);
  await page.goto('/#/d/payments/upi');
  await expect(page.getByLabel('Your UPI ID')).toBeHidden();
});

test('a bill made and paid without internet arrives once', async ({ page, context }) => {
  test.setTimeout(180_000);
  const sync = page.getByRole('status', { name: 'Sync' });
  await page.goto('/');
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined));
  await shop(page);
  await signIn(page, CASHIER);
  await billDosa(page);
  await page.goto(bills);
  await expect(sync).toHaveText('Synced');

  await context.setOffline(true);
  await billDosa(page);
  await button(page, 'Take payment, ₹147').click();
  await button(page, 'Cash').click();
  await button(page, 'Exact').click();
  await button(page, 'Take ₹147').click();
  await expect(payment(page).getByText('Paid', { exact: true })).toBeVisible();
  await expect(taken(page)).toContainText('Not sent');
  await expect(button(page, /^Take payment/)).toBeHidden();
  await accessible(page, 'payments-offline');
  const id = page.url().split('/').at(-1) ?? '';

  await context.setOffline(false);
  await expect(sync).toHaveText('Synced', { timeout: 60_000 });
  // The PIN was only checked by the device, so the server asks for it again.
  await signIn(page, CASHIER);
  await page.goto(`${bills}/${id}`);
  await expect(taken(page).getByRole('listitem')).toHaveCount(1);
  await expect(taken(page)).not.toContainText('Not sent');
  const { bill } = (await call(page, `/api/docks/payments/bills/${id}`)) as {
    bill: { paidPaise: number; owedPaise: number; payments: object[] };
  };
  expect(bill).toMatchObject({ paidPaise: 14_700, owedPaise: 14_700 });
  expect(bill.payments).toHaveLength(1);
});
