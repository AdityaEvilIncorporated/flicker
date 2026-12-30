import { randomUUID } from 'node:crypto';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Browser, type Page } from '@playwright/test';

/**
 * The staff screens of QR ordering, as each role uses them, with a diner's phone at the other end,
 * all against the real server. All names are made up.
 */

const DINER = 'http://127.0.0.1:4174';

const lookUp = async <T>(path: string) =>
  (await (await fetch(`http://127.0.0.1:3001${path}`)).json()) as T;

const person = (name: string, role: string, pin: string) => ({ id: randomUUID(), name, role, pin });
const OWNER = person('Meera', 'owner', '2580');
const MANAGER = person('Dev', 'manager', '3691');
const WAITER = person('Ravi', 'waiter', '4826');
const OTHER = person('Asha', 'waiter', '7391');
const CASHIER = person('Kiran', 'cashier', '1593');

async function send(page: Page, method: string, path: string, body?: unknown) {
  return page.evaluate(
    async ([verb, to, json, id]) => {
      const res = await fetch(to, {
        method: verb,
        headers: { 'content-type': 'application/json', 'x-record-id': id },
        ...(json === '' ? {} : { body: json }),
      });
      return { status: res.status, body: (await res.json()) as unknown };
    },
    [
      method,
      path,
      body === undefined ? '' : JSON.stringify(body),
      (body as { id?: string })?.id ?? randomUUID(),
    ] as const,
  );
}
async function post(page: Page, path: string, body: Record<string, unknown>) {
  expect([200, 201], path).toContain((await send(page, 'POST', path, body)).status);
}

const button = (page: Page, name: string | RegExp) =>
  page.getByRole('button', { name, exact: typeof name === 'string' });
const link = (page: Page, name: string | RegExp) =>
  page.getByRole('link', { name, exact: typeof name === 'string' });
const heading = (page: Page, name: string | RegExp) =>
  page.getByRole('heading', { name, exact: typeof name === 'string' });
const go = async (page: Page, hash: string) => {
  await page.evaluate((to) => (window.location.hash = to), hash);
};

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
  await page.screenshot({ path: `test-results/qr-staff/${name}.png` });
}

async function pin(page: Page, value: string) {
  for (const digit of value) await page.getByRole('button', { name: digit, exact: true }).click();
  await page.getByRole('button', { name: 'Unlock', exact: true }).click();
}

async function signIn(page: Page, who: typeof OWNER) {
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  const change = page.getByRole('button', { name: 'Switch', exact: true });
  const names = page.getByRole('list', { name: 'Staff' });
  await expect(change.or(names)).toBeVisible();
  if (await change.isVisible()) await change.click();
  await names.getByRole('button', { name: new RegExp(`^${who.name}`) }).click();
  await pin(page, who.pin);
  await expect(page.getByRole('navigation', { name: 'Main' })).toBeVisible();
}

let network = 100;

async function setUp(page: Page, dock: 'qr' | 'qr,tables') {
  const r = await lookUp<{ tenantId: string; outletId: string; email: string }>(
    `/restaurant?dock=${dock}`,
  );
  // Sign-in codes are counted by network address, so each test takes one of its own.
  await page.setExtraHTTPHeaders({ 'cf-connecting-ip': `203.0.113.${++network}` });
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  await post(page, '/api/auth/email-otp/send', { email: r.email });
  let otp: string | null = null;
  await expect.poll(async () => (otp = await lookUp(`/otp?email=${r.email}`))).toBeTruthy();
  await post(page, '/api/auth/email-otp/verify', { email: r.email, otp });
  await post(page, '/api/auth/select-tenant', { tenantId: r.tenantId });
  for (const who of [OWNER, MANAGER, WAITER, OTHER, CASHIER]) await post(page, '/api/staff', who);
  await post(page, '/api/devices', { id: randomUUID(), name: 'Till', outletId: r.outletId });
  await signIn(page, OWNER);
}

async function addMenu(page: Page) {
  const categoryId = randomUUID();
  const taxId = randomUUID();
  await post(page, '/api/docks/menu/categories', { id: categoryId, record: { name: 'Food' } });
  await post(page, '/api/docks/menu/taxes', {
    id: taxId,
    record: { name: 'GST 5%', taxClass: 'gst_5' },
  });
  const dish = async (name: string, paise: number) => {
    const id = randomUUID();
    await post(page, '/api/docks/menu/items', {
      id,
      record: {
        categoryId,
        taxId,
        photoId: null,
        name,
        description: null,
        diet: 'veg',
        soldBy: 'piece',
        channels: ['dine_in', 'parcel'],
        prices: { pricePaise: paise, parcelPaise: null, deliveryPaise: null },
        variants: [],
        groups: [],
        parts: [],
      },
    });
    return id;
  };
  await dish('Masala dosa', 14_000);
  await dish('Filter coffee', 4500);
}

