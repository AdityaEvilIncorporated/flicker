import { randomUUID } from 'node:crypto';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Browser, type Page } from '@playwright/test';
import { ownAddress } from '../address';

/**
 * A table orders from its own phones: three diners with no login in the diner app, and the owner's
 * signed-in browser doing what staff do, all against the real server. All names are made up.
 */

const DINER = 'http://127.0.0.1:4174';

const lookUp = async <T>(path: string) =>
  (await (await fetch(`http://127.0.0.1:3001${path}`)).json()) as T;

const OWNER = { id: randomUUID(), name: 'Meera', role: 'owner', pin: '2580' };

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

async function setUp(page: Page) {
  const r = await lookUp<{ tenantId: string; outletId: string; email: string }>(
    '/restaurant?dock=qr',
  );
  // Sign-in codes are counted by network address. These tests take one of their own, so that they
  // do not use up what the other dock tests need in the same minute.
  await page.setExtraHTTPHeaders(ownAddress());
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  await post(page, '/api/auth/email-otp/send', { email: r.email });
  let otp: string | null = null;
  await expect.poll(async () => (otp = await lookUp(`/otp?email=${r.email}`))).toBeTruthy();
  await post(page, '/api/auth/email-otp/verify', { email: r.email, otp });
  await post(page, '/api/auth/select-tenant', { tenantId: r.tenantId });
  await post(page, '/api/staff', OWNER);
  await post(page, '/api/devices', { id: randomUUID(), name: 'Till', outletId: r.outletId });
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await page
    .getByRole('list', { name: 'Staff' })
    .getByRole('button', { name: /^Meera/ })
    .click();
  for (const digit of OWNER.pin)
    await page.getByRole('button', { name: digit, exact: true }).click();
  await expect(page.getByRole('navigation', { name: 'Main' })).toBeVisible();
  return r;
}

interface Sample {
  name: string;
  diet: string;
  paise: number;
  section: number;
  extra?: Record<string, unknown>;
}

/** Sections and dishes, added the way the menu screens add them. */
async function addMenu(page: Page, sections: string[], dishes: Sample[]) {
  const categories = sections.map(() => randomUUID());
  for (const [i, name] of sections.entries()) {
    await post(page, '/api/docks/menu/categories', { id: categories[i], record: { name } });
  }
  const taxId = randomUUID();
  await post(page, '/api/docks/menu/taxes', {
    id: taxId,
    record: { name: 'GST 5%', taxClass: 'gst_5' },
  });
  for (const dish of dishes) {
    await post(page, '/api/docks/menu/items', {
      id: randomUUID(),
      record: {
        categoryId: categories[dish.section],
        taxId,
        photoId: null,
        name: dish.name,
        description: null,
        diet: dish.diet,
        soldBy: 'piece',
        channels: ['dine_in', 'parcel'],
        prices: { pricePaise: dish.paise, parcelPaise: null, deliveryPaise: null },
        variants: [],
        groups: [],
        parts: [],
        ...dish.extra,
      },
    });
  }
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
  await page.screenshot({ path: `test-results/qr-diner/${name}.png` });
}

/** The link at the bottom can be pressed, also where a bar covers the end of the screen. */
async function privacyLink(page: Page) {
  const link = page.getByRole('link', { name: 'Privacy' });
  await expect(link).toHaveAttribute('href', 'https://site.example.test/privacy');
  await link.click({ trial: true, timeout: 5000 });
}

const button = (page: Page, name: string | RegExp) => page.getByRole('button', { name });

