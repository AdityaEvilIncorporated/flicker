import { randomUUID } from 'node:crypto';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

/** The order screens against the real server, as each role uses them. All names are made up. */

const lookUp = async <T>(path: string) =>
  (await (await fetch(`http://127.0.0.1:3001${path}`)).json()) as T;

const person = (name: string, role: string, pin: string) => ({ id: randomUUID(), name, role, pin });
const OWNER = person('Meera', 'owner', '2580');
const MANAGER = person('Farah', 'manager', '8642');
const WAITER = person('Ravi', 'waiter', '4826');
const CASHIER = person('Kiran', 'cashier', '1593');
const KITCHEN = person('Asha', 'kitchen', '7391');

async function post(page: Page, path: string, body: Record<string, unknown>) {
  const status = await page.evaluate(
    async ([to, json, id]) => {
      const res = await fetch(to, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-record-id': id },
        body: json,
      });
      return res.status;
    },
    [path, JSON.stringify(body), String(body['id'] ?? randomUUID())] as const,
  );
  expect([200, 201], path).toContain(status);
}

async function accessible(page: Page, name: string) {
  const { violations } = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze();
  expect(
    violations.map((v) => `${v.id} ${v.nodes[0]?.html ?? ''}`),
    name,
  ).toEqual([]);
  const sideways = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  expect(sideways, `${name} horizontal overflow`).toBeLessThanOrEqual(0);
  await page.screenshot({ path: `test-results/orders/${name}.png` });
}

const comeBack = (page: Page) =>
  page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));

async function signIn(page: Page, who: typeof OWNER) {
  await comeBack(page);
  const change = page.getByRole('button', { name: 'Switch', exact: true });
  const names = page.getByRole('list', { name: 'Staff' });
  await expect(change.or(names)).toBeVisible();
  if (await change.isVisible()) await change.click();
  await names.getByRole('button', { name: new RegExp(`^${who.name}`) }).click();
  for (const digit of who.pin) await page.getByRole('button', { name: digit, exact: true }).click();
  await page.getByRole('button', { name: 'Unlock', exact: true }).click();
  await expect(page.getByRole('navigation', { name: 'Main' })).toBeVisible();
}

async function setUp(page: Page, docks: string) {
  const r = await lookUp<{ tenantId: string; outletId: string; email: string }>(
    `/restaurant?dock=${docks}`,
  );
  // Its own address, so that the sign-in limit counts each test alone.
  await page.setExtraHTTPHeaders({
    'cf-connecting-ip': `198.51.100.${Math.ceil(Math.random() * 250)}`,
  });
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  await post(page, '/api/auth/email-otp/send', { email: r.email });
  let otp: string | null = null;
  await expect.poll(async () => (otp = await lookUp(`/otp?email=${r.email}`))).toBeTruthy();
  await post(page, '/api/auth/email-otp/verify', { email: r.email, otp });
  await post(page, '/api/auth/select-tenant', { tenantId: r.tenantId });
  for (const who of [OWNER, MANAGER, WAITER, CASHIER, KITCHEN]) {
    await post(page, '/api/staff', who);
  }
  await post(page, '/api/devices', { id: randomUUID(), name: 'Till', outletId: r.outletId });
  await signIn(page, OWNER);
}

const item = (categoryId: string, taxId: string, name: string, extra: object) => ({
  categoryId,
  taxId,
  photoId: null,
  name,
  description: null,
  diet: 'veg',
  soldBy: 'piece',
  channels: ['dine_in', 'parcel'],
  prices: { pricePaise: 5000, parcelPaise: null, deliveryPaise: null },
  variants: [],
  groups: [],
  parts: [],
  ...extra,
});

const price = (pricePaise: number, parcelPaise: number | null = null) => ({
  prices: { pricePaise, parcelPaise, deliveryPaise: null },
});