async function phone(browser: Browser, address: string) {
  const context = await browser.newContext({ viewport: { width: 360, height: 740 } });
  const page = await context.newPage();
  await page.goto(address);
  await expect(page.getByRole('button', { name: /Masala dosa/ })).toBeVisible();
  return page;
}

async function orderFrom(diner: Page, dishes: string[]) {
  for (const dish of dishes) {
    await diner.getByRole('button', { name: new RegExp(dish) }).click();
    await button(diner, /Add to the cart/).click();
  }
  await button(diner, /in the cart/).click();
  await button(diner, 'Send to your waiter').click();
  await expect(diner.getByText('Waiting for your waiter')).toBeVisible();
}

/** Another order from the table, accepted while this screen is looking at something else. */
async function orderAndAccept(page: Page, diner: Page) {
  await button(diner, 'Add more').click();
  await orderFrom(diner, ['Filter coffee']);
  const { orders } = (await send(page, 'GET', '/api/docks/qr/orders?status=waiting')).body as {
    orders: { orderId: string }[];
  };
  await post(page, `/api/docks/qr/orders/${orders[0]?.orderId}/accept`, {});
}

const back = async (diner: Page) => {
  await button(diner, 'Add more').click();
};

const addressOn = async (page: Page) => {
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('img', { name: /^Code of/ })).toBeVisible();
  const address = await dialog.getByText(/#\/d\/qr\/view\//).textContent();
  return (address ?? '').replace(/^https?:\/\/[^/]+/, DINER);
};