/** What staff do at the till, until their screens are built. */
async function staff(page: Page, method: string, path: string, body?: unknown): Promise<unknown> {
  const answer = await page.evaluate(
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
  expect(answer.status, `${method} ${path} ${JSON.stringify(answer.body)}`).toBeLessThan(300);
  return answer.body;
}

const waiting = async (page: Page) =>
  (
    (await staff(page, 'GET', '/api/docks/qr/orders?status=waiting')) as {
      orders: { orderId: string }[];
    }
  ).orders;

async function phone(browser: Browser, address: string, width = 360) {
  const context = await browser.newContext({ viewport: { width, height: 740 } });
  const page = await context.newPage();
  await page.goto(address);
  await expect(page.getByRole('heading', { name: 'Dosa', exact: true })).toBeVisible();
  return page;
}

test('three phones at one table order together', async ({ page, browser }) => {
  test.setTimeout(150_000);
  await setUp(page);
  await addMenu(
    page,
    ['Dosa', 'Drinks'],
    [
      { section: 0, name: 'Masala dosa', diet: 'veg', paise: 14_000 },
      { section: 0, name: 'Egg dosa', diet: 'egg', paise: 16_000 },
      { section: 1, name: 'Filter coffee', diet: 'veg', paise: 4500 },
    ],
  );
  const placeId = randomUUID();
  const made = (await staff(page, 'POST', '/api/docks/qr/places', {
    id: placeId,
    kind: 'table',
    name: 'Table 4',
    section: null,
  })) as { code: { code: string } };
  const address = `${DINER}/#/d/qr/view/${made.code.code}`;

  const first = await phone(browser, address);
  const second = await phone(browser, address);
  const third = await phone(browser, address, 390);
  await expect(first.getByText('Table 4')).toBeVisible();
  await expect(first.getByText('Prices are before tax.')).toBeVisible();
  await accessible(first, '01-menu');

  // Filters, then a dish added by keyboard alone.
  await first.getByRole('button', { name: 'Egg', exact: true }).click();
  await expect(first.getByRole('button', { name: /^Veg Masala dosa/ })).toBeHidden();
  await first.getByRole('button', { name: 'Egg', exact: true }).click();
  await first.getByRole('button', { name: /^Veg Masala dosa/ }).focus();
  await first.keyboard.press('Enter');
  const sheet = first.getByRole('dialog', { name: 'Masala dosa' });
  await expect(sheet).toBeVisible();
  await button(first, 'More quantity').click();
  await first.getByLabel('Note for the kitchen').fill('Less spicy');
  await accessible(first, '02-item');
  await button(first, /Add to the cart/).press('Enter');
  await expect(sheet).toBeHidden();

  // The others see it without doing anything.
  await expect(button(second, /1 dish in the cart/)).toBeVisible({ timeout: 4000 });
  await button(second, 'Add Filter coffee').click();
  for (const each of [first, second, third]) {
    await expect(button(each, /2 dishes in the cart/)).toBeVisible({ timeout: 4000 });
    await privacyLink(each);
  }
  await button(third, /2 dishes in the cart/).click();
  await expect(third.getByText('Added by someone at your table')).toHaveCount(2);
  await expect(third.getByText('Total, before tax')).toBeVisible();
  await accessible(third, '03-cart');
  // Whom they order from is named on the cart, and stays there when the page is scrolled.
  await third.setViewportSize({ width: 360, height: 480 });
  await third.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await expect(third.locator('header').getByText('Cafe, Table 4')).toBeInViewport();
  await accessible(third, '03b-cart-scrolled');
  // The keyboard's focus does not go behind the header.
  expect(await third.evaluate(() => document.documentElement.style.scrollPaddingTop)).toBe('7rem');
  await third.setViewportSize({ width: 390, height: 740 });

  // One sends; all three are told.
  await button(third, 'Send to your waiter').click();
  await expect(third.getByText('Waiting for your waiter')).toBeVisible();
  for (const each of [first, second]) {
    await expect(each.getByText('Sent. Waiting for your waiter')).toBeVisible({ timeout: 4000 });
  }
  await accessible(third, '04-waiting');
  await accessible(first, '05-sent-on-another-phone');

  // Cancel, change and send again.
  await button(third, 'Cancel and edit the cart').click();
  await expect(third.getByRole('heading', { name: 'Table cart' })).toBeVisible();
  await button(third, 'Remove Filter coffee').click();
  await button(third, 'Send to your waiter').click();
  await expect(third.getByText('Waiting for your waiter')).toBeVisible();

  await expect.poll(async () => (await waiting(page)).length).toBe(1);
  const [order] = await waiting(page);
  await staff(page, 'POST', `/api/docks/qr/orders/${order?.orderId}/accept`, {});
  await expect(third.getByText('Accepted', { exact: true })).toBeVisible({ timeout: 4000 });
  await staff(page, 'PATCH', `/api/docks/qr/orders/${order?.orderId}/stage`, {
    stage: 'preparing',
  });
  await expect(third.getByText('Being made')).toBeVisible({ timeout: 4000 });
  await accessible(third, '06-being-made');

  // A second order, not accepted.
  await button(third, 'Add more').click();
  await button(third, 'Add Filter coffee').click();
  await button(third, /1 dish in the cart/).click();
  await button(third, 'Send to your waiter').click();
  await expect.poll(async () => (await waiting(page)).length).toBe(1);
  const [next] = await waiting(page);
  await staff(page, 'POST', `/api/docks/qr/orders/${next?.orderId}/reject`, {
    reason: 'The coffee machine is being cleaned',
  });
  await expect(third.getByText('Not accepted')).toBeVisible({ timeout: 4000 });
  await accessible(third, '07-not-accepted');
  // The phone's own back button leaves the orders page.
  await third.goBack();
  await expect(third.getByRole('heading', { name: 'Dosa', exact: true })).toBeVisible();

  // A call reaches the waiter, and the phone hears that someone is coming.
  await button(second, 'Call waiter').click();
  await button(second, 'Water').click();
  await expect(second.getByRole('status').filter({ hasText: 'Water' })).toContainText('Called');
  await accessible(second, '08-call-waiter');
  const { calls } = (await staff(page, 'GET', '/api/docks/qr/calls')) as {
    calls: { callId: string }[];
  };
  await staff(page, 'POST', `/api/docks/qr/calls/${calls[0]?.callId}/take`, {});
  await expect(second.getByText('Your waiter is coming')).toBeVisible({ timeout: 4000 });
  await button(second, 'Close').click();

  // Soft-cancelled line edited out by staff renders as Cancelled with a struck-through price.
  await button(third, 'Add Masala dosa').click();
  await button(third, 'Add Filter coffee').click();
  await button(third, /2 dishes in the cart/).click();
  await button(third, 'Send to your waiter').click();
  await expect.poll(async () => (await waiting(page)).length).toBe(1);
  const [editedOrder] = await waiting(page);
  const detail = (await staff(page, 'GET', `/api/docks/qr/orders/${editedOrder?.orderId}`)) as {
    order: {
      lines: {
        lineId: string;
        itemId: string;
        name: string;
        amount: { unit: 'piece' | 'gram'; count?: number; grams?: number };
        variantId: string | null;
        note: string | null;
      }[];
    };
  };
  const keepLine = detail.order.lines.find((l) => l.name === 'Masala dosa');
  expect(keepLine).toBeDefined();
  /** Without the coffee. */
  const ask = () =>
    staff(page, 'POST', `/api/docks/qr/orders/${editedOrder?.orderId}/changes`, {
      id: randomUUID(),
      kind: 'edit',
      reason: 'The coffee machine is broken',
      items: [
        {
          lineId: keepLine?.lineId,
          itemId: keepLine?.itemId,
          variantId: keepLine?.variantId,
          choices: [],
          amount: keepLine?.amount,
          note: keepLine?.note,
        },
      ],
    });
  const names = async () => {
    const { order: now } = (await staff(
      page,
      'GET',
      `/api/docks/qr/orders/${editedOrder?.orderId}`,
    )) as { order: { lines: { name: string; cancelled: unknown }[] } };
    return now.lines.filter((l) => l.cancelled === null).map((l) => l.name);
  };
  // Asked, and shown on every phone. Not on the order until someone says OK.
  await ask();
  await expect(third.getByText('Your waiter changed this order')).toBeVisible({ timeout: 6000 });
  await expect(second.getByText('Your waiter changed your order. Please check')).toBeVisible({
    timeout: 6000,
  });
  await expect(third.getByText('Taken off')).toBeVisible();
  await accessible(third, '08a-staff-change');
  expect(await names()).toHaveLength(2);
  await button(third, 'No, keep mine').click();
  await expect(third.getByText('Your waiter changed this order')).toBeHidden({ timeout: 6000 });
  expect(await names()).toHaveLength(2);
  await ask();
  await button(third, /OK, looks good \(₹140\)/).click();
  await expect(third.getByText('Cancelled', { exact: true })).toBeVisible({ timeout: 10_000 });
  const coffeeRow = third.locator('li').filter({ hasText: 'Filter coffee' });
  await expect(coffeeRow.locator('.line-through')).toBeVisible();
  expect(await names()).toEqual(['Masala dosa']);

  // "I didn't order this" tells staff, and the dish stays.
  const changed = third.getByRole('region', { name: /^Order sent/ }).filter({ has: coffeeRow });
  await button(third, 'I didn’t order this: Masala dosa').first().click();
  await accessible(third, '08b-dispute');
  await button(third, 'Tell the waiter').click();
  await expect(third.getByText('Your waiter knows you did not order this')).toBeVisible();
  await accessible(third, '08c-disputed');
  await expect(changed.first()).toContainText('Masala dosa');
  const { disputes } = (await staff(page, 'GET', '/api/docks/qr/calls')) as {
    disputes: { lineName: string }[];
  };
  expect(disputes.map((d) => d.lineName)).toEqual(['Masala dosa']);
  await staff(page, 'POST', `/api/docks/qr/orders/${editedOrder?.orderId}/reject`, {
    reason: 'Edited for test',
  });
  await expect.poll(async () => (await waiting(page)).length).toBe(0);
  await third.goBack();

  // Paused: the menu stays, adding does not.
  await staff(page, 'PUT', '/api/docks/qr/service', { paused: true, waitMinutes: 20 });
  // No reload: an open page is told.
  await expect(second.getByRole('heading', { name: 'Dosa', exact: true })).toBeVisible();
  await expect(second.getByText('Ordering is paused right now')).toBeVisible({ timeout: 4000 });
  const seeOrders = second.getByRole('button', { name: /Your orders/ });
  await expect(seeOrders).toBeVisible({ timeout: 5000 });
  await seeOrders.click();
  await expect(second.getByText('Food is taking about 20 minutes just now.')).toBeVisible();
  await second.goBack();
  await second.getByRole('button', { name: /^Veg Masala dosa/ }).click();
  await expect(button(second, /Add to the cart/)).toBeHidden();
  await button(second, 'Close').click();
  await accessible(second, '09-paused');
  await staff(page, 'PUT', '/api/docks/qr/service', { paused: false });
  await expect(second.getByText('Ordering is paused right now')).toBeHidden({ timeout: 4000 });

  // No internet: the cart goes on, and can be shown as a code.
  await first.context().setOffline(true);
  await expect(first.getByText(/Weak internet/)).toBeVisible();
  await button(first, 'Add Filter coffee').click();
  await button(first, 'More Filter coffee').click();
  await button(first, /1 dish in the cart/).click();
  await expect(first.getByText('₹90', { exact: true }).first()).toBeVisible();
  await accessible(first, '10-offline-cart');
  await button(first, 'Show a QR to your waiter').click();
  await expect(first.getByRole('img', { name: 'Your order, for your waiter' })).toBeVisible();
  await expect(first.getByText('Table 4, 1 dish, ₹90')).toBeVisible();
  await accessible(first, '10b-offline-code');
  // Back online, the others see what was added, and removing it reaches them too.
  await first.context().setOffline(false);
  await expect(button(second, /1 dish in the cart/)).toBeVisible({ timeout: 20_000 });
  await button(first, 'Send from here instead').click();
  await button(first, 'Less Filter coffee').click();
  await button(first, 'Remove Filter coffee').click();
  await expect(button(second, /in the cart/)).toBeHidden({ timeout: 6000 });

  // Paid at the counter and the table freed: every phone is told at once.
  await staff(page, 'POST', `/api/docks/qr/orders/${order?.orderId}/mark-paid`, {});
  await staff(page, 'POST', `/api/docks/qr/places/${placeId}/free`, {});
  for (const each of [first, second, third]) {
    await expect(each.getByRole('heading', { name: 'This visit has ended' })).toBeVisible({
      timeout: 6000,
    });
  }
  await accessible(first, '12-ended');

  for (const each of [first, second, third]) await each.context().close();
});

test('a menu upload does not use up what a phone may ask', async ({ page, browser }) => {
  test.setTimeout(150_000);
  await setUp(page);
  await addMenu(page, ['Dosa'], [{ section: 0, name: 'Masala dosa', diet: 'veg', paise: 14_000 }]);
  const made = (await staff(page, 'POST', '/api/docks/qr/places', {
    id: randomUUID(),
    kind: 'table',
    name: 'Table 5',
    section: null,
  })) as { code: { code: string } };
  const diner = await phone(browser, `${DINER}/#/d/qr/view/${made.code.code}`);
  await button(diner, 'Add Masala dosa').click();
  await expect(button(diner, /1 dish in the cart/)).toBeVisible();

  const asked: string[] = [];
  const refused: number[] = [];
  diner.on('response', (r) => {
    if (r.url().includes('/api/visits/')) asked.push(new URL(r.url()).pathname);
    if (r.status() === 429) refused.push(r.status());
  });
  // More dishes than the requests a phone has in a minute.
  const { menu } = (await staff(page, 'GET', '/api/docks/menu')) as {
    menu: { taxes: { id: string }[] };
  };
  const upload = {
    rows: Array.from({ length: 200 }, (_, i) => ({
      ...{ line: i + 2, category: 'Dosa', item: `Dish ${i}`, variant: '', soldBy: 'piece' },
      ...{ pricePaise: 1000 + i, parcelPaise: null, deliveryPaise: null },
      ...{ diet: 'veg', gstPercent: 5, addons: [] },
    })),
    defaults: { taxId: menu.taxes[0]?.id, diet: null },
  };
  const plan = (await staff(page, 'POST', '/api/docks/menu/import/preview', {
    ...upload,
    leftOut: [],
  })) as { revision: string };
  await staff(page, 'POST', '/api/docks/menu/import', {
    ...{ id: randomUUID(), revision: plan.revision, archive: [] },
    ...upload,
  });
  await expect(diner.getByRole('button', { name: /^Veg Dish 199/ })).toBeVisible({
    timeout: 20_000,
  });
  // Until the last event is through, and one load after it.
  await expect
    .poll(
      async () => {
        const before = asked.length;
        await diner.waitForTimeout(12_000);
        return asked.length - before;
      },
      { timeout: 90_000 },
    )
    .toBe(0);
  expect(refused).toEqual([]);
  // Each load is the menu and, because there is a cart, what it costs now.
  expect(asked.length, asked.join(' ')).toBeLessThanOrEqual(20);

  await button(diner, /1 dish in the cart/).click();
  await button(diner, /^Send/).click();
  await expect.poll(async () => (await waiting(page)).length).toBe(1);
});

test('an older answer that arrives late does not replace a newer cart', async ({
  page,
  browser,
}) => {
  await setUp(page);
  await addMenu(
    page,
    ['Dosa'],
    [
      { section: 0, name: 'Masala dosa', diet: 'veg', paise: 14_000 },
      { section: 0, name: 'Egg dosa', diet: 'egg', paise: 16_000 },
    ],
  );
  const made = (await staff(page, 'POST', '/api/docks/qr/places', {
    id: randomUUID(),
    kind: 'table',
    name: 'Table 7',
    section: null,
  })) as { code: { code: string } };
  const diner = await phone(browser, `${DINER}/#/d/qr/view/${made.code.code}`);
  // No notices, so that the phone only looks when it decides to.
  await diner.route('**/live*', (route) => route.abort());
  await diner.reload();
  await expect(diner.getByRole('heading', { name: 'Dosa', exact: true })).toBeVisible();

  let release = () => {};
  const released = new Promise<void>((resolve) => (release = resolve));
  let held = false;
  let answered = () => {};
  const late = new Promise<void>((resolve) => (answered = resolve));
  await diner.route('**/docks/qr/state', async (route) => {
    if (held) return route.continue();
    held = true;
    const old = await route.fetch();
    await released;
    await route.fulfill({ response: old });
    answered();
  });
  const add = (dish: string) => button(diner, `Add ${dish}`).click();
  await add('Masala dosa');
  await expect.poll(() => held, { timeout: 10_000 }).toBe(true);
  await add('Egg dosa');
  await expect(button(diner, /2 dishes in the cart/)).toBeVisible();
  release();
  await late;
  await diner.waitForTimeout(500);
  await button(diner, /2 dishes in the cart/).click();
  await button(diner, 'Send to your waiter').click();
  // Sent at the first try, and shown without waiting for the late look.
  await expect(diner.getByText('Waiting for your waiter', { exact: true })).toBeVisible({
    timeout: 2000,
  });
  await diner.context().close();
});

test('a dish without choices is added and counted on the menu itself', async ({
  page,
  browser,
}) => {
  await setUp(page);
  // Enough of them that the menu can be searched.
  const more = Array.from({ length: 14 }, (_, i) => `Plate ${i + 1}`);
  await addMenu(
    page,
    ['Dosa'],
    ['Masala dosa', ...more].map((name) => ({ section: 0, name, diet: 'veg', paise: 14_000 })),
  );
  const placeId = randomUUID();
  const made = (await staff(page, 'POST', '/api/docks/qr/places', {
    id: placeId,
    kind: 'table',
    name: 'T1',
    section: null,
  })) as { code: { code: string } };
  const address = `${DINER}/#/d/qr/view/${made.code.code}`;
  const one = await phone(browser, address);
  const two = await phone(browser, address);

  // Six quick taps while the first answer is still on its way: all of them count.
  await one.route('**/cart/items**', async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 400));
    await route.continue();
  });
  await button(one, 'Add Masala dosa').click();
  for (let i = 0; i < 5; i++) await button(one, 'More Masala dosa').click();
  await expect(button(one, '1 dish in the cart, ₹840')).toBeVisible({ timeout: 10_000 });
  await accessible(one, '14-counted');

  // The friend sees the same number and takes one off. It stays one line of the cart.
  await expect(button(two, '1 dish in the cart, ₹840')).toBeVisible({ timeout: 4000 });
  await button(two, 'Less Masala dosa').click();
  await expect(button(one, '1 dish in the cart, ₹700')).toBeVisible({ timeout: 4000 });
  for (let i = 0; i < 5; i++) await button(one, 'Less Masala dosa').click();
  await expect(button(one, 'Add Masala dosa')).toBeFocused();
  await expect(button(two, /in the cart/)).toBeHidden({ timeout: 10_000 });

  // With a note it is a line of its own, and the menu only says how many there are.
  await button(two, /^Veg Masala dosa/).click();
  await two.getByLabel('Note for the kitchen').fill('Crisp');
  await button(two, /Add to the cart/).click();
  await expect(button(two, /^Veg Masala dosa.*1 in cart/)).toBeVisible();

  await two.getByRole('searchbox', { name: 'Find a dish' }).fill('plate 12');
  await expect(two.getByRole('button', { name: /^Veg / })).toHaveCount(1);
  await two.getByRole('searchbox', { name: 'Find a dish' }).fill('pizza');
  await expect(two.getByText('Nothing on the menu matches that.')).toBeVisible();
  await accessible(two, '15-nothing-found');
  for (const each of [one, two]) await each.context().close();
});

test('a code that opens nothing says so', async ({ page }) => {
  await page.goto(`${DINER}/#/d/qr/view/0000000000000000`);
  await expect(page.getByRole('heading', { name: 'This code does not work' })).toBeVisible();
  await accessible(page, '13-bad-code');
});
