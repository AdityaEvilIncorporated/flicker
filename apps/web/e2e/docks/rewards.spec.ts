import { expect, test, type Page } from '@playwright/test';
import {
  accessible,
  button,
  CASHIER,
  heading,
  link,
  MANAGER,
  OWNER,
  post,
  setUp,
  signIn,
  WAITER,
} from './till';

/** Points and offers in a real browser on the real server: the counter, the guest and the owner. */

test.use({ actionTimeout: 10_000 });

const DINER = 'http://127.0.0.1:4174';
const PHONE = { width: 360, height: 780 };
const guests = '/#/d/rewards/guests';

const TAX = {
  regime: 'regular',
  typedTaxClass: 'gst_5',
  roundToRupee: true,
  discountLimitPercent: 10,
  serviceCharge: null,
};
const POINTS = {
  ...{ active: true, earnPaise: 1_000, pointPaise: 50 },
  ends: { kind: 'months', months: 12 },
};

async function checked(page: Page, name: string) {
  await page.setViewportSize({ width: 1366, height: 768 });
  await accessible(page, `rewards-${name}-1366`);
  await page.setViewportSize(PHONE);
  await accessible(page, `rewards-${name}-360`);
}

/** A new bill with something typed in, not made yet. */
async function newBill(page: Page, rupees: string) {
  await page.goto('/#/d/billing/bills');
  await page.goto('/#/d/billing/bills/new');
  await addItem(page, rupees);
}
async function addItem(page: Page, rupees: string) {
  await page.getByLabel('Item', { exact: true }).fill('Thali');
  await page.getByLabel('Price', { exact: true }).fill(rupees);
  await button(page, 'Add item').click();
}
async function makeBill(page: Page, name: string | RegExp) {
  await button(page, name).click();
  await expect(page.getByRole('region', { name: /^Bill / })).toBeVisible();
}
const guest = (page: Page, text: string) =>
  page.getByLabel('Guest’s phone number or name').fill(text);
async function addGuest(page: Page, name: string) {
  await guest(page, name);
  await button(page, 'Add a new guest').click();
  await button(page, 'Add guest').click();
}

test('the owner sets the points and an offer', async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize(PHONE);
  await setUp(page, 'orders,billing,rewards');
  await page.goto(guests);
  await expect(page.getByText('Points are not set up yet')).toBeVisible();
  await checked(page, 'not-set');
  await link(page, 'Choose what a bill brings').click();
  await expect(page.getByText('A bill of ₹500 brings 50 points, worth ₹25.')).toBeVisible();
  await page.getByLabel('1 point for each').fill('20');
  await expect(page.getByText('A bill of ₹500 brings 25 points, worth ₹12.50.')).toBeVisible();
  await page.getByRole('switch', { name: 'Levels for regular guests' }).click();
  await page.getByRole('switch', { name: 'Use only from some points' }).click();
  await page.getByLabel('Fewest points to use').fill('10');
  await checked(page, 'points-rules');
  await page.getByLabel('From points').fill('');
  await expect(button(page, 'Save rules')).toBeDisabled();
  await page.getByLabel('From points').fill('1000');
  await button(page, 'Save rules').click();
  await expect(page.getByText('Saved', { exact: true })).toBeVisible();
  await page.goto(guests);
  await page.goto('/#/d/rewards/rules');
  await expect(page.getByLabel('1 point for each')).toHaveValue('20');
  await expect(page.getByLabel('Name', { exact: true })).toHaveValue('Gold');

  await page.goto('/#/d/rewards/offers');
  await expect(page.getByText('No offers yet')).toBeVisible();
  await checked(page, 'no-offers');
  await button(page, 'Add an offer').click();
  await checked(page, 'kinds');
  await link(page, /^Happy hour/).click();
  await page.getByLabel('Name', { exact: true }).fill('Chai time');
  await page.getByLabel('Takes off').fill('20');
  await button(page, 'Sat').click();
  await page.getByLabel('From', { exact: true }).fill('15:30');
  await checked(page, 'happy-hour');
  await button(page, 'Save offer').click();
  await expect(page.getByText('20% off. Mon to Sat, 3:30 pm to 6 pm')).toBeVisible();
  await button(page, 'Add an offer').click();
  await link(page, /^Coupon code/).click();
  await page.getByLabel('Name', { exact: true }).fill('Welcome coupon');
  await page.getByLabel('Code', { exact: true }).fill('namaste50');
  await page.getByLabel('In', { exact: true }).selectOption({ label: 'Rupees' });
  await page.getByLabel('Takes off').fill('50');
  await checked(page, 'coupon');
  await button(page, 'Save offer').click();
  await expect(page.getByText('₹50 off. Code NAMASTE50')).toBeVisible();
  await checked(page, 'offers');

  // Switched off again.
  await link(page, /^Chai time/).click();
  await page.getByRole('switch', { name: 'Switched on' }).click();
  await button(page, 'Save offer').click();
  await expect(link(page, /^Chai time.*Off$/)).toBeVisible();
});

