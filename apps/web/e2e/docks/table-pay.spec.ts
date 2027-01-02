import { randomUUID } from 'node:crypto';
import { expect, test, type Browser, type Page } from '@playwright/test';
import {
  accessible,
  addMenu,
  button,
  call,
  heading,
  OWNER,
  post,
  setUp,
  signIn,
  WAITER,
} from './till';

/**
 * Two guests at a table pay by UPI from their own phones, and staff say that the money came (T-140).
 * No UPI app is here, so the test looks at the link that would open it.
 */

test.use({ actionTimeout: 10_000 });
const DINER = 'http://127.0.0.1:4174';
const LIVE = { timeout: 8_000 };

async function phone(browser: Browser, code: string) {
  const context = await browser.newContext({ viewport: { width: 360, height: 780 } });
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const page = await context.newPage();
  await page.goto(`${DINER}/#/d/qr/view/${code}`);
  await expect(button(page, 'Add Masala dosa')).toBeVisible();
  return page;
}
/** The notes played so far, which a test cannot hear. */
const tones = (page: Page) =>
  page.evaluate(() => Number(document.documentElement.dataset['tones'] ?? 0));
const bill = (page: Page) => page.getByRole('region', { name: 'Your bill' });

test('two guests pay a bill from the table, and only staff can say that it came', async ({
  page,
  browser,
}) => {
  test.setTimeout(150_000);
  await page.setViewportSize({ width: 360, height: 780 });
  await page.addInitScript(() => {
    const create = AudioContext.prototype.createOscillator;
    AudioContext.prototype.createOscillator = function (this: AudioContext) {
      const { dataset } = document.documentElement;
      dataset['tones'] = String(Number(dataset['tones'] ?? 0) + 1);
      return create.call(this);
    };
  });
  await setUp(page, 'menu,orders,qr,billing,payments');
  await addMenu(page);
  await post(page, '/api/docks/billing/tax', {
    ...{ regime: 'regular', typedTaxClass: 'gst_5', roundToRupee: true },
    ...{ discountLimitPercent: 10, serviceCharge: null },
  });
  await post(page, '/api/docks/payments/settings', { upiId: 'made-up-cafe@okbank' });
  const placeId = randomUUID();
  const made = (await call(page, '/api/docks/qr/places', {
    ...{ id: placeId, kind: 'table', name: 'Table 4', section: null },
  })) as { code: { code: string } };
  const [first, second] = [
    await phone(browser, made.code.code),
    await phone(browser, made.code.code),
  ];

  // A dosa for each. Nothing about a bill until staff make one.
  await button(first, 'Add Masala dosa').click();
  await button(second, 'Add Masala dosa').click();
  await button(first, /2 dishes in the cart/).click();
  // Staff hear it on any page, here the menu. Two notes are one ring.
  await page.goto('/#/d/menu/items');
  await expect(heading(page, 'Menu')).toBeVisible();
  expect(await tones(page)).toBe(0);
  await button(first, 'Send to your waiter').click();
  await expect(first.getByText('Waiting for your waiter')).toBeVisible();
  await expect.poll(() => tones(page), LIVE).toBe(2);
  await expect(bill(first)).toBeHidden();
  const { orders } = (await call(page, '/api/docks/qr/orders?status=waiting')) as {
    orders: { orderId: string }[];
  };
  const orderId = orders[0]?.orderId ?? '';
  await call(page, `/api/docks/qr/orders/${orderId}/accept`, {});
  await page.goto(`/#/d/billing/bills/make/${orderId}/${encodeURIComponent('Table 4')}`);
  await button(page, 'Make bill for ₹294').click();
  await expect(page.getByRole('region', { name: /^Bill / })).toContainText('₹294');
  const billPage = page.url();

  // It comes to both phones by itself: as a line on the menu, whole beside their orders.
  await expect(bill(first)).toContainText('Total₹294', LIVE);
  await accessible(first, 'table-pay-bill');
  await button(second, /^Your bill, ₹294 to pay/).click(LIVE);
  await expect(bill(second)).toContainText('CGST 2.5%₹7');

  // The first pays a part. The app gets the restaurant's UPI ID and exactly that amount.
  await button(first, 'Another amount').click();
  await first.getByLabel('Amount').fill('295');
  await expect(first.getByText('Only ₹294 is to pay.')).toBeVisible();
  await first.getByLabel('Amount').fill('100');
  const before = await tones(page);
  await button(first, 'Pay ₹100 by UPI').click();
  const link = first.getByRole('link', { name: 'Open UPI app' });
  const href = new URL((await link.getAttribute('href')) ?? '');
  expect(href.protocol).toBe('upi:');
  expect(Object.fromEntries(href.searchParams)).toMatchObject({
    ...{ pa: 'made-up-cafe@okbank', am: '100.00', cu: 'INR' },
  });
  await button(first, 'Copy ID').click();
  await expect(first.getByText('Copied')).toBeVisible();
  expect(await first.evaluate(() => navigator.clipboard.readText())).toBe('made-up-cafe@okbank');
  await button(first, 'Show a code to pay from another phone').click();
  await expect(first.getByRole('img', { name: 'UPI code for ₹100' })).toBeVisible();
  await accessible(first, 'table-pay-paying');
  // The second sees it, and can pay only the rest.
  await expect(second.getByText('Someone at your table is paying ₹100 now.')).toBeVisible(LIVE);
  await expect(button(second, 'Pay ₹194 by UPI')).toBeVisible();

  // The till rang as they went to pay. Their page waits for staff, and has nothing to say it is paid.
  await expect.poll(() => tones(page), LIVE).toBe(before + 2);
  await first.reload();
  await expect(first.getByText(/^Your waiter checks that ₹100 came\./)).toBeVisible();
  await expect(button(first, /I paid|I have paid/)).toHaveCount(0);
  await expect(first.getByText(/is paid\. Thank you|has received/)).toHaveCount(0);

  // A till that locked itself says so too, without who or how much.
  await call(page, '/api/staff-session/lock', {});
  await page.reload();
  await expect(page.getByText('1 guest is paying by UPI')).toBeVisible(LIVE);
  await accessible(page, 'table-pay-locked-till');
  await signIn(page, OWNER);

  // At the till it is on the home screen, with the table and the sum. One tap, and both phones know.
  await page.goto('/#/');
  await expect(page.getByText('Table 4 is paying ₹100 by UPI')).toBeVisible(LIVE);
  await accessible(page, 'table-pay-home');
  await button(page, 'It came, ₹100 from Table 4').click();
  await expect(page.getByText('Table 4 is paying ₹100 by UPI')).toBeHidden();
  for (const each of [first, second]) {
    await expect(each.getByText('The restaurant has received ₹100.')).toBeVisible(LIVE);
    await expect(bill(each)).toContainText('Still to pay₹194');
  }

  // The second goes to pay and does not. A waiter looks at the bill and sees no money.
  await signIn(page, WAITER);
  await button(second, 'Pay ₹194 by UPI').click();
  await page.goto(billPage);
  await expect(page.getByText('Table 4 is paying ₹194 by UPI')).toBeVisible(LIVE);
  await accessible(page, 'table-pay-till');
  await button(page, 'It did not come').click();
  await expect(second.getByText(/The restaurant has not got ₹194 yet/)).toBeVisible(LIVE);

  // They pay a part, which the waiter has written down by hand. One tap is not enough then.
  await button(second, 'Another amount').click();
  await second.getByLabel('Amount').fill('40');
  await button(second, 'Pay ₹40 by UPI').click();
  await expect(page.getByText('Table 4 is paying ₹40 by UPI')).toBeVisible(LIVE);
  await post(page, '/api/docks/payments/payments', {
    ...{ billId: billPage.split('/').at(-1), method: 'upi', amountPaise: 4_000 },
    ...{ duePaise: 19_400, more: false, tenderedPaise: null, reference: null, shareIndex: null },
  });
  await page.goto('/#/');
  await button(page, 'It came, ₹40 from Table 4').click();
  await expect(button(page, 'It came, ₹40 from Table 4')).toBeHidden();
  await page.getByText('Table 4 is paying ₹40 by UPI').click();
  await expect(page.getByText(/A UPI payment of ₹40 is written down already/)).toBeVisible();
  await accessible(page, 'table-pay-maybe-taken');
  await button(page, 'Yes, it is counted').click();
  await expect(second.getByText('The restaurant has received ₹40.')).toBeVisible(LIVE);

  // Then they do pay, and the waiter confirms it on the bill.
  await button(second, 'Another amount').click();
  await second.getByLabel('Amount').fill('54');
  await button(second, 'Pay ₹54 by UPI').click();
  await expect(page.getByText('Table 4 is paying ₹54 by UPI')).toBeVisible(LIVE);
  await button(page, '₹54 came').click();
  await expect(bill(second)).toContainText('Still to pay₹100', LIVE);

  // The first goes to pay the rest, and pays it in cash meanwhile. Their phone offers no second way.
  await button(first, 'Pay ₹100 by UPI').click();
  await expect(first.getByRole('link', { name: 'Open UPI app' })).toBeVisible();
  await expect(page.getByText('Table 4 is paying ₹100 by UPI')).toBeVisible(LIVE);
  await post(page, '/api/docks/payments/payments', {
    ...{ billId: billPage.split('/').at(-1), method: 'cash', amountPaise: 10_000 },
    ...{ duePaise: 10_000, more: false, tenderedPaise: null, reference: null, shareIndex: null },
  });
  for (const each of [first, second]) {
    await expect(each.getByText('Nothing to pay now. Thank you!')).toBeVisible(LIVE);
    await expect(button(each, /by UPI$/)).toHaveCount(0);
  }
  await expect(first.getByRole('link', { name: 'Open UPI app' })).toHaveCount(0);
  await expect(first.getByText('made-up-cafe@okbank')).toHaveCount(0);
  await expect(button(first, 'I did not pay')).toBeVisible();
  await accessible(first, 'table-pay-paid-otherwise');
  // Staff are still asked, as the money may have come as well. One tap clears it.
  await expect(page.getByText('The bill is paid already. Is this money in it?')).toBeVisible(LIVE);
  await expect(button(page, 'No, it came as well')).toBeVisible(LIVE);
  await accessible(page, 'table-pay-till-paid-otherwise');
  await button(page, 'It did not come').click();
  await expect(page.getByText('Table 4 is paying ₹100 by UPI')).toBeHidden();
  await expect(page.getByText('Paid', { exact: true })).toBeVisible();
  await expect(button(first, 'I did not pay')).toHaveCount(0, LIVE);
  await expect(first.getByText(/has not got/)).toHaveCount(0);
  await accessible(second, 'table-pay-paid');
});

