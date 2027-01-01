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
  nav,
  OWNER,
  post,
  setUp,
  signIn,
  WAITER,
} from './till';

/** What was sold, in a real browser on the real server. */

test.use({ actionTimeout: 10_000 });

const PHONE = { width: 360, height: 780 };
const COMPUTER = { width: 1366, height: 768 };
/** With the margins that browsers leave. */
const A4 = {
  format: 'A4',
  margin: { top: '10mm', bottom: '10mm', left: '10mm', right: '10mm' },
};
const reports = '/#/d/reports/reports';

async function checked(page: Page, name: string) {
  await page.setViewportSize(PHONE);
  await accessible(page, `reports-${name}-360`);
  await page.setViewportSize(COMPUTER);
  await accessible(page, `reports-${name}-1366`);
}
const region = (page: Page, name: string) => page.getByRole('region', { name, exact: true });
const tab = (page: Page, name: string) => page.getByRole('tab', { name, exact: true }).click();
const row = (page: Page, name: RegExp) => page.getByRole('row', { name });

async function shop(page: Page) {
  await page.setViewportSize(PHONE);
  await setUp(page, 'menu,orders,billing,payments,shifts,reports');
  await addMenu(page);
  await post(page, '/api/docks/billing/tax', {
    regime: 'regular',
    typedTaxClass: 'gst_5',
    roundToRupee: true,
    discountLimitPercent: 10,
    serviceCharge: null,
  });
}

async function order(page: Page, choose: () => Promise<void>) {
  await page.goto('/#/d/orders/pad');
  await expect(heading(page, 'New order')).toBeVisible();
  await choose();
  await button(page, /Review order/).click();
  await button(page, 'Send order').click();
  await button(page, 'Make bill').click();
}
async function takeCash(page: Page, rupees: string) {
  await button(page, `Take payment, ${rupees}`).click();
  await button(page, 'Cash').click();
  await button(page, 'Exact').click();
  await button(page, `Take ${rupees}`).click();
  await expect(button(page, /^Take payment/)).toBeHidden();
}

