import { randomUUID } from 'node:crypto';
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
  listed,
  MANAGER,
  must,
  nav,
  OWNER,
  post,
  setUp,
  signIn,
  WAITER,
  type Listed,
} from './till';

/** The order screens against the real server, as each role uses them. All names are made up. */

async function openOrders(page: Page) {
  return page.evaluate(async () => {
    const res = await fetch('/api/docks/orders/orders?open=true&limit=200');
    const body = (await res.json()) as { total: number };
    return body.total;
  });
}

test('a cashier and a waiter take, change and hand over orders', async ({ page }) => {
  test.setTimeout(240_000);
  await setUp(page, 'menu,orders,kitchen');
  await addMenu(page);

  // Three items to a token.
  await signIn(page, CASHIER);
  await expect(heading(page, 'New order')).toBeVisible();
  await expect(page.getByRole('list', { name: 'Items' })).toBeVisible();
  await accessible(page, '01-pad');
  const began = Date.now();
  await add(page, 'Masala dosa');
  await add(page, 'Medu vada');
  await add(page, 'Filter coffee');
  await button(page, /Review order/).click();
  await button(page, 'Send order').click();
  await expect(page.getByText(/^Token/)).toContainText(/[A-Z]-1/);
  const seconds = (Date.now() - began) / 1000;
  test.info().annotations.push({ type: 'seconds to token', description: seconds.toFixed(1) });
  expect(seconds).toBeLessThan(15);
  await expect(page.getByText('₹260', { exact: true })).toBeVisible();
  await accessible(page, '02-sent');
  await button(page, 'Mark ₹260 as paid').click();
  await expect(page.getByText('Marked as paid')).toBeVisible();

  // Quick sell takes the money with the order.
  await button(page, 'New order').click();
  await link(page, 'Quick').click();
  await button(page, /^Filter coffee/).click();
  await button(page, /^Filter coffee/).click();
  await button(page, /^Medu vada/).click();
  await accessible(page, '03-quick');
  await button(page, 'Collect ₹165 before tax').click();
  await expect(page.getByText(/^Token/)).toContainText(/[A-Z]-2/);
  await expect(page.getByText('Marked as paid')).toBeVisible();

  // Sizes, a choice, a weight, a note, parcel.
  await signIn(page, WAITER);
  await nav(page, 'New order');
  await add(page, 'Lassi');
  await expect(button(page, 'Choose Flavour')).toBeDisabled();
  await button(page, /^Large/).click();
  await button(page, 'Salted').click();
  await accessible(page, '04-choose');
  await button(page, 'Add ₹90').click();
  await add(page, 'Kaju sweet');
  await button(page, '250 g').click();
  await accessible(page, '05-weigh');
  await button(page, 'Add ₹225').click();
  await add(page, 'Filter coffee');
  await button(page, /Review order/).click();
  await button(page, 'Parcel').click();
  await expect(page.getByText('₹365')).toBeVisible();
  await button(page, 'Note for Lassi').click();
  await button(page, 'Less spicy').click();
  await button(page, 'Save note').click();
  await expect(page.getByText('Note: Less spicy')).toBeVisible();
  await accessible(page, '06-cart');

  // The answer is lost after the server saved: the device keeps the same order, and it is there once.
  const before = await openOrders(page);
  await page.route('**/api/docks/orders/orders', async (route) => {
    await route.fetch();
    await route.abort();
  });
  await button(page, 'Send order').click();
  await expect(heading(page, 'Order taken')).toBeVisible();
  await page.unroute('**/api/docks/orders/orders');
  await expect(page.getByRole('status', { name: 'Sync' })).toHaveText('Synced');
  await expect(page.getByText('Not sent yet')).toBeHidden();
  expect(await openOrders(page)).toBe(before + 1);
  // The device priced it exactly as Menu did, or the server would hold it as another order.
  expect(await call(page, '/api/sync/records')).toMatchObject({ records: [] });

  // Without internet: quick sell with its money, and a phone order without the customer list.
  // Phone orders are for who has the customer list.
  await signIn(page, CASHIER);
  await nav(page, 'New order');
  await page.context().setOffline(true);
  await link(page, 'Quick').click();
  await button(page, /^Medu vada/).click();
  await button(page, 'Collect ₹75 before tax').click();
  await expect(heading(page, 'Order taken')).toBeVisible();
  await expect(page.getByText('Marked as paid')).toBeVisible();
  await expect(page.getByText('Not sent yet').first()).toBeVisible();
  await button(page, 'New order').click();
  await add(page, 'Masala dosa');
  await link(page, 'Phone').click();
  await expect(page.getByLabel("Caller's mobile")).toBeDisabled();
  await expect(page.getByText('The customer list needs the internet')).toBeVisible();
  await accessible(page, '07-offline-phone');
  await button(page, 'Send phone order').click();
  await expect(heading(page, 'Order taken')).toBeVisible();
  await page.context().setOffline(false);
  await expect(page.getByRole('status', { name: 'Sync' })).toHaveText('Synced');
  await expect(page.getByText('Not sent yet')).toHaveCount(0);
  expect(await openOrders(page)).toBe(before + 3);

  // Held, then sent from Orders.
  await button(page, 'New order').click();
  await add(page, 'Masala dosa');
  await button(page, /Review order/).click();
  await button(page, 'Hold').click();
  await accessible(page, '08-hold');
  await button(page, 'Hold, remind in 15 minutes').click();
  await expect(page.getByText('Order held')).toBeVisible();
  await expect(button(page, 'Send now')).toBeVisible();
  await accessible(page, '09-held');
  while (await button(page, 'Dismiss').count()) await button(page, 'Dismiss').first().click();
  await button(page, 'Send now').click();
  await expect(button(page, 'Send now')).toBeHidden();

  // More on an order that is in the kitchen.
  await button(page, 'Add items').click();
  await add(page, 'Filter coffee');
  await button(page, /Review order/).click();
  await button(page, 'Add to order').click();
  await expect(page.getByRole('list', { name: 'Lines' })).toContainText('Filter coffee');

  // Pay first: the kitchen hears of it once it is paid.
  await expect(page.getByText('Waiting for payment')).toBeVisible();
  await button(page, 'Mark ₹185 as paid').click();
  await page.getByRole('dialog').getByRole('button', { name: 'Mark as paid' }).click();
  await expect(button(page, 'Mark ready')).toBeVisible();

  // Cancelling what was sent needs a manager's PIN.
  await link(page, 'Cancel Filter coffee').click();
  await expect(page.getByLabel('Manager', { exact: true })).toBeVisible();
  await page.getByLabel('Manager', { exact: true }).selectOption({ label: 'Farah' });
  const pin = async (digits: string) => {
    for (const d of digits) await button(page, d).click();
  };
  await pin('0000');
  await expect(page.getByRole('alert')).toBeVisible();
  await accessible(page, '10-cancel-pin');
  await pin(MANAGER.pin);
  await expect(page.getByRole('list', { name: 'Lines' })).toContainText(
    'Cancelled: Guest changed their mind',
  );
  await accessible(page, '11-detail');
  await button(page, 'Mark ready').click();
  await expect(page.getByText('Ready', { exact: true })).toBeVisible();

  await signIn(page, WAITER);
  await nav(page, 'Orders');
  await expect(page.getByRole('list', { name: 'Orders' })).toBeVisible();
  await accessible(page, '12-open-orders');
  // Finished orders together are the day's sales.
  await expect(button(page, 'Finished')).toHaveCount(0);
  await go(page, '#/d/orders/tokens');
  await expect(page.getByRole('list', { name: 'Tokens' })).toBeVisible();
  await accessible(page, '13-tokens');

  // Phone order, with the caller put on the customer list: not for a waiter.
  await nav(page, 'New order');
  await expect(link(page, 'Phone')).toHaveCount(0);
  await signIn(page, CASHIER);
  await nav(page, 'New order');
  await add(page, 'Masala dosa');
  await link(page, 'Phone').click();
  await page.getByLabel("Caller's mobile").fill('9000012345');
  await page.getByLabel("Caller's name").fill('Test Caller');
  await accessible(page, '14-phone');
  await button(page, 'Send phone order').click();
  await expect(heading(page, 'Order taken')).toBeVisible();
  await link(page, 'See the order').click();
  await expect(page.getByText('Test Caller')).toBeVisible();

  // The cashier sees what is finished.
  await nav(page, 'Orders');
  await button(page, 'Finished').click();
  await expect(page.getByRole('heading', { name: /Finished orders/ })).toBeVisible();

  // The kitchen is offered none of these screens.
  await signIn(page, KITCHEN);
  await expect(
    page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'New order' }),
  ).toBeHidden();

  // Settings, then switched off: orders are read, nothing is offered.
  await signIn(page, OWNER);
  await page.goto('/#/d/orders/settings');
  await expect(button(page, 'Pay later')).toBeVisible();
  await page.getByLabel('New letter').fill('k');
  await button(page, 'Change letter').click();
  await expect(page.getByText("This device's token letter: K")).toBeVisible();
  await button(page, 'Dismiss').click();
  await button(page, 'Pay later').click();
  await expect(button(page, 'Pay later')).toHaveAttribute('aria-pressed', 'true');
  await accessible(page, '15-settings');
  await post(page, '/api/docks/orders/disable', { confirm: true });
  await expect(page.getByRole('status').filter({ hasText: 'switched off' })).toBeVisible();
  await page.goto('/#/d/orders/open');
  await expect(page.getByRole('list', { name: 'Orders' })).toBeVisible();
  await expect(button(page, 'New order')).toBeHidden();
  await accessible(page, '16-switched-off');
});

