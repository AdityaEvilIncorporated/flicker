import { randomUUID } from 'node:crypto';
import { expect, test, type Browser, type Page } from '@playwright/test';

/**
 * The release check of QR ordering (T-047): a whole visit by two diners' phones and a waiter's, all
 * three through their screens on the real server, with Orders and Tables on or off. The server's side
 * of it, with the kitchen too, is in `apps/api/src/qr-release.test.ts`. All names are made up.
 */

const DINER = 'http://127.0.0.1:4174';
const lookUp = async <T>(path: string) =>
  (await (await fetch(`http://127.0.0.1:3001${path}`)).json()) as T;

const person = (name: string, role: string, pin: string) => ({ id: randomUUID(), name, role, pin });
const OWNER = person('Meera', 'owner', '2580');
const WAITER = person('Ravi', 'waiter', '4826');
const CASHIER = person('Kiran', 'cashier', '1593');

async function post(page: Page, path: string, body: Record<string, unknown>): Promise<unknown> {
  const answer = await page.evaluate(
    async ([to, json, id]) => {
      const res = await fetch(to, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-record-id': id },
        body: json,
      });
      return { status: res.status, body: (await res.json()) as unknown };
    },
    [path, JSON.stringify(body), String(body['id'] ?? randomUUID())] as const,
  );
  expect([200, 201], `${path} ${JSON.stringify(answer.body)}`).toContain(answer.status);
  return answer.body;
}

const button = (page: Page, name: string | RegExp) =>
  page.getByRole('button', { name, exact: typeof name === 'string' });
const link = (page: Page, name: string | RegExp) =>
  page.getByRole('link', { name, exact: typeof name === 'string' });
const go = (page: Page, hash: string) =>
  page.evaluate((to) => {
    window.location.hash = to;
  }, hash);

async function signIn(page: Page, who: typeof OWNER) {
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  const change = button(page, 'Switch');
  const names = page.getByRole('list', { name: 'Staff' });
  await expect(change.or(names)).toBeVisible();
  if (await change.isVisible()) await change.click();
  await names.getByRole('button', { name: new RegExp(`^${who.name}`) }).click();
  for (const digit of who.pin) await button(page, digit).click();
  await button(page, 'Unlock').click();
  await expect(page.getByRole('navigation', { name: 'Main' })).toBeVisible();
}

let network = 0;
/** Sets the restaurant up as its owner, and answers what the printed code of T1 opens. */
async function setUp(page: Page, docks: readonly string[]): Promise<string> {
  const r = await lookUp<{ tenantId: string; outletId: string; email: string }>(
    `/restaurant?only&dock=${['qr', ...docks].join()}`,
  );
  // Sign-in codes are counted by network address, so each test takes one of its own.
  await page.setExtraHTTPHeaders({ 'cf-connecting-ip': `192.0.2.${100 + ++network}` });
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  await post(page, '/api/auth/email-otp/send', { email: r.email });
  let otp: string | null = null;
  await expect.poll(async () => (otp = await lookUp(`/otp?email=${r.email}`))).toBeTruthy();
  await post(page, '/api/auth/email-otp/verify', { email: r.email, otp });
  await post(page, '/api/auth/select-tenant', { tenantId: r.tenantId });
  for (const who of [OWNER, WAITER, CASHIER]) await post(page, '/api/staff', who);
  await post(page, '/api/devices', { id: randomUUID(), name: 'Phone', outletId: r.outletId });
  await signIn(page, OWNER);

  const [categoryId, taxId, placeId] = [randomUUID(), randomUUID(), randomUUID()];
  await post(page, '/api/docks/menu/categories', { id: categoryId, record: { name: 'Food' } });
  await post(page, '/api/docks/menu/taxes', {
    id: taxId,
    record: { name: 'GST 5%', taxClass: 'gst_5' },
  });
  for (const [name, paise] of [
    ['Masala dosa', 14_000],
    ['Filter coffee', 4500],
  ] as const) {
    await post(page, '/api/docks/menu/items', {
      id: randomUUID(),
      record: {
        categoryId,
        taxId,
        photoId: null,
        name,
        description: null,
        diet: 'veg',
        soldBy: 'piece',
        channels: ['dine_in'],
        prices: { pricePaise: paise, parcelPaise: null, deliveryPaise: null },
        variants: [],
        groups: [],
        parts: [],
      },
    });
  }
  if (!docks.includes('tables')) {
    const { code } = (await post(page, '/api/docks/qr/places', {
      id: placeId,
      kind: 'table',
      name: 'T1',
    })) as { code: { code: string } };
    return `${DINER}/#/d/qr/view/${code.code}`;
  }
  const sectionId = randomUUID();
  await post(page, '/api/docks/tables/tables', {
    id: randomUUID(),
    sections: [{ id: sectionId, name: 'Hall' }],
    tables: [{ id: placeId, name: 'T1', sectionId, seats: 4, shape: 'square' }],
  });
  const { codes } = (await post(page, '/api/docks/qr/places/codes', { placeIds: [placeId] })) as {
    codes: { code: string }[];
  };
  return `${DINER}/#/d/qr/view/${codes[0]?.code}`;
}

