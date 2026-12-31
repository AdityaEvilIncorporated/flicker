import { expect, test, type Page } from '@playwright/test';
import {
  accessible,
  addMenu,
  button,
  call,
  DINER,
  go,
  heading,
  link,
  lookUp,
  MANAGER,
  phoneAt,
  post,
  setUp,
  signIn,
  WAITER,
} from './till';

/** A practice party in Tables and a practice order by QR (T-087), with a phone at the other end. */

const tile = (page: Page, name: string) =>
  page.getByRole('list', { name: /^Practice/ }).locator('li', { hasText: name });
const NOT_COUNTED = 'Not real guests, and never counted.';
const NOT_MADE = 'Nothing you order here is made or charged.';

async function addTable(page: Page, name: string) {
  const id = crypto.randomUUID();
  await post(page, '/api/docks/tables/tables', {
    id: crypto.randomUUID(),
    tables: [{ id, name, sectionId: null, seats: 4 }],
  });
}
const orderOn = async (phone: Page) => {
  await button(phone, /Masala dosa/).click();
  await button(phone, /Add to the cart/).click();
  await button(phone, /in the cart/).click();
  await button(phone, 'Send to your waiter').click();
  await expect(phone.getByText('Waiting for your waiter')).toBeVisible();
};
const practiceAddress = async (page: Page) => {
  const { code } = (await call(page, '/api/docks/qr/practice', {})) as { code: { code: string } };
  return `${DINER}/#/d/qr/view/${code.code}`;
};