test('a guest gets points for a bill, and uses them on the next one', async ({ page, browser }) => {
  test.setTimeout(240_000);
  await page.setViewportSize(PHONE);
  await setUp(page, 'orders,billing,rewards');
  await post(page, '/api/docks/billing/tax', TAX);
  await post(page, '/api/docks/rewards/points', { id: crypto.randomUUID(), ...POINTS });
  for (const [name, more] of [
    ['Ten percent off', { kind: 'automatic', discount: { type: 'percent', value: 10 } }],
    ['Half off', { kind: 'coupon', code: 'HALF', discount: { type: 'percent', value: 50 } }],
  ] as const) {
    await post(page, `/api/docks/rewards/offers/${crypto.randomUUID()}`, {
      ...{ id: crypto.randomUUID(), active: true, name },
      ...more,
    });
  }

  await signIn(page, CASHIER);
  await newBill(page, '1000');
  await makeBill(page, /^Make bill for/);
  await link(page, 'Add to a guest’s points').click();
  await checked(page, 'whose-bill');
  await addGuest(page, 'Dev');
  await expect(page.getByText('105 points', { exact: true })).toBeVisible();
  await expect(page.getByText('Worth ₹52.50 off a bill.')).toBeVisible();
  await checked(page, 'guest');

  // The guest keeps the page, which says nothing about who they are.
  await button(page, 'Show their page to the guest').click();
  await expect(page.getByRole('img', { name: 'The guest’s page' })).toBeVisible();
  await checked(page, 'show');
  await page.keyboard.press('Escape');
  const codes = await page.evaluate(async (id) => {
    const res = await fetch(`/api/docks/rewards/guests/${id}/link`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-record-id': crypto.randomUUID() },
      body: '{}',
    });
    return (await res.json()) as { place: string; guest: string };
  }, page.url().split('/').at(-1));
  const phone = await (await browser.newContext({ viewport: PHONE })).newPage();
  await phone.goto(`${DINER}/#/d/rewards/wallet/${codes.place}/${codes.guest}`);
  await expect(phone.getByText('105 points', { exact: true })).toBeVisible();
  await expect(phone.getByText('Ten percent off')).toBeVisible();
  await expect(phone.getByText(/Dev|Half off|HALF/)).toHaveCount(0);
  await checked(phone, 'wallet');

  // Points off the next bill. It changes after that, so they have to be chosen again.
  await newBill(page, '200');
  await button(page, 'Offer or points').click();
  await expect(button(page, /^Ten percent off/)).toBeVisible();
  await checked(page, 'choose');
  await button(page, 'Choose guest').click();
  await guest(page, 'Dev');
  await button(page, 'Dev').click();
  await page.getByLabel(/^Points to use, of 105/).fill('500');
  await expect(page.getByText('From 1 to 105 can be used on this bill.')).toBeVisible();
  await page.getByLabel(/^Points to use/).fill('100');
  await checked(page, 'choose-points');
  await button(page, 'Use 100 points, ₹50 off').click();
  await expect(button(page, 'Make bill for ₹158')).toBeVisible();
  await expect(button(page, 'Remove offer')).toBeVisible();
  await checked(page, 'bill-with-points');
  await addItem(page, '100');
  await expect(page.getByRole('alert')).toContainText('The bill changed, so the offer came off.');
  await expect(button(page, 'Make bill for ₹315')).toBeVisible();
  await button(page, 'Offer or points').click();
  await button(page, 'Use 105 points, ₹52.50 off').click();
  await makeBill(page, /^Make bill for ₹260/);
  await expect(link(page, 'Dev got 26 points')).toBeVisible();
  await checked(page, 'bill');
  await phone.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect(phone.getByText('26 points', { exact: true })).toBeVisible();

  // A coupon far above what a cashier may give alone asks for no PIN.
  await newBill(page, '200');
  await button(page, 'Offer or points').click();
  await page.getByLabel('Coupon code').fill('wrong');
  await button(page, 'Use code').click();
  await expect(page.getByRole('alert')).toContainText('There is no offer or gift with this code.');
  await page.getByLabel('Coupon code').fill('half');
  await button(page, 'Use code').click();
  await makeBill(page, 'Make bill for ₹105');
  await expect(page.getByText('Discount 50%')).toBeVisible();

  // Noted for the wrong guest: a manager's PIN takes it off.
  await link(page, 'Add to a guest’s points').click();
  await guest(page, 'Dev');
  await button(page, 'Dev').click();
  await expect(page.getByText('36 points', { exact: true })).toBeVisible();
  await button(page, /^Remove the bill of/)
    .first()
    .click();
  await page.getByLabel('Manager', { exact: true }).selectOption({ label: MANAGER.name });
  await checked(page, 'remove');
  for (const digit of MANAGER.pin) await button(page, digit).click();
  await expect(heading(page, 'Remove this bill from the guest?')).toBeHidden();
  await expect(page.getByText('26 points', { exact: true })).toBeVisible();

  await page.goto(guests);
  await expect(link(page, /^Dev.*26 points$/)).toBeVisible();
  await checked(page, 'guests');
});