test('places, orders, calls and settings, without Tables', async ({ page, browser }) => {
  test.setTimeout(360_000);
  await setUp(page, 'qr');
  await addMenu(page);

  // Places and their codes.
  await go(page, '#/d/qr/places');
  await expect(heading(page, 'No places yet')).toBeVisible();
  await accessible(page, '01-no-places');
  for (const [kind, name] of [
    ['table', 'T4'],
    ['room', 'Room 101'],
    ['outdoor', 'Garden 1'],
  ] as const) {
    await button(page, 'Add place').click();
    await page.getByRole('dialog').getByLabel('Kind').selectOption(kind);
    await page.getByRole('dialog').getByLabel('Name').fill(name);
    await page.getByRole('dialog').getByRole('button', { name: 'Add place' }).click();
    await expect(page.getByRole('dialog')).toBeHidden();
  }
  await accessible(page, '02-places');
  await button(page, /^T4/).click();
  const address = await addressOn(page);
  await accessible(page, '03-place');
  await button(page, 'Close').click();
  await button(page, 'Print QR codes').click();
  await expect(page.getByRole('img', { name: 'Code of Room 101' })).toBeVisible();
  await accessible(page, '04-sheet');
  await page.pdf({
    path: 'test-results/qr-staff/sheet.pdf',
    preferCSSPageSize: true,
    format: 'A4',
  });

  // Nothing waits yet.
  await signIn(page, WAITER);
  await go(page, '#/d/qr/orders');
  await expect(heading(page, 'No orders waiting')).toBeVisible();
  await accessible(page, '05-no-orders');

  // One tap accepts.
  let diner = await phone(browser, address);
  await orderFrom(diner, ['Masala dosa', 'Filter coffee']);
  await expect(button(page, 'Accept the order of T4')).toBeVisible({ timeout: 6000 });
  await accessible(page, '06-waiting');
  await button(page, 'Accept the order of T4').click();
  await expect(diner.getByText('Accepted', { exact: true })).toBeVisible({ timeout: 6000 });
  await expect(page.getByRole('list', { name: 'Accepted, not finished' })).toContainText('T4');

  // Change an order before accepting it.
  await back(diner);
  await orderFrom(diner, ['Masala dosa', 'Filter coffee']);
  await page.getByRole('list', { name: 'Waiting' }).getByRole('link', { name: /T4/ }).click();
  await expect(heading(page, 'New QR order')).toBeVisible();
  await accessible(page, '07-new-order');
  await button(page, 'Change').click();
  await button(page, 'More Masala dosa').click();
  await button(page, 'Remove Filter coffee').click();
  await page.getByLabel('Reason, shown to the guests').fill('No coffee today');
  await accessible(page, '08-change');
  // A gap in the internet keeps what was typed.
  await page.context().setOffline(true);
  await expect(button(page, 'Ask on their phone')).toBeDisabled();
  await page.context().setOffline(false);
  await expect(button(page, 'Ask on their phone')).toBeEnabled();
  await expect(button(page, 'Remove Filter coffee')).toBeHidden();
  await button(page, 'Ask on their phone').click();
  // It waits for the guests, and cannot be accepted meanwhile.
  await expect(page.getByText('Waiting for the guests to say OK')).toBeVisible();
  await expect(button(page, 'Accept')).toBeHidden();
  await accessible(page, '08a-asked');
  await button(diner, /OK, looks good \(₹280\)/).click();
  await expect(page.getByText('Waiting for the guests to say OK')).toBeHidden({ timeout: 6000 });
  await expect(page.getByText('2 × Masala dosa')).toBeVisible();
  // Said at the table, and labelled so on both screens.
  await button(page, 'Change').click();
  await button(page, 'Less Masala dosa').click();
  await button(page, 'Confirmed at table').click();
  await expect(page.getByText('1 × Masala dosa')).toBeVisible();
  await expect(diner.getByText('Changed by your waiter, confirmed at the table')).toBeVisible({
    timeout: 6000,
  });
  await accessible(page, '08c-confirmed-at-table');
  // They did not order it: staff see it here, and nothing comes off by itself.
  await button(diner, /I didn’t order this: Masala dosa/)
    .first()
    .click();
  await button(diner, 'Tell the waiter').click();
  await expect(page.getByText(/The guests say they did not order/)).toBeVisible({ timeout: 6000 });
  await expect(page.getByText('1 × Masala dosa')).toBeVisible();
  await accessible(page, '08d-dispute');
  await button(page, 'Sorted: Masala dosa').click();
  await expect(page.getByText(/The guests say they did not order/)).toBeHidden({ timeout: 6000 });
  await button(page, 'Reject').click();
  await accessible(page, '09-reject');
  await button(page, 'Reject order').click();
  await expect(diner.getByText('Not accepted')).toBeVisible({ timeout: 6000 });

  // A call.
  await button(diner, 'Add more').click();
  await button(diner, 'Call waiter').click();
  await button(diner, 'Water').click();
  await expect(link(page, /1 table is calling/)).toBeVisible({ timeout: 6000 });
  await link(page, /1 table is calling/).click();
  await expect(button(page, "I've got it: T4, Water")).toBeVisible();
  await accessible(page, '10-call');
  await button(page, "I've got it: T4, Water").click();
  await expect(page.getByText('Ravi is on it')).toBeVisible();
  await expect(diner.getByText('Your waiter is coming')).toBeVisible({ timeout: 6000 });
  await accessible(page, '11-on-it');
  await button(page, 'Done: T4, Water').click();
  await expect(heading(page, 'No calls')).toBeVisible();
  await button(diner, 'Close').click();

  // Marked ready and paid, as the waiter. A waiter cancels only with a manager's PIN.
  await go(page, '#/d/qr/orders');
  await page
    .getByRole('list', { name: 'Accepted, not finished' })
    .getByRole('link', { name: /T4/ })
    .click();
  await button(page, 'Mark preparing').click();
  await button(page, 'Mark ready').click();
  await button(page, 'Cancel order').click();
  await page.getByRole('dialog').getByLabel('Why').fill('Guests left');
  await expect(page.getByRole('dialog').getByLabel('Manager')).toBeVisible();
  await accessible(page, '12-cancel-pin');
  // A wrong PIN is told on the pad, and nothing lies over its keys.
  await pin(page, '1111');
  await expect(page.getByRole('dialog').getByText('That PIN is not right.')).toBeVisible();
  await expect(page.getByText('That PIN is not right.')).toHaveCount(1);
  await page.getByRole('dialog').getByRole('button', { name: 'Close' }).click();

  // Only the chosen may accept.
  await signIn(page, MANAGER);
  await go(page, '#/d/qr/settings');
  await expect(button(page, /^Who can accept/)).toBeVisible();
  await expect(page.getByRole('region', { name: 'Changes to orders' })).toContainText(
    'Confirmed at table by staff1',
  );
  await accessible(page, '13-settings');
  // WhatsApp without a number: what really happens, and what to do.
  const goTo = link(page, /^Table orders go to/);
  await expect(goTo).toContainText('The app');
  const choose = async (tableOrdersOnWhatsapp: boolean) =>
    expect((await send(page, 'PATCH', '/api/settings/qr', { tableOrdersOnWhatsapp })).status).toBe(
      200,
    );
  await choose(true);
  await expect(goTo).toContainText('The app');
  await expect(goTo).toContainText('no number is saved. Add the number.', { timeout: 6000 });
  await accessible(page, '13b-no-number');
  await choose(false);
  await expect(goTo).not.toContainText('number', { timeout: 6000 });
  await button(page, /^Who can accept/).click();
  await page.getByRole('radio', { name: 'Chosen waiters' }).check();
  await page.getByRole('checkbox', { name: 'Asha' }).check();
  await accessible(page, '14-who');
  await button(page, 'Save').click();
  await expect(button(page, /^Who can accept/)).toContainText('Chosen waiters');
  await button(page, /^Staff check/).click();
  await accessible(page, '15-check');
  await button(page, 'Save').click();
  await button(page, /^Wait time/).click();
  await page.getByLabel('Minutes').fill('20');
  await button(page, 'Save').click();
  await expect(button(page, /^Wait time/)).toContainText('20 min');

  await signIn(page, WAITER);
  // Another phone at the table. A phone may ask only so often a minute, which a person never reaches
  // and this test, many minutes of work in one, does.
  await diner.context().close();
  diner = await phone(browser, address);
  await orderFrom(diner, ['Filter coffee']);
  await go(page, '#/d/qr/orders');
  await expect(page.getByText('You are not one of those who accept orders here.')).toBeVisible();
  await expect(button(page, 'Accept the order of T4')).toBeHidden();
  await accessible(page, '16-may-not-accept');
  const { orders } = (await send(page, 'GET', '/api/docks/qr/orders?status=waiting')).body as {
    orders: { orderId: string }[];
  };
  // The server refuses as well, whatever a screen offers.
  const id = orders[0]?.orderId ?? '';
  expect((await send(page, 'POST', `/api/docks/qr/orders/${id}/accept`, {})).status).toBe(403);
  expect(
    (await send(page, 'POST', `/api/docks/qr/orders/${id}/reject`, { reason: 'No' })).status,
  ).toBe(403);

  // Offline: what was loaded stays, and nothing can be changed.
  await signIn(page, OTHER);
  await go(page, '#/d/qr/orders');
  await expect(button(page, 'Accept the order of T4')).toBeVisible();
  await page.context().setOffline(true);
  await expect(page.getByText(/No internet\. This may be out of date/)).toBeVisible();
  await expect(button(page, 'Accept the order of T4')).toBeHidden();
  await accessible(page, '17-offline');
  await page.context().setOffline(false);
  await button(page, 'Accept the order of T4').click();
  await expect(button(page, 'Accept the order of T4')).toBeHidden();
  await expect(diner.getByText('Accepted', { exact: true }).first()).toBeVisible({ timeout: 8000 });

  // The counter pauses; it cannot choose who accepts.
  await signIn(page, CASHIER);
  await go(page, '#/d/qr/settings');
  await expect(page.getByRole('switch', { name: 'Take QR orders' })).toBeChecked();
  await expect(button(page, /^Who can accept/)).toBeHidden();
  await page.getByRole('switch', { name: 'Take QR orders' }).click();
  await expect(page.getByRole('switch', { name: 'Take QR orders' })).not.toBeChecked();
  await accessible(page, '18-cashier-paused');
  await go(page, '#/d/qr/orders');
  await expect(link(page, 'New orders are paused')).toBeVisible();

  // Freeing a place with unpaid food takes a manager's PIN. Anyone accepts again from here.
  // One device may ask only so often a minute, and this test has asked a minute's worth by now.
  await page.waitForTimeout(61_000);
  await signIn(page, MANAGER);
  expect(
    (await send(page, 'PATCH', '/api/settings/qr', { approverMode: 'any_waiter' })).status,
  ).toBe(200);
  expect((await send(page, 'PUT', '/api/docks/qr/service', { paused: false })).status).toBe(200);
  await signIn(page, WAITER);
  await go(page, '#/d/qr/places');
  await expect(button(page, 'Add place')).toBeHidden();
  await button(page, /^T4/).click();
  await button(page, 'Mark free').click();
  await button(page, 'Mark free').click();
  await expect(page.getByRole('dialog').getByLabel('Manager')).toBeVisible();
  await accessible(page, '19-free-pin');
  await page.getByRole('dialog').getByLabel('Manager').selectOption({ label: 'Dev' });
  // More is accepted while the page is open. The old sum is refused and the new one shown.
  await expect(page.getByRole('dialog').getByText(/₹230\.00 is not paid/)).toBeVisible();
  await orderAndAccept(page, diner);
  await pin(page, MANAGER.pin);
  await expect(page.getByRole('dialog').getByText(/₹275\.00 is not paid/)).toBeVisible();
  await accessible(page, '19b-sum-changed');
  await pin(page, MANAGER.pin);
  await expect(page.getByRole('dialog')).toBeHidden();
  await expect(diner.getByRole('heading', { name: 'This visit has ended' })).toBeVisible({
    timeout: 8000,
  });

  // Loading and a failed load.
  await page.route('**/api/docks/qr/orders*', (route) => route.abort());
  await go(page, '#/d/qr/orders');
  await expect(heading(page, 'No connection')).toBeVisible();
  await accessible(page, '20-load-failed');
  await page.unroute('**/api/docks/qr/orders*');
  await button(page, 'Try again').click();
  await expect(heading(page, 'QR orders')).toBeVisible();

  // Switched off: the owner reads, and nothing is offered.
  await signIn(page, OWNER);
  // One device may ask only so often a minute, and this test has asked a minute's worth by now.
  await page.waitForTimeout(61_000);
  await post(page, '/api/docks/qr/disable', { confirm: true });
  await page.reload();
  await signIn(page, OWNER);
  await go(page, '#/d/qr/places');
  await expect(heading(page, 'Order places')).toBeVisible();
  await expect(button(page, 'Add place')).toBeHidden();
  await accessible(page, '21-switched-off');
  await diner.context().close();
});