test('without a UPI ID the guest sees the bill and is asked to pay the waiter', async ({
  page,
  browser,
}) => {
  test.setTimeout(90_000);
  await setUp(page, 'menu,orders,qr,billing,payments');
  await addMenu(page);
  await signIn(page, OWNER);
  const made = (await call(page, '/api/docks/qr/places', {
    ...{ id: randomUUID(), kind: 'room', name: 'Room 1', section: null },
  })) as { code: { code: string } };
  const guest = await phone(browser, made.code.code);
  await button(guest, 'Add Masala dosa').click();
  await button(guest, /1 dish in the cart/).click();
  await button(guest, 'Send to your waiter').click();
  await expect(guest.getByText('Waiting for your waiter')).toBeVisible();
  const { orders } = (await call(page, '/api/docks/qr/orders?status=waiting')) as {
    orders: { orderId: string }[];
  };
  const orderId = orders[0]?.orderId ?? '';
  await call(page, `/api/docks/qr/orders/${orderId}/accept`, {});
  await post(page, '/api/docks/billing/tax', {
    ...{ regime: 'regular', typedTaxClass: 'gst_5', roundToRupee: true },
    ...{ discountLimitPercent: 10, serviceCharge: null },
  });
  await page.goto(`/#/d/billing/bills/make/${orderId}/${encodeURIComponent('Room 1')}`);
  await button(page, 'Make bill for ₹147').click();
  await expect(page.getByRole('region', { name: /^Bill / })).toContainText('₹147');
  await expect(heading(guest, 'Your orders')).toBeVisible();
  await expect(bill(guest)).toContainText('Total₹147', LIVE);
  await expect(guest.getByText('Pay your waiter or at the counter.')).toBeVisible();
  await expect(button(guest, /by UPI/)).toHaveCount(0);
});