async function addMenu(page: Page) {
  const [dosa, drinks, taxId] = [randomUUID(), randomUUID(), randomUUID()];
  await post(page, '/api/docks/menu/categories', { id: dosa, record: { name: 'Tiffin' } });
  await post(page, '/api/docks/menu/categories', { id: drinks, record: { name: 'Drinks' } });
  await post(page, '/api/docks/menu/taxes', {
    id: taxId,
    record: { name: 'GST 5%', taxClass: 'gst_5' },
  });
  const items = [
    item(dosa, taxId, 'Masala dosa', price(14000)),
    item(dosa, taxId, 'Medu vada', price(7500)),
    item(dosa, taxId, 'Kaju sweet', { ...price(90000), soldBy: 'weight' }),
    item(dosa, taxId, 'Burfi', {
      soldBy: 'weight',
      prices: null,
      variants: [
        { id: randomUUID(), name: 'Plain', ...price(50000).prices },
        { id: randomUUID(), name: 'Pista', ...price(120000).prices },
      ],
    }),
    item(drinks, taxId, 'Filter coffee', price(4500, 5000)),
    item(drinks, taxId, 'Lassi', {
      prices: null,
      variants: [
        { id: randomUUID(), name: 'Small', ...price(6000).prices },
        { id: randomUUID(), name: 'Large', ...price(9000).prices },
      ],
      groups: [
        {
          id: randomUUID(),
          name: 'Flavour',
          min: 1,
          max: 1,
          choices: ['Sweet', 'Salted'].map((name) => ({ id: randomUUID(), name, pricePaise: 0 })),
        },
      ],
    }),
  ];
  for (const record of items) {
    await post(page, '/api/docks/menu/items', { id: randomUUID(), record });
  }
}

const nav = (page: Page, name: string) =>
  page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name, exact: true }).click();
const button = (page: Page, name: string | RegExp) =>
  page.getByRole('button', { name, exact: typeof name === 'string' });
const link = (page: Page, name: string) => page.getByRole('link', { name, exact: true });
const heading = (page: Page, name: string | RegExp) => page.getByRole('heading', { name });
const add = (page: Page, name: string) => button(page, `Add ${name}`).click();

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
  await expect(heading(page, 'Counter')).toBeVisible();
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

  // Without internet the order stays on the screen.
  await page.context().setOffline(true);
  await expect(page.getByText('No internet, so orders cannot be saved')).toBeVisible();
  await button(page, 'Send order').click();
  await expect(page.getByText('No answer from the server')).toBeVisible();
  await expect(page.getByRole('list', { name: 'Order' })).toContainText('Lassi');
  await accessible(page, '07-offline');
  await page.context().setOffline(false);

  // The answer is lost after the server saved: sending again makes no second order.
  const before = await openOrders(page);
  await page.route('**/api/docks/orders/orders', async (route) => {
    await route.fetch();
    await route.abort();
  });
  await button(page, 'Send order').click();
  await expect(page.getByText('No answer from the server')).toBeVisible();
  await page.unroute('**/api/docks/orders/orders');
  await button(page, 'Send order').click();
  await expect(heading(page, 'Order taken')).toBeVisible();
  expect(await openOrders(page)).toBe(before + 1);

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
    await button(page, 'Unlock').click();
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

  await nav(page, 'Orders');
  await expect(page.getByRole('list', { name: 'Orders' })).toBeVisible();
  await accessible(page, '12-open-orders');
  await link(page, 'Token board').click();
  await expect(page.getByRole('list', { name: 'Tokens' })).toBeVisible();
  await accessible(page, '13-tokens');

  // Phone order, with the caller put on the customer list.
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

  // The cashier hands over what is ready and paid.
  await signIn(page, CASHIER);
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

async function call(page: Page, path: string, body?: object) {
  return page.evaluate(
    async ([to, json, id]) => {
      const res = await fetch(to, {
        method: json ? 'POST' : 'GET',
        headers: { 'content-type': 'application/json', 'x-record-id': id },
        ...(json ? { body: json } : {}),
      });
      return (await res.json()) as unknown;
    },
    [
      path,
      body ? JSON.stringify(body) : '',
      String((body as { id?: string })?.id ?? randomUUID()),
    ] as const,
  );
}

function must<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error('missing');
  return value;
}

interface Listed {
  orderId: string;
  stage: string;
  markedPaid: boolean;
  totalPaise: number;
  place: { name: string } | null;
  lines: { name: string; variantName: string | null }[];
}
const listed = async (page: Page) =>
  ((await call(page, '/api/docks/orders/orders?open=true&limit=200')) as { orders: Listed[] })
    .orders;
const names = (orders: Listed[]) => orders.map((o) => o.lines.map((l) => l.name).sort());

const SEND = '**/api/docks/orders/orders';

test('nothing picked is lost, sent twice or changed unseen', async ({ page }) => {
  test.setTimeout(150_000);
  await setUp(page, 'menu,orders');
  await addMenu(page);
  await signIn(page, MANAGER);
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
  await expect(button(page, /1 item · ₹140/)).toBeVisible();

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
