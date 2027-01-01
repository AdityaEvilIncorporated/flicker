import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import {
  accessible,
  addMenu,
  button,
  call,
  CASHIER,
  MANAGER,
  post,
  setUp,
  signIn,
  WAITER,
} from './till';

/**
 * A waiter adds dishes in Orders to an order that came by QR (T-086), with the guests' phone at the
 * other end, against the real server. All names are made up.
 */

const DINER = 'http://127.0.0.1:4174';
const SOON = { timeout: 10_000 };

const read = <T>(page: Page, path: string) => call(page, path) as Promise<T>;

test('dishes added in Orders wait for the guests, with and without internet', async ({
  page,
  browser,
  context,
}) => {
  test.setTimeout(180_000);
  await setUp(page, 'menu,orders,qr,kitchen');
  await addMenu(page);
  const placeId = randomUUID();
  await post(page, '/api/docks/qr/places', {
    id: placeId,
    kind: 'table',
    name: 'T4',
    section: null,
  });
  const { codes } = (await call(page, '/api/docks/qr/places/codes', {
    placeIds: [placeId],
  })) as { codes: { code: string }[] };

  const diner = await (
    await browser.newContext({ viewport: { width: 360, height: 740 } })
  ).newPage();
  await diner.goto(`${DINER}/#/d/qr/view/${codes[0]?.code}`);
  await button(diner, /Masala dosa/).click();
  await button(diner, /Add to the cart/).click();
  await button(diner, /in the cart/).click();
  await button(diner, 'Send to your waiter').click();
  await expect(diner.getByText('Waiting for your waiter')).toBeVisible();

  await signIn(page, WAITER);
  const { orders } = await read<{ orders: { orderId: string }[] }>(
    page,
    '/api/docks/qr/orders?status=waiting',
  );
  const orderId = orders[0]?.orderId ?? '';
  await post(page, `/api/docks/qr/orders/${orderId}/accept`, {});

  const addOne = async (dish: string) => {
    await button(page, 'Add items').click();
    await expect(page.getByText('The guests have to say OK to what you add.')).toBeVisible();
    await button(page, `Add ${dish}`).click();
    await button(page, /Review order/).click();
    await button(page, 'Add to order').click();
  };
  const waits = page.getByRole('region', { name: 'Waiting for the guests' });
  const lines = page.getByRole('list', { name: 'Lines' });

  // Asked in Orders, answered on the phone.
  await page.goto(`/#/d/orders/open/${orderId}`);
  await addOne('Medu vada');
  await expect(waits).toContainText('Waiting for the guests to say OK');
  await expect(waits).toContainText('1× Medu vada');
  await expect(lines).not.toContainText('Medu vada');
  await accessible(page, '90-waits-for-guests');
  const kitchen = async () => JSON.stringify(await read(page, '/api/docks/kitchen/board'));
  await expect.poll(kitchen, SOON).toContain('Masala dosa');
  expect(await kitchen()).not.toContain('Medu vada');
  await page.goto('/#/d/orders/open');
  await expect(page.getByText('Added dishes wait for the guests')).toBeVisible();
  await accessible(page, '91-list');
  await page.goto(`/#/d/orders/open/${orderId}`);
  await button(diner, /OK, looks good/).click(SOON);
  await expect(lines).toContainText('Medu vada', SOON);
  await expect(waits).toBeHidden();
  await expect.poll(kitchen, SOON).toContain('Medu vada');

  // A no is told where the waiter asked.
  await addOne('Medu vada');
  await expect(waits).toContainText('₹75');
  await button(diner, 'No, thanks').click(SOON);
  await expect(waits).toContainText('The guests said no to 1× Medu vada.', SOON);
  await accessible(page, '92-said-no');

  // Two without internet: both wait on the device, then with the guests, and arrive once.
  // The device keeps the list of open orders, so it has to have seen the no there.
  await page.goto('/#/d/orders/open');
  await expect(page.getByRole('list', { name: 'Orders' })).toContainText('T4');
  await expect(page.getByText('Added dishes wait for the guests')).toBeHidden(SOON);
  await page.goto(`/#/d/orders/open/${orderId}`);
  await expect(waits).toContainText('The guests said no');
  await context.setOffline(true);
  for (const dish of ['Medu vada', 'Medu vada']) {
    await button(page, 'Add items').click();
    await expect(page.getByText(/The guests are asked then/)).toBeVisible();
    await button(page, `Add ${dish}`).click();
    await button(page, /Review order/).click();
    await button(page, 'Add to order').click();
  }
  await expect(waits.getByText('1× Medu vada')).toHaveCount(2);
  await expect(page.getByText('₹215', { exact: true })).toBeVisible();
  await accessible(page, '93-offline');
  await context.setOffline(false);
  await button(diner, /OK, looks good/).click({ timeout: 30_000 });
  await expect(waits.getByText('1× Medu vada')).toHaveCount(1, SOON);

  // The second one is confirmed at the table, and a third is taken back.
  await addOne('Medu vada');
  const confirm = waits.getByRole('button', { name: /^Confirmed at table/ });
  const takeBack = waits.getByRole('button', { name: /^Take back/ });
  await expect(confirm).toHaveCount(2, SOON);
  await accessible(page, '96-answer-here');
  await confirm.first().click();
  await expect(confirm).toHaveCount(1, SOON);
  await takeBack.click();
  await expect(waits).toBeHidden(SOON);
  await expect(button(diner, /OK, looks good/)).toBeHidden(SOON);
  const { order } = await read<{ order: { totalPaise: number; lines: unknown[] } }>(
    page,
    `/api/docks/orders/orders/${orderId}`,
  );
  expect(order).toMatchObject({ totalPaise: 36_500 });
  expect(order.lines).toHaveLength(4);

  // Where only a manager may answer for guests, the waiter gets no buttons, and the manager does.
  await signIn(page, MANAGER);
  const saved = await page.evaluate(async (id) => {
    const res = await fetch('/api/settings/qr', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', 'x-record-id': id },
      body: JSON.stringify({ approverMode: 'manager_only' }),
    });
    return res.status;
  }, randomUUID());
  expect(saved).toBe(200);
  await signIn(page, WAITER);
  await page.goto(`/#/d/orders/open/${orderId}`);
  const answered = page.waitForResponse((r) => r.url().endsWith(`/api/docks/qr/orders/${orderId}`));
  await addOne('Medu vada');
  await answered;
  await expect(waits).toContainText('1× Medu vada');
  await expect(waits.getByRole('button')).toHaveCount(0);
  await expect(waits).toContainText('A manager, or whoever accepts QR orders here, can answer');
  await accessible(page, '97-who-can-answer');
  await signIn(page, MANAGER);
  await page.goto(`/#/d/orders/open/${orderId}`);
  await takeBack.click(SOON);
  await expect(waits).toBeHidden(SOON);

  // Once they have paid, nobody can begin to add to it, with or without internet.
  const paid = page.getByText('The guests have paid this order. Take a new order for the table.');
  await signIn(page, CASHIER);
  await page.goto(`/#/d/orders/open/${orderId}`);
  await expect(button(page, 'Add items')).toBeVisible();
  await button(page, /^Mark .* as paid$/).click();
  await button(page, 'Mark as paid').click();
  await expect(paid).toBeVisible(SOON);
  await expect(button(page, 'Add items')).toBeHidden();
  await accessible(page, '94-paid');
  await page.goto('/#/d/orders/open');
  await expect(page.getByRole('list', { name: 'Orders' })).toContainText('T4');
  await context.setOffline(true);
  await page.goto(`/#/d/orders/open/${orderId}`);
  await expect(paid).toBeVisible();
  await expect(button(page, 'Add items')).toBeHidden();
  await page.goto(`/#/d/orders/pad/add/${orderId}`);
  await expect(page.getByText('This order is paid')).toBeVisible();
  await expect(paid).toBeVisible();
  await accessible(page, '95-paid-pad');
  await context.setOffline(false);
});