test('a manager reads the day, goes into a discount, and takes it along', async ({ page }) => {
  test.setTimeout(240_000);
  await shop(page);
  await signIn(page, CASHIER);
  await page.goto('/#/d/shifts/shift');
  await page.getByLabel('Cash in the drawer now').fill('500');
  await button(page, /^Open with/).click();
  await expect(heading(page, /^Open since/)).toBeVisible();

  await order(page, () => add(page, 'Masala dosa'));
  await button(page, 'Make bill for ₹147').click();
  await takeCash(page, '₹147');
  // 60 + 90 less ten percent is 135. CGST and SGST are 3.38 each, and the bill is in whole rupees.
  await order(page, async () => {
    for (const size of [/^Small/, /^Large/]) {
      await add(page, 'Lassi');
      await button(page, size).click();
      await button(page, 'Sweet').click();
      await button(page, /^Add ₹/).click();
    }
  });
  await button(page, 'Discount').click();
  await page.getByLabel('Percent', { exact: true }).fill('10');
  await button(page, 'Add discount').click();
  await button(page, 'Make bill for ₹142').click();
  await takeCash(page, '₹142');
  await button(page, 'Refund').click();
  await button(page, 'Amount').click();
  await page.getByLabel('Amount', { exact: true }).fill('42');
  await page.getByLabel('Manager', { exact: true }).selectOption({ label: MANAGER.name });
  for (const digit of MANAGER.pin) await button(page, digit).click();
  await expect(region(page, 'Refunds')).toContainText('₹100');
  await page.goto('/#/d/shifts/shift');
  await button(page, 'Close shift').click();
  await page.getByLabel('Cash in the drawer', { exact: true }).fill('740');
  await button(page, /^Close with/).click();

  await signIn(page, MANAGER);
  await page.setViewportSize(COMPUTER);
  await page.goto('/#/');
  await nav(page, 'Reports');
  await expect(page.getByText('billed on 2 bills')).toBeVisible();
  const bills = region(page, 'Bills');
  for (const line of [
    'Sales before tax₹275.00',
    'GST₹13.76',
    'Rounding₹0.24',
    'Total billed₹289.00',
    'Refunds, on credit notes−₹42.00',
    'Left after that₹247.00',
  ]) {
    await expect(bills).toContainText(line);
  }
  await expect(bills).toContainText('Discounts of ₹15 are already off.');
  await expect(region(page, 'Orders')).toContainText('Eat here, 2 orders₹290.00');
  await expect(region(page, 'Cash drawers')).toContainText('Shifts closed1');
  await expect(page.getByText('These figures may not be complete')).toBeHidden();
  await checked(page, 'summary');

  const [excel] = await Promise.all([
    page.waitForEvent('download'),
    button(page, 'Download Excel').click(),
  ]);
  expect(excel.suggestedFilename()).toMatch(/^report-\d{4}-\d\d-\d\d\.xlsx$/);
  await page.emulateMedia({ media: 'print' });
  await expect(heading(page, /^Reports, \d/)).toBeVisible();
  await expect(button(page, 'Download Excel')).toBeHidden();
  await expect(page.getByRole('tablist')).toBeHidden();
  const paper = await page.pdf({ ...A4, path: 'test-results/orders/reports-summary.pdf' });
  expect(paper.toString('latin1').match(/\/Type\s*\/Page\b/g)).toHaveLength(1);
  await page.emulateMedia({ media: null });

  // The days stay as chosen from one page to the next.
  await page.getByLabel('Days').selectOption('Last 7 days');
  await expect(region(page, 'Billed each day').getByRole('listitem')).toHaveCount(7);
  await checked(page, 'week');
  await tab(page, 'Items');
  await expect(page).toHaveURL(/items\/7-days$/);
  await expect(row(page, /^Lassi Large 1 ₹81/)).toBeVisible();
  await expect(row(page, /^Lassi Small 1 ₹54/)).toBeVisible();
  await expect(region(page, 'On the menu now, not sold on these days')).toContainText('Medu vada');
  await checked(page, 'items');
  await tab(page, 'Hours');
  await expect(page.getByRole('list', { name: 'orders by hour' })).toContainText('2 orders');
  await checked(page, 'hours');
  await tab(page, 'Tax');
  await expect(row(page, /^GST 5%/)).toBeVisible();
  await expect(row(page, /^Discounts 1 ₹15/)).toBeVisible();
  await checked(page, 'tax');
  await link(page, 'Refunds').click();
  await expect(page.getByText(/by Kiran, allowed by Farah/)).toBeVisible();
  await checked(page, 'refunds');
  await link(page, 'Back').click();
  await expect(page).toHaveURL(/tax\/7-days$/);

  await page.getByLabel('Days').selectOption('Other days');
  await page.getByLabel('From').fill('2026-12-02');
  await page.getByLabel('To', { exact: true }).fill('2026-12-01');
  await expect(page.getByText('The last day is before the first')).toBeVisible();
  await expect(button(page, 'Show')).toBeDisabled();
  await checked(page, 'other-days');
  await page.getByLabel('To', { exact: true }).fill('2026-12-03');
  await button(page, 'Show').click();
  await expect(page).toHaveURL(/tax\/2026-12-02_2026-12-03$/);
  await expect(page.getByText('No bills on these days')).toBeVisible();

  await page.setViewportSize(PHONE);
  await page.goto('/#/activity');
  await expect(page.getByText('Report downloaded as Excel').first()).toBeVisible();
});

test('only the owner and a manager see it, and alone it says what it needs', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize(COMPUTER);
  await setUp(page, 'reports');
  const day = new Date().toISOString().slice(0, 10);
  const path = `/api/docks/reports/summary?fromDay=${day}&toDay=${day}`;
  for (const who of [CASHIER, WAITER, KITCHEN]) {
    await signIn(page, who);
    await expect(link(page, 'Reports')).toBeHidden();
    await page.goto(reports);
    await expect(page.getByRole('tab', { name: 'Summary' })).toBeHidden();
    expect(await call(page, path)).not.toHaveProperty('missing');
  }
  for (const who of [MANAGER, OWNER]) {
    await signIn(page, who);
    await page.goto('/#/');
    await nav(page, 'Reports');
    await expect(heading(page, 'Nothing to report on yet')).toBeVisible();
    await tab(page, 'Items');
    await expect(heading(page, 'No dishes to count')).toBeVisible();
    await tab(page, 'Hours');
    await expect(heading(page, 'No hours to compare')).toBeVisible();
    await tab(page, 'Tax');
    await expect(heading(page, 'No tax or changes to show')).toBeVisible();
    await tab(page, 'Summary');
  }
  await checked(page, 'alone');
});