test('with Menu off, items and prices are typed', async ({ page }) => {
  test.setTimeout(120_000);
  await setUp(page, 'orders');
  await signIn(page, WAITER);
  await nav(page, 'Orders');
  await expect(heading(page, 'No open orders')).toBeVisible();
  await accessible(page, '20-no-orders');
  await nav(page, 'New order');
  await page.getByLabel('Item', { exact: true }).fill('Tea');
  await page.getByLabel('Price for one').fill('15');
  await page.getByLabel('How many').selectOption('2');
  await button(page, 'Add item').click();
  await accessible(page, '21-typed');
  await button(page, /Review order/).click();
  await button(page, 'Send order').click();
  await expect(heading(page, 'Order taken')).toBeVisible();
  await expect(page.getByText('₹30', { exact: true })).toBeVisible();
});

test('an order for a table seats it, and has no token', async ({ page }) => {
  test.setTimeout(120_000);
  await setUp(page, 'menu,orders,tables');
  await addMenu(page);
  const tableId = randomUUID();
  await post(page, '/api/docks/tables/tables', {
    id: randomUUID(),
    tables: [{ id: tableId, name: 'T-3', sectionId: null, seats: 4, shape: 'square' }],
  });
  await signIn(page, WAITER);
  await page.goto(`/#/d/orders/pad/table/${tableId}`);
  await expect(heading(page, 'T-3')).toBeVisible();
  await add(page, 'Masala dosa');
  await accessible(page, '30-table-pad');
  await button(page, /Review order/).click();
  await button(page, 'Send order').click();
  await expect(heading(page, 'Order taken')).toBeVisible();
  await expect(page.getByText(/^Token/)).toBeHidden();
  await link(page, 'See the order').click();
  await expect(heading(page, 'T-3')).toBeVisible();
  await expect(button(page, 'Mark served')).toBeVisible();
  await accessible(page, '31-table-order');
});

