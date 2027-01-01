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
  setUpAnother,
  signIn,
  WAITER,
} from './till';

/** The cash drawer from its first count to its last, in a real browser on the real server. */

test.use({ actionTimeout: 10_000 });

const PHONE = { width: 360, height: 780 };
const COMPUTER = { width: 1366, height: 768 };

async function checked(page: Page, name: string) {
  await page.setViewportSize(COMPUTER);
  await accessible(page, `shifts-${name}-1366`);
  await page.setViewportSize(PHONE);
  await accessible(page, `shifts-${name}-360`);
}

const drawer = '/#/d/shifts/shift';
const region = (page: Page, name: string) => page.getByRole('region', { name, exact: true });
const pin = async (page: Page, who: typeof MANAGER) => {
  await page.getByLabel('Manager', { exact: true }).selectOption({ label: who.name });
  for (const digit of who.pin) await button(page, digit).click();
};

async function shop(page: Page) {
  await page.setViewportSize(PHONE);
  const r = await setUp(page, 'menu,orders,billing,payments,shifts');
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

/** One dosa at the counter, ₹147 with tax, not paid yet. */
async function billDosa(page: Page) {
  await page.goto('/#/d/orders/pad');
  await expect(heading(page, 'New order')).toBeVisible();
  await add(page, 'Masala dosa');
  await button(page, /Review order/).click();
  await button(page, 'Send order').click();
  await button(page, 'Make bill').click();
  await button(page, 'Make bill for ₹147').click();
  await expect(button(page, 'Take payment, ₹147')).toBeVisible();
}

async function takeCash(page: Page) {
  await button(page, 'Take payment, ₹147').click();
  await button(page, 'Cash').click();
  await button(page, 'Exact').click();
  await button(page, 'Take ₹147').click();
  await expect(button(page, /^Take payment/)).toBeHidden();
}

async function sellDosa(page: Page) {
  await billDosa(page);
  await takeCash(page);
}

async function openDrawer(page: Page, rupees: string) {
  await page.goto(drawer);
  await page.getByLabel('Cash in the drawer now').fill(rupees);
  await button(page, /^Open with/).click();
  await expect(heading(page, /^Open since/)).toBeVisible();
}

async function pay(page: Page, kind: string, amount: string, why: string) {
  await button(page, 'Cash in or out').click();
  await button(page, kind).click();
  await page.getByLabel('Amount').fill(amount);
  await page.getByRole('dialog').getByRole('textbox').last().fill(why);
}

test('a drawer is opened, used by two devices, closed without seeing the sum, and explained', async ({
  page,
  browser,
}) => {
  test.setTimeout(300_000);
  const r = await shop(page);
  const other = await browser.newContext({
    viewport: PHONE,
    baseURL: new URL(page.url()).origin,
  });
  const phone = await other.newPage();
  await setUpAnother(phone, r, 'Phone');

  await signIn(page, CASHIER);
  await page.goto(drawer);
  await expect(button(page, 'Count the drawer to open')).toBeDisabled();
  await button(page, 'Count note by note').click();
  await page.getByLabel('How many ₹500 notes').fill('3');
  await page.getByLabel('How many ₹100 notes').fill('4');
  await page.getByLabel('Coins, in rupees').fill('100');
  await expect(page.getByText('₹2,000', { exact: true })).toBeVisible();
  await checked(page, 'opening');
  await button(page, 'Open with ₹2,000').click();
  await expect(heading(page, /^Open since/)).toBeVisible();
  await expect(page.getByText('Kiran opened it with ₹2,000.')).toBeVisible();

  await sellDosa(page);
  // A waiter takes cash on another device: it is theirs until they bring it.
  await signIn(phone, WAITER);
  await billDosa(page);
  await phone.goto(page.url());
  await takeCash(phone);
  await phone.goto('/#/d/shifts/mine');
  await expect(phone.getByText('₹147', { exact: true })).toBeVisible();
  await checked(phone, 'mine');

  await page.goto(drawer);
  await pay(page, 'Pay out', '120', 'Milk');
  await checked(page, 'cash-out');
  await button(page, 'Save ₹120').click();
  await expect(region(page, 'In and out')).toContainText('Milk');
  // More than the limit, so a manager says yes.
  await pay(page, 'Pay out', '800', 'Gas cylinder');
  await expect(button(page, /^Save/)).toBeHidden();
  await checked(page, 'cash-out-pin');
  await pin(page, { ...MANAGER, pin: '1111' });
  await expect(page.getByRole('alert')).toBeVisible();
  await pin(page, MANAGER);
  await expect(region(page, 'In and out')).toContainText('allowed by Farah');
  await pay(page, 'Add cash', '300', 'Change from the bank');
  await button(page, 'Save ₹300').click();
  await expect(region(page, 'In and out')).toContainText('Change from the bank');
  await button(page, 'Take back Milk, ₹120').click();
  await checked(page, 'take-back');
  await pin(page, MANAGER);
  await expect(region(page, 'In and out')).toContainText('Taken back');

  await button(page, 'Take cash from Ravi').click();
  await page.getByLabel('Cash you counted').fill('140');
  await expect(button(page, 'Take ₹140')).toBeDisabled();
  await page.getByLabel('Why is it ₹7 less?').fill('Gave too much change');
  await checked(page, 'handover');
  await button(page, 'Take ₹140').click();
  await expect(region(page, 'In and out')).toContainText('From Ravi');
  await expect(region(page, 'Cash with staff')).toBeHidden();
  // What the drawer should hold is not for the one who counts it.
  await expect(page.getByText('Should be in the drawer')).toBeHidden();
  await checked(page, 'open');
  await expect(phone.getByText('Nothing to hand over')).toBeVisible();
  await expect(phone.getByText('to Kiran, ₹147 was expected')).toBeVisible();

  await billDosa(page);
  await page.goto(drawer);
  await button(page, 'Close shift').click();
  await expect(region(page, 'Still open')).toContainText('is not paid');
  await page.getByLabel('Cash in the drawer', { exact: true }).fill('1,700');
  await checked(page, 'closing');
  await button(page, 'Close with ₹1,700').click();
  // 2,000 + 147 + 140 + 300 - 800 = 1,787
  await expect(page.getByText('Short by ₹87')).toBeVisible();
  await expect(page.getByText('Should be there')).toBeVisible();
  await checked(page, 'closed');

  await signIn(page, MANAGER);
  await page.goto('/#/');
  await expect(link(page, /A drawer did not match/)).toBeVisible();
  await link(page, /A drawer did not match/).click();
  await checked(page, 'to-explain');
  await link(page, /Say why/).click();
  await page.getByLabel('Why is cash missing?').fill('Paid the porter');
  await button(page, 'Save reason').click();
  await expect(page.getByRole('status').filter({ hasText: 'Paid the porter' })).toBeVisible();
  await page.goto(`${drawer}/past`);
  await expect(link(page, /Short by ₹87/)).toBeVisible();
  await checked(page, 'past');
  await page.goto(drawer);
  await expect(link(page, /Say why/)).toBeHidden();
  await expect(page.getByText(/₹1,700 was in this drawer when it closed/)).toBeVisible();
  await other.close();
});

test('each role sees what it may do, and an event adds up its hours', async ({ page }) => {
  test.setTimeout(240_000);
  await shop(page);
  await signIn(page, CASHIER);
  await openDrawer(page, '500');
  await sellDosa(page);
  const { shift } = (await call(page, '/api/docks/shifts/now')) as {
    shift: { id: string; sums: object | null };
  };
  expect(shift.sums).toBeNull();
  await expect(link(page, /^Event totals/)).toBeHidden();
  expect(await call(page, '/api/docks/shifts/events')).not.toHaveProperty('events');

  for (const who of [WAITER, KITCHEN]) {
    await signIn(page, who);
    await page.goto(drawer);
    await expect(heading(page, /^Open since/)).toBeHidden();
    expect(await call(page, '/api/docks/shifts/now')).not.toHaveProperty('shift');
    expect(await call(page, `/api/docks/shifts/shifts/${shift.id}`)).not.toHaveProperty('shift');
  }

  for (const who of [MANAGER, OWNER]) {
    await signIn(page, who);
    await page.goto(drawer);
    await expect(page.getByText('Should be in the drawer')).toBeVisible();
    await expect(page.getByText('₹647')).toBeVisible();
  }
  await checked(page, 'open-manager');
  // A manager needs nobody else's yes.
  await pay(page, 'To the safe', '400', '');
  await button(page, 'Save ₹400').click();
  await expect(page.getByText('₹247')).toBeVisible();

  await page.goto('/#/d/shifts/events');
  await expect(page.getByText('No events yet')).toBeVisible();
  await checked(page, 'events-none');
  await button(page, 'Add an event').click();
  await page.getByLabel('Name').fill('Birthday dinner');
  await page.getByLabel('From').fill('00:00');
  await page.getByLabel(/^Until/).fill('23:59');
  await checked(page, 'event-new');
  await button(page, 'Add event').click();
  await expect(heading(page, 'Birthday dinner')).toBeVisible();
  await expect(region(page, 'Paid in this time')).toContainText('From 1 payment₹147');
  await checked(page, 'event');
  await page.goto('/#/d/shifts/events');
  await checked(page, 'events');
  await link(page, /Birthday dinner/).click();
  await button(page, 'Remove event').click();
  await expect(page.getByText('No events yet')).toBeVisible();
});

test('a shift without internet arrives once and is compared then', async ({ page, context }) => {
  test.setTimeout(240_000);
  const sync = page.getByRole('status', { name: 'Sync' });
  await page.goto('/');
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined));
  await shop(page);
  await signIn(page, MANAGER);
  await signIn(page, CASHIER);
  await billDosa(page);
  await page.goto(drawer);
  await expect(button(page, 'Count the drawer to open')).toBeVisible();
  await expect(sync).toHaveText('Synced');

  await context.setOffline(true);
  await openDrawer(page, '1000');
  await sellDosa(page);
  await page.goto(drawer);
  await pay(page, 'Pay out', '900', 'Vegetables');
  await pin(page, MANAGER);
  await expect(region(page, 'In and out')).toContainText('Vegetables');
  await expect(region(page, 'In and out')).toContainText('Not sent');
  await checked(page, 'offline-open');
  await button(page, 'Close shift').click();
  await page.getByLabel('Cash in the drawer', { exact: true }).fill('247');
  await checked(page, 'offline-closing');
  await button(page, 'Close with ₹247').click();
  await expect(page.getByText(/What should have been there shows once/)).toBeVisible();
  await checked(page, 'offline-closed');

  await context.setOffline(false);
  await expect(sync).toHaveText('Synced', { timeout: 60_000 });
  await signIn(page, CASHIER);
  await page.goto(`${drawer}/past`);
  await link(page, /Nothing missing/).click();
  await expect(region(page, 'In and out')).toContainText('allowed by Farah');
  const { shifts } = (await call(page, '/api/docks/shifts/shifts')) as {
    shifts: { differencePaise: number }[];
  };
  expect(shifts.map((s) => s.differencePaise)).toEqual([0]);
});