/** More than a test can sell: only the answers are made up here. */
test('a busy month fits, and says what may be missing', async ({ page, context }) => {
  test.setTimeout(120_000);
  const made = (path: string, body: object) =>
    page.route(`**/api/docks/reports/${path}?*`, async (route) => {
      const { searchParams } = new URL(route.request().url());
      const span = { fromDay: searchParams.get('fromDay'), toDay: searchParams.get('toDay') };
      await route.fulfill({ json: { ...span, missing, ...body } });
    });
  const missing = {
    devices: [{ name: 'Counter at the garden entrance', lastSeenAt: '2026-12-30T16:10:00Z' }],
    held: 2,
  };
  const sum = {
    ...{ bills: 3_412, taxablePaise: 412_345_600, cgstPaise: 10_308_640, sgstPaise: 10_308_640 },
    ...{ vatPaise: 2_400_000, roundOffPaise: 1_240, totalPaise: 435_364_120 },
    ...{ discountPaise: 8_123_400, serviceChargePaise: 3_200_000, refundedPaise: 1_234_500 },
    chargeOffPaise: 45_000,
  };
  const days = Array.from({ length: 31 }, (_, i) => ({
    ...{ ...sum, day: `2026-12-${String(i + 1).padStart(2, '0')}` },
    totalPaise: 9_000_000 + ((i * 37) % 11) * 900_000,
  }));
  await made('summary', {
    bills: { all: sum, days },
    orders: {
      channels: [
        { channel: 'dine_in', orders: 2_410, amountPaise: 320_000_000 },
        { channel: 'parcel', orders: 880, amountPaise: 90_000_000 },
      ],
      days: [],
    },
    paid: [
      { method: 'upi', paise: 301_234_500 },
      { method: 'cash', paise: 98_765_400 },
      { method: 'card', paise: 34_000_000 },
    ],
    drawers: {
      ...{ closed: 62, differencePaise: -43_000, unexplained: 2, notCompared: 1 },
      pettyPaise: 1_850_000,
    },
  });
  const dish = (i: number) => ({
    name: i % 9 === 0 ? 'Hyderabadi dum biryani with raita and mirchi ka salan' : `Dish ${i}`,
    variantName: i % 4 === 0 ? 'Family pack' : null,
    unit: i % 13 === 5 ? 'gram' : 'piece',
    quantity: 1_900 - i * 31,
    amountPaise: 41_234_500 - i * 612_300,
  });
  await made('items', {
    source: 'bills',
    items: Array.from({ length: 60 }, (_, i) => ({ ...dish(i), name: `${dish(i).name} ${i}` })),
    unsold: ['Kesar kulfi', 'Mutton rogan josh', 'Paan ice cream', 'Jal jeera'],
  });
  await made('hours', {
    source: 'orders',
    hours: [1, 2, 3, 4, 5, 6, 7].flatMap((weekday) =>
      [11, 12, 13, 14, 16, 19, 20, 21, 22, 0].map((hour) => ({
        ...{ weekday, hour },
        count: 8 + ((hour * 7 + weekday * 3) % 23) + (hour === 20 ? 40 : 0),
      })),
    ),
  });

  await page.setViewportSize(COMPUTER);
  await setUp(page, 'orders,billing,payments,shifts,reports');
  const month = `${reports}/summary/2026-12-01_2026-12-31`;
  await page.goto(month);
  await expect(page.getByText('billed on 3,412 bills')).toBeVisible();
  await expect(page.getByText(/^Counter at the garden entrance was last heard from/)).toBeVisible();
  await expect(link(page, 'Look at them')).toBeVisible();
  await expect(region(page, 'Cash drawers')).toContainText('₹430 short');
  await checked(page, 'month');
  await page.emulateMedia({ media: 'print' });
  const paper = await page.pdf({ ...A4, path: 'test-results/orders/reports-month.pdf' });
  expect(paper.toString('latin1').match(/\/Type\s*\/Page\b/g)).toHaveLength(1);
  await page.emulateMedia({ media: null });
  // Of the real server again: more days than the drawers are added up for.
  await page.unroute('**/api/docks/reports/summary?*');
  await page.goto(`${reports}/summary/2026-04-01_2026-12-31`);
  await expect(region(page, 'Cash drawers')).toContainText('at most 92 days');
  await checked(page, 'year');
  await page.goto(month);
  await tab(page, 'Items');
  await expect(page.getByRole('row')).toHaveCount(51);
  await page.getByLabel('Sort by').selectOption('Highest sales');
  await button(page, 'Show all 60 items').click();
  await expect(page.getByRole('row')).toHaveCount(61);
  await checked(page, 'month-items');
  await tab(page, 'Hours');
  await expect(heading(page, 'Busiest from 8 pm to 9 pm')).toBeVisible();
  await page.getByLabel('Weekday').selectOption('Sunday');
  await checked(page, 'month-hours');

  await context.setOffline(true);
  await expect(button(page, 'Download Excel')).toBeHidden();
});