test('without Billing the bill is typed, and a waiter sees no points', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize(PHONE);
  await setUp(page, 'rewards');
  await post(page, '/api/docks/rewards/points', { id: crypto.randomUUID(), ...POINTS });
  await signIn(page, CASHIER);
  await page.goto(guests);
  await addGuest(page, 'Meera');
  await page.getByLabel('Bill number').fill('b 12');
  await page.getByLabel('Amount before any offer').fill('400');
  await checked(page, 'typed');
  await button(page, 'Save the bill').click();
  await expect(page.getByText('40 points', { exact: true })).toBeVisible();

  await button(page, 'Add a bill').click();
  await page.getByLabel('Bill number').fill('B 12');
  await page.getByLabel('Amount before any offer').fill('100');
  await button(page, 'Save the bill').click();
  await expect(page.getByRole('alert')).toContainText('noted today already');
  await page.getByLabel('Bill number').fill('B 13');
  await button(page, 'Offer or points').click();
  await button(page, 'Use 40 points, ₹20 off').click();
  await expect(page.getByText('The guest pays')).toBeVisible();
  await checked(page, 'typed-points');
  await button(page, 'Save the bill').click();
  await expect(page.getByText('8 points', { exact: true })).toBeVisible();

  await signIn(page, WAITER);
  await page.goto('/#/');
  await expect(button(page, 'Switch')).toBeVisible();
  await expect(page.getByRole('link', { name: /^Points|^Offers/ })).toHaveCount(0);
  await page.goto('/#/settings');
  await expect(page.getByRole('link', { name: 'Change my PIN' })).toBeVisible();
  await expect(page.getByRole('link', { name: /^Points|^Offers/ })).toHaveCount(0);
  await signIn(page, OWNER);
  await page.goto('/#/settings');
  await expect(page.getByRole('link', { name: /^Offers/ })).toBeVisible();
  await page.goto('/#/');
  await expect(page.getByRole('link', { name: /^Points/ })).toBeVisible();
  await checked(page, 'home');
});