const names = (orders: Listed[]) => orders.map((o) => o.lines.map((l) => l.name).sort());

const SEND = '**/api/docks/orders/orders';

test('nothing picked is lost, sent twice or changed unseen', async ({ page }) => {
  test.setTimeout(150_000);
  // The owner's own browser keeps no records, so a lost answer is cleared up with the server.
  await setUp(page, 'menu,orders', { till: false });
  await addMenu(page);
  await nav(page, 'New order');

  // Quick sell has a cart of its own.
  await add(page, 'Masala dosa');
  await link(page, 'Quick').click();
  await button(page, /^Medu vada/).click();
  // While it is on its way, nothing more can be tapped into it.
  await page.route(SEND, async (route) => {
    await new Promise((done) => setTimeout(done, 1500));
    await route.continue();
  });
  await button(page, /^Collect/).click();
  await expect(button(page, /^Filter coffee/)).toBeDisabled();
  await expect(heading(page, 'Order taken')).toBeVisible();
  await page.unroute(SEND);
  expect(names(await listed(page))).toEqual([['Medu vada']]);
  await button(page, 'New order').click();
  await expect(button(page, /1 item, ₹140/)).toBeVisible();

  // The answer is lost, then more is picked: it is added to what was saved, not thrown away.
  await button(page, /Review order/).click();
  await page.route(SEND, async (route) => {
    await route.fetch();
    await route.abort();
  });
  await button(page, 'Send order').click();
  await expect(page.getByRole('alert')).toContainText('No answer from the server');
  await page.unroute(SEND);
  await button(page, 'Add more').click();
  await add(page, 'Filter coffee');
  await button(page, /Review order/).click();
  await button(page, 'Send order').click();
  await expect(page.getByText('The items added since are not on it yet')).toBeVisible();
  await expect(page.getByRole('list', { name: 'Order' })).toContainText('Filter coffee');
  await expect(page.getByRole('list', { name: 'Order' })).not.toContainText('Masala dosa');
  await button(page, 'Add to order').click();
  await expect(page.getByRole('list', { name: 'Lines' })).toContainText('Filter coffee');
  expect(names(await listed(page))).toContainEqual(['Filter coffee', 'Masala dosa']);
  expect(await listed(page)).toHaveLength(2);

  // The sum asked about does not change under the finger.
  const { orderId } = must((await listed(page)).find((o) => !o.markedPaid));
  await page.goto(`/#/d/orders/open/${orderId}`);
  await button(page, 'Mark ₹185 as paid').click();
  const dialog = page.getByRole('dialog');
  // Someone adds to the order while the question is open.
  await call(page, `/api/docks/orders/orders/${orderId}/lines`, {
    lines: [
      {
        lineId: randomUUID(),
        amount: { unit: 'piece', count: 1 },
        note: null,
        typed: { name: 'Water', unitPaise: 2000, taxClass: null },
      },
    ],
    totalPaise: 2000,
  });
  await expect(page.getByRole('list', { name: 'Lines', includeHidden: true })).toContainText(
    'Water',
  );
  await expect(dialog).toContainText('Take ₹185?');
  await dialog.getByRole('button', { name: 'Mark as paid' }).click();
  await expect(page.getByText('The price changed')).toBeVisible();
  await expect(button(page, 'Mark ₹205 as paid')).toBeVisible();
  expect(must((await listed(page)).find((o) => o.orderId === orderId)).markedPaid).toBe(false);

  while (await button(page, 'Dismiss').count()) await button(page, 'Dismiss').first().click();

  // What is sold by weight has sizes too.
  await nav(page, 'New order');
  await add(page, 'Burfi');
  await button(page, /^Pista/).click();
  await button(page, '250 g').click();
  await button(page, 'Add ₹300').click();
  await button(page, /Review order/).click();
  await button(page, 'Send order').click();
  await expect(heading(page, 'Order taken')).toBeVisible();
  expect((await listed(page)).some((o) => o.lines.some((l) => l.variantName === 'Pista'))).toBe(
    true,
  );

  // Taken off after a lost answer: it is on the saved order, and the screen says so.
  await button(page, 'New order').click();
  await add(page, 'Masala dosa');
  await add(page, 'Medu vada');
  await button(page, /Review order/).click();
  await page.route(SEND, async (route) => {
    await route.fetch();
    await route.abort();
  });
  await button(page, 'Send order').click();
  await expect(page.getByRole('alert')).toContainText('No answer from the server');
  await page.unroute(SEND);
  await button(page, 'One less Medu vada').click();
  await button(page, 'Send order').click();
  await expect(page.getByText('The order still has Medu vada')).toBeVisible();
  await expect(page.getByRole('list', { name: 'Lines' })).toContainText('Medu vada');

  // Money that could not be marked is told on the page that follows, which offers it again.
  await nav(page, 'New order');
  await link(page, 'Quick').click();
  await button(page, /^Medu vada/).click();
  await page.route('**/orders/*/paid', (route) =>
    route.fulfill({ status: 403, json: { error: { code: 'FORBIDDEN', message: 'No' } } }),
  );
  await button(page, /^Collect/).click();
  await expect(heading(page, 'Order taken')).toBeVisible();
  await expect(button(page, 'Dismiss')).toBeVisible();
  await expect(button(page, /^Mark .* as paid$/)).toBeVisible();
});