test('a guest whose waiter took the order finds the bill, and no word that nothing was ordered', async ({
  page,
  browser,
}) => {
  test.setTimeout(90_000);
  await setUp(page, 'menu,orders,tables,qr,billing,payments');
  await addMenu(page);
  await signIn(page, OWNER);
  await post(page, '/api/docks/billing/tax', {
    ...{ regime: 'regular', typedTaxClass: 'gst_5', roundToRupee: true },
    ...{ discountLimitPercent: 10, serviceCharge: null },
  });
  const tableId = randomUUID();
  await post(page, '/api/docks/tables/tables', {
    id: randomUUID(),
    tables: [{ id: tableId, name: 'T7', sectionId: null, seats: 2 }],
  });
  const { codes } = (await call(page, '/api/docks/qr/places/codes', { placeIds: [tableId] })) as {
    codes: { code: string }[];
  };
  const guest = await phone(browser, codes[0]?.code ?? '');

  await page.goto('/#/d/tables/floor');
  await button(page, /^T7/).click();
  await button(page, '2').click();
  await button(page, 'Take order').click();
  await button(page, 'Add Masala dosa').click();
  await button(page, /Review order/).click();
  await button(page, 'Send order').click();
  await button(page, 'Back to T7').click();
  await button(page, 'Make bill').click();
  await button(page, 'Make bill for ₹147').click();

  await button(guest, /^Your bill, ₹147 to pay/).click({ timeout: 15_000 });
  await expect(bill(guest)).toContainText('Total₹147', LIVE);
  await expect(guest.getByText('No orders sent by phone')).toBeVisible();
  await expect(guest.getByText('What your waiter took down comes on your bill.')).toBeVisible();
  await expect(guest.getByText('Nothing ordered yet')).toHaveCount(0);
  await accessible(guest, 'table-pay-waiter-order');
});