test('without internet a bill with an offer is not saved on the device', async ({
  page,
  context,
}) => {
  test.setTimeout(120_000);
  await page.setViewportSize(PHONE);
  await setUp(page, 'orders,billing,rewards');
  await post(page, '/api/docks/billing/tax', TAX);
  await post(page, `/api/docks/rewards/offers/${crypto.randomUUID()}`, {
    ...{ id: crypto.randomUUID(), kind: 'automatic', active: true, name: 'Ten percent off' },
    discount: { type: 'percent', value: 10 },
  });
  await signIn(page, CASHIER);
  await newBill(page, '200');
  await button(page, 'Offer or points').click();
  await button(page, /^Ten percent off/).click();
  await expect(button(page, 'Make bill for ₹189')).toBeVisible();
  await context.setOffline(true);
  await button(page, 'Make bill for ₹189').click();
  await expect(page.getByRole('alert')).toContainText('An offer needs the internet.');
  await checked(page, 'offline');
  await button(page, 'Remove offer').click();
  await expect(button(page, 'Offer or points: needs the internet')).toBeDisabled();
  await makeBill(page, 'Make bill for ₹210');
  await context.setOffline(false);
});

test('a guest pays ahead, pays a bill with it, and a mistake is undone', async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize(PHONE);
  await setUp(page, 'orders,billing,payments,rewards');
  await post(page, '/api/docks/billing/tax', TAX);
  await signIn(page, CASHIER);
  await page.goto(guests);
  await addGuest(page, 'Meera');
  await page.getByLabel('The guest pays now').fill('500');
  await checked(page, 'credit-sell');
  await button(page, 'I have the ₹500').click();
  await expect(heading(page, 'Meera')).toBeVisible();
  const credit = page.getByRole('region', { name: /^Prepaid credit/ });
  await expect(credit).toContainText('₹500');
  await checked(page, 'credit-guest');

  // A bill of nobody: first whose credit it is.
  await newBill(page, '400');
  await makeBill(page, 'Make bill for ₹420');
  await button(page, 'Pay with prepaid credit').click();
  await guest(page, 'Meera');
  await page.getByRole('button', { name: /^Meera/ }).click();
  await expect(page.getByText('Meera has ₹500. ₹80 is left after this.')).toBeVisible();
  await checked(page, 'credit-pay');
  await button(page, 'Use ₹420').click();
  await expect(page.getByText('₹420 was paid with prepaid credit.')).toBeVisible();
  await expect(button(page, /^Take payment/)).toHaveCount(0);
  await checked(page, 'credit-paid');

  // It was the wrong guest. A manager allows it, and the bill is open again.
  const billPage = page.url();
  await page.goto(guests);
  await link(page, /^Meera/).click();
  await button(page, 'Undo used ₹420').click();
  await expect(page.getByText(/is to pay again on bill/)).toBeVisible();
  await checked(page, 'credit-undo');
  await page.getByLabel('Manager', { exact: true }).selectOption({ label: MANAGER.name });
  for (const digit of MANAGER.pin) await button(page, digit).click();
  await expect(credit.getByText('Undone ₹420')).toBeVisible();
  await expect(credit).toContainText('₹500');
  await page.goto(billPage);
  await expect(button(page, /^Take payment, ₹420/)).toBeVisible();

  // The guest wants the rest back.
  await signIn(page, MANAGER);
  await page.goto(guests);
  await link(page, /^Meera/).click();
  await button(page, 'Pay out').click();
  await page.getByLabel('The guest gets').fill('600');
  await expect(page.getByText('They have ₹500.')).toBeVisible();
  await page.getByLabel('The guest gets').fill('500');
  await checked(page, 'credit-out');
  await button(page, 'Pay out ₹500').click();
  await expect(credit.getByText('Paid out ₹500')).toBeVisible();
  await expect(button(page, 'Pay out')).toHaveCount(0);
});