test('a table order follows its party, and the next party is served', async ({ page }) => {
  test.setTimeout(120_000);
  await setUp(page, 'menu,orders,tables');
  await addMenu(page);
  const [first, second] = [randomUUID(), randomUUID()];
  await post(page, '/api/docks/tables/tables', {
    id: randomUUID(),
    tables: [
      { id: first, name: 'T-3', sectionId: null, seats: 4, shape: 'square' },
      { id: second, name: 'T-4', sectionId: null, seats: 4, shape: 'square' },
    ],
  });
  await signIn(page, WAITER);
  const pick = async () => {
    await page.goto(`/#/d/orders/pad/table/${first}`);
    await expect(heading(page, 'T-3')).toBeVisible();
    await add(page, 'Masala dosa');
    await button(page, /Review order/).click();
  };
  const sendIt = async () => {
    await button(page, 'Send order').click();
    await expect(heading(page, 'Order taken')).toBeVisible();
  };
  await pick();
  await sendIt();
  const [order] = await listed(page);
  await call(page, `/api/docks/orders/orders/${must(order).orderId}/stage`, { stage: 'served' });
  await call(page, `/api/docks/orders/orders/${must(order).orderId}/paid`, { totalPaise: 14000 });
  const sittingAt = async (tableId: string) => {
    const floor = (await call(page, '/api/docks/tables')) as {
      tables: { id: string; sittingId: string | null }[];
    };
    return must(floor.tables.find((t) => t.id === tableId)?.sittingId);
  };
  await call(page, `/api/docks/tables/sittings/${await sittingAt(first)}/free`, {});

  // The next party, at the same table, from the same app.
  await pick();
  await sendIt();
  expect((await listed(page)).map((o) => o.place?.name)).toEqual(['T-3']);

  // The party moves while more is being picked for them.
  await pick();
  await call(page, `/api/docks/tables/sittings/${await sittingAt(first)}/move`, {
    from: [first],
    to: [second],
  });
  await comeBack(page);
  await sendIt();
  expect((await listed(page)).map((o) => o.place?.name)).toEqual(['T-4', 'T-4']);
});