test('a practice party and its QR order, from the setup list to the free table', async ({
  page,
  browser,
}) => {
  test.setTimeout(150_000);
  await setUp(page, 'menu,tables,orders,kitchen,qr');
  await addMenu(page);
  await addTable(page, 'T1');

  await signIn(page, MANAGER);
  await go(page, '#/d/tables/floor/practice');
  await expect(heading(page, 'Practice tables')).toBeVisible();
  await tile(page, 'Practice 1').getByRole('button').click();
  await button(page, '2').click();
  await button(page, 'Seat 2').click();
  await expect(page.getByText(NOT_COUNTED)).toBeVisible();

  // Moved: only the other practice table is offered.
  await page.getByText('More for this table').click();
  await link(page, 'Move').click();
  await expect(page.getByRole('radio')).toHaveCount(1);
  await page.getByRole('radio', { name: /Practice 2/ }).check();
  await button(page, 'Move to Practice 2').click();
  await expect(heading(page, 'Table Practice 2')).toBeVisible();
  await page.getByText('More for this table').click();
  await link(page, 'Join tables').click();
  await expect(page.getByRole('radio')).toHaveCount(1);
  await page.goBack();
  await expect(link(page, 'Show the practice code')).toBeVisible();
  await accessible(page, 'practice-qr-2-party');

  // On the floor they stand apart, and are not among the real tables.
  await go(page, '#/d/tables/floor');
  await expect(button(page, 'All (1)')).toBeVisible();
  await expect(page.getByText('Not real tables')).toBeVisible();
  await go(page, '#/d/tables/plan');
  await expect(button(page, /^Edit T1/)).toBeVisible();
  await expect(page.getByText('Practice 1')).toHaveCount(0);

  // The code, scanned by a phone.
  await go(page, '#/d/tables/floor/practice');
  await accessible(page, 'practice-qr-1-tables');
  await link(page, 'Practise an order by QR').click();
  await expect(page.getByLabel('Practice code')).toBeVisible();
  const phone = await phoneAt(browser, await practiceAddress(page));
  await expect(phone.getByText(NOT_MADE)).toBeVisible();
  await phone.screenshot({ path: 'test-results/orders/practice-qr-4-phone-menu.png' });
  await orderOn(phone);
  await expect(phone.getByText(NOT_MADE)).toBeVisible();
  await phone.screenshot({ path: 'test-results/orders/practice-qr-5-phone-sent.png' });
  await expect(link(page, /Order waiting/)).toBeVisible();
  await accessible(page, 'practice-qr-3-code');

  // The waiter accepts it. It has no token, and says practice wherever it shows.
  await signIn(page, WAITER);
  await go(page, '#/d/qr/orders');
  const waiting = page.getByRole('list', { name: 'Waiting' }).getByRole('listitem');
  await expect(waiting.getByText('Practice', { exact: true })).toBeVisible();
  await accessible(page, 'practice-qr-6-list');
  await go(page, '#/d/tables/floor');
  await expect(tile(page, 'Practice 1')).toContainText('Order to accept');
  await accessible(page, 'practice-qr-7-floor');
  await go(page, '#/d/qr/orders');
  await waiting.getByRole('button', { name: /^Accept/ }).click();
  await expect(phone.getByText('Waiting for your waiter')).toHaveCount(0);
  const all = (await call(page, '/api/docks/orders/orders')) as {
    orders: { orderId: string; practice: boolean; token: string | null; place: { name: string } }[];
  };
  const { orders } = all;
  expect(orders).toMatchObject([{ practice: true, token: null, place: { name: 'Practice 1' } }]);
  await go(page, '#/d/kitchen/board');

  // Whoever is not a manager can look after them, and not put them away.
  await go(page, '#/d/tables/floor/practice');
  await expect(tile(page, 'Practice 1')).toContainText(/Seated/);
  await expect(button(page, 'Put these tables away')).toHaveCount(0);
  await tile(page, 'Practice 2').getByRole('link').click();
  await expect(link(page, 'Show the practice code')).toHaveCount(0);

  // An order there without internet says so itself, and is practice once it has arrived.
  await button(page, 'Take order').click();
  await expect(button(page, /Masala dosa/)).toBeVisible();
  const sent = page.waitForRequest((r) => r.url().endsWith('/api/sync') && r.method() === 'POST');
  await page.context().setOffline(true);
  await button(page, /Masala dosa/).click();
  await button(page, /Review order/).click();
  await button(page, 'Send order').click();
  await expect(heading(page, 'Practice order sent')).toBeVisible();
  await page.context().setOffline(false);
  expect((await sent).postData()).toContain('\\"practice\\":true');

  // Paid for the whole table at once.
  await go(page, '#/d/tables/floor/practice');
  await tile(page, 'Practice 2').getByRole('link').click();
  await button(page, 'Mark ₹140 as paid').click();
  await page.getByRole('dialog').getByRole('button', { name: 'Cash' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Mark as paid' }).click();
  await expect(button(page, 'Mark ₹140 as paid')).toHaveCount(0);
  const both = (await call(page, '/api/docks/orders/orders')) as typeof all;
  expect(both.orders).toHaveLength(2);
  expect(both.orders.every((o) => o.practice && o.token === null)).toBe(true);
  await link(page, 'Free table').click();
  await button(page, 'Mark free').click();
  await button(page, 'Free anyway').click();

  await signIn(page, MANAGER);
  await go(page, '#/d/tables/floor/practice');
  await button(page, 'Put these tables away').click();
  await expect(page.getByText('Free both practice tables first.')).toBeVisible();
  await page
    .getByRole('status')
    .locator('div', { hasText: 'Free both practice tables first.' })
    .getByRole('button', { name: 'Dismiss' })
    .last()
    .click();
  const path = `/api/docks/orders/orders/${orders[0]?.orderId ?? ''}`;
  await post(page, `${path}/paid`, { totalPaise: 14_000 });
  for (const stage of ['preparing', 'ready', 'served']) {
    await post(page, `${path}/stage`, { stage });
  }
  await tile(page, 'Practice 1').getByRole('link').click();
  await link(page, 'Free table').click();
  await button(page, 'Mark free').click();
  await expect(page.getByText('Not real tables')).toBeVisible();
  await go(page, '#/d/tables/floor/practice');
  await button(page, 'Put these tables away').click();
  await expect(button(page, 'All (1)')).toBeVisible();
  await expect(page.getByText('Not real tables')).toHaveCount(0);
});

test('with neither Tables nor Orders, from the owner’s setup list', async ({ page, browser }) => {
  test.setTimeout(120_000);
  const { tenantId } = await setUp(page, 'menu,qr', { till: false });
  await addMenu(page);
  await go(page, '#/setup');
  await link(page, /Practise an order by QR/).click();
  await expect(heading(page, 'Practise an order by QR')).toBeVisible();
  await expect(page.getByLabel('Practice code')).toBeVisible();
  const phone = await phoneAt(browser, await practiceAddress(page));
  await expect(phone.getByText(NOT_MADE)).toBeVisible();
  await orderOn(phone);
  await link(page, /Order waiting/).click();
  await expect(page.getByText('Not a real order, and never counted.')).toBeVisible();
  await button(page, 'Accept').click();
  await expect(phone.getByText('Waiting for your waiter')).toHaveCount(0);
  await go(page, '#/setup');
  await expect(link(page, /Practise an order by QR.*Done/s)).toBeVisible();
  await accessible(page, 'practice-qr-8-setup');

  // It is no place to print a code for, and cannot be renamed.
  await go(page, '#/d/qr/places');
  await button(page, /^Practice/).click();
  await expect(button(page, 'Remove this place')).toBeVisible();
  await expect(button(page, 'Rename')).toHaveCount(0);

  // While our team has turned off ordering, there is nothing to practise.
  await lookUp(`/ordering?on=false&id=${tenantId}`);
  await page.goto('/#/setup');
  await page.reload();
  await expect(link(page, /Print your QR codes/)).toBeVisible();
  await expect(link(page, /Practise an order by QR/)).toHaveCount(0);
  await page.goto('/#/d/qr/places/practice');
  await expect(page.getByText('You can practise here once it is on again.')).toBeVisible();
});