/** A phone that scans the code. Counts what it asks the server, which costs daily requests. */
async function phone(browser: Browser, address: string) {
  const context = await browser.newContext({ viewport: { width: 360, height: 740 } });
  const page = await context.newPage();
  const asked: string[] = [];
  page.on('request', (r) => {
    const path = new URL(r.url()).pathname;
    if (path.startsWith('/api/'))
      asked.push(`${r.method()} ${path.replace(/[0-9a-f-]{36}/g, ':id')}`);
  });
  await page.goto(address);
  await expect(button(page, /Masala dosa/)).toBeVisible();
  return { page, asked };
}

const add = async (diner: Page, name: string) => {
  await button(diner, new RegExp(name)).click();
  await button(diner, /Add to the cart/).click();
};
const SOON = { timeout: 8000 };
// A button that is not there says so at once, not when the whole test runs out.
test.use({ actionTimeout: 10_000 });

const mixes = [[], ['orders'], ['tables'], ['orders', 'tables']] as const;
for (const mix of mixes) {
  const docks: readonly string[] = mix;
  test(`a visit of two diners and a waiter, with ${['Menu', ...docks].join(', ')}`, async ({
    page: waiter,
    browser,
  }) => {
    test.setTimeout(120_000);
    const address = await setUp(waiter, docks);
    await signIn(waiter, WAITER);
    await go(waiter, '#/d/qr/orders');

    // Scan, and share one cart.
    const [one, two] = [await phone(browser, address), await phone(browser, address)];
    await add(one.page, 'Masala dosa');
    await expect(button(two.page, /1 dish in the cart/)).toBeVisible(SOON);
    await add(two.page, 'Filter coffee');
    await expect(button(one.page, /2 dishes in the cart/)).toBeVisible(SOON);

    // One sends, the other is told, and the waiter accepts with one tap.
    await button(two.page, /in the cart/).click();
    await button(two.page, 'Send to your waiter').click();
    await expect(two.page.getByText('Waiting for your waiter')).toBeVisible();
    await expect(one.page.getByText('Sent. Waiting for your waiter')).toBeVisible(SOON);
    await expect(waiter.getByText('₹185.00 before tax')).toBeVisible(SOON);
    await button(waiter, 'Accept the order of T1').click();
    await expect(two.page.getByText('Accepted', { exact: true })).toBeVisible(SOON);

    // More, from the other phone, on the same table.
    await add(one.page, 'Filter coffee');
    await button(one.page, /1 dish in the cart/).click();
    await button(one.page, 'Send to your waiter').click();
    await button(waiter, 'Accept the order of T1').click(SOON);
    for (const { page } of [one, two]) {
      await expect(page.getByText('Accepted', { exact: true })).toHaveCount(2, SOON);
    }

    // A call.
    await button(two.page, 'Add more').click();
    await button(two.page, 'Call waiter').click();
    await button(two.page, 'The bill').click();
    await link(waiter, '1 table is calling').click(SOON);
    await button(waiter, "I've got it: T1, The bill").click();
    await expect(two.page.getByText('Your waiter is coming')).toBeVisible(SOON);
    await button(waiter, 'Done: T1, The bill').click();
    await expect(waiter.getByRole('heading', { name: 'No calls' })).toBeVisible();
    await button(two.page, 'Close').click();

    // Served by the waiter, paid at the counter: where the order is kept.
    const inOrders = docks.includes('orders');
    const list = inOrders
      ? waiter.getByRole('list', { name: 'Orders' })
      : waiter.getByRole('list', { name: 'Accepted, not finished' });
    const openOrders = () => go(waiter, inOrders ? '#/d/orders/open' : '#/d/qr/orders');
    for (let i = 0; i < 2; i++) {
      await openOrders();
      await list.getByRole('link', { name: /T1/ }).nth(i).click();
      // The waiter adds a dish: both phones are asked, and one of them says yes.
      if (inOrders && i === 0) {
        const lines = waiter.getByRole('list', { name: 'Lines' });
        const coffees = lines.getByText('Filter coffee');
        await expect(lines).toBeVisible();
        const before = await coffees.count();
        await button(waiter, 'Add items').click();
        await button(waiter, 'Add Filter coffee').click();
        await button(waiter, /Review order/).click();
        await button(waiter, 'Add to order').click();
        const waits = waiter.getByRole('region', { name: 'Waiting for the guests' });
        await expect(waits).toContainText('1× Filter coffee');
        await expect(coffees).toHaveCount(before);
        const yes = (page: Page) => button(page, /OK, looks good/);
        await expect(yes(one.page)).toBeVisible(SOON);
        // This one is on the menu, where a banner says so.
        await button(two.page, /Your waiter changed your order/).click(SOON);
        await yes(two.page).click();
        await expect(yes(one.page)).toBeHidden(SOON);
        await expect(waits).toBeHidden(SOON);
        await expect(coffees).toHaveCount(before + 1);
      }
      if (inOrders) await button(waiter, 'Mark served').click();
      else {
        for (const step of ['preparing', 'ready', 'served']) {
          await button(waiter, `Mark ${step}`).click();
        }
      }
      await expect(button(waiter, 'Mark served')).toBeHidden();
    }
    await signIn(waiter, CASHIER);
    for (const left of [2, 1]) {
      await openOrders();
      await expect(list.getByRole('link', { name: /T1/ })).toHaveCount(left);
      await list.getByRole('link', { name: /T1/ }).first().click();
      await button(waiter, /^Mark .*paid$/).click();
      const dialog = waiter.getByRole('dialog');
      if (inOrders) await dialog.getByRole('button', { name: 'Mark as paid' }).click();
      await expect(button(waiter, /^Mark .*paid$/)).toBeHidden();
    }

    // The table is freed: both phones are told, and the next guests start with nothing.
    await signIn(waiter, WAITER);
    if (docks.includes('tables')) {
      await go(waiter, '#/d/tables/floor');
      await link(waiter, /T1/).click();
      await link(waiter, 'Free table').click();
      await button(waiter, 'Mark free').click();
    } else {
      await go(waiter, '#/d/qr/places');
      await button(waiter, /^T1/).click();
      await button(waiter, 'Mark free').click();
      await button(waiter, 'Mark free').click();
    }
    for (const { page } of [one, two]) {
      await expect(page.getByRole('heading', { name: 'This visit has ended' })).toBeVisible(SOON);
    }
    const next = await phone(browser, address);
    await expect(button(next.page, /in the cart/)).toBeHidden();
    await expect(button(next.page, /Your orders/)).toBeHidden();

    // What a visit costs of the free daily requests. A sudden rise should not go unseen.
    for (const { asked } of [one, two]) {
      expect(asked.length, asked.join('\n')).toBeLessThan(45);
    }
    for (const { page } of [one, two, next]) await page.context().close();
  });
}