test('with Tables: its tables get the codes, and the table card shows the order', async ({
  page,
  browser,
}) => {
  test.setTimeout(150_000);
  await setUp(page, 'qr,tables');
  await addMenu(page);
  const tableId = randomUUID();
  const sectionId = randomUUID();
  await post(page, '/api/docks/tables/tables', {
    id: randomUUID(),
    sections: [{ id: sectionId, name: 'Hall' }],
    tables: [{ id: tableId, name: 'T1', sectionId, seats: 4, shape: 'square' }],
  });

  await page.setViewportSize({ width: 1280, height: 800 });
  await go(page, '#/d/qr/places');
  await expect(button(page, /^T1/)).toBeVisible();
  await button(page, /^T1/).click();
  const address = await addressOn(page);
  await button(page, 'Close').click();
  await accessible(page, '30-places-desktop');
  await button(page, 'Print QR codes').click();
  await expect(page.getByRole('img', { name: 'Code of T1' })).toBeVisible();
  await accessible(page, '31-sheet-desktop');
  await page.setViewportSize({ width: 390, height: 844 });

  const diner = await phone(browser, address);
  await orderFrom(diner, ['Masala dosa']);
  await signIn(page, WAITER);
  await go(page, '#/');
  await expect(link(page, '1 QR order waiting')).toBeVisible({ timeout: 6000 });
  await accessible(page, '32-home');
  // Someone else saves while the form is open: theirs is shown, and it says so.
  await link(page, '1 QR order waiting').click();
  await page.getByRole('list', { name: 'Waiting' }).getByRole('link', { name: /T1/ }).click();
  await button(page, 'Change').click();
  await button(page, 'More Masala dosa').click();
  const [theirs] = (
    (await send(page, 'GET', '/api/docks/qr/orders?status=waiting')).body as {
      orders: {
        orderId: string;
        lines: {
          lineId: string;
          itemId: string;
          variantId: string | null;
          cancelled: unknown;
        }[];
      }[];
    }
  ).orders;
  const line = theirs?.lines.find((l) => l.cancelled === null);
  const saved = await send(page, 'POST', `/api/docks/qr/orders/${theirs?.orderId}/changes`, {
    id: randomUUID(),
    kind: 'edit',
    confirmedAtTable: true,
    items: [
      {
        lineId: line?.lineId,
        itemId: line?.itemId,
        variantId: line?.variantId,
        choices: [],
        amount: { unit: 'piece', count: 9 },
        note: null,
      },
    ],
  });
  expect(saved.status).toBeLessThan(300);
  await expect(page.getByText(/This order has changed/)).toBeVisible({ timeout: 8000 });
  await expect(page.getByRole('list').getByText('9', { exact: true })).toBeVisible();
  await accessible(page, '08b-changed');
  await go(page, '#/d/qr/orders');
  await button(page, 'Accept the order of T1').click();
  await expect(diner.getByText('Accepted', { exact: true })).toBeVisible({ timeout: 6000 });

  // The next order of the party shows on its table.
  await back(diner);
  await orderFrom(diner, ['Filter coffee']);
  await go(page, '#/d/tables/floor');
  await page.getByRole('link', { name: /T1/ }).click();
  await expect(page.getByRole('list', { name: 'QR orders waiting' })).toBeVisible({
    timeout: 8000,
  });
  await accessible(page, '33-table-card');
  await diner.context().close();
});
