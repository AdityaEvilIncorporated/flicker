import { randomUUID } from 'node:crypto';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { ownAddress } from '../address';

/** Pre-orders, an order's status page and the pickup screen, against the real server. */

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
  await page.screenshot({ path: `test-results/preorders/${name}.png` });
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
  await page.setExtraHTTPHeaders(ownAddress());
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

const diner = (link: string) => link.replace('http://localhost:5174', 'http://127.0.0.1:4174');

async function open(page: Page, hash: string) {
  await page.evaluate((to) => (window.location.hash = to), hash);
}

test('a pre-order, its status page and the pickup screen', async ({ page, browser }) => {
  await setUp(page, 'orders,menu');
  await addMenu(page);
  await signIn(page, CASHIER);

  await open(page, '#/d/orders/preorders');
  await expect(page.getByRole('heading', { name: 'Pre-orders (0)' })).toBeVisible();
  await accessible(page, 'preorders-empty');
  await page.getByRole('link', { name: 'New', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'New pre-order' })).toBeVisible();
  await page.getByLabel('Customer').fill('Asha');
  await page.getByLabel('Mobile').fill('9000012345');
  await page.getByRole('button', { name: 'Add item' }).click();
  await page.getByRole('button', { name: 'Add Masala dosa' }).click();
  await page.getByRole('button', { name: 'Done' }).click();
  await page.getByRole('button', { name: 'One more Masala dosa' }).click();
  await accessible(page, 'preorder-new');
  await page.getByRole('button', { name: 'Save pre-order' }).click();

  const card = page.getByRole('article', { name: 'Asha' });
  await expect(card).toContainText('2 × Masala dosa');
  await accessible(page, 'preorders');

  // The TV opens its address once, with no sign-in.
  await page.getByRole('button', { name: 'Pickup screen for a TV' }).click();
  const sheet = page.getByRole('dialog', { name: 'Pickup screen' });
  const tvLink = await sheet.getByRole('link').getAttribute('href');
  await page.keyboard.press('Escape');
  const tvContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const tv = await tvContext.newPage();
  await tv.goto(diner(tvLink ?? ''));
  await expect(tv.getByRole('region', { name: 'Preparing' })).toBeVisible();

  await card.getByRole('button', { name: 'Send to kitchen' }).click();
  await expect(page.getByRole('heading', { name: 'Pre-orders (0)' })).toBeVisible();
  await expect(tv.getByRole('region', { name: 'Preparing' }).getByRole('listitem')).toHaveCount(1);
  const token = await tv
    .getByRole('region', { name: 'Preparing' })
    .getByRole('listitem')
    .innerText();
  await expect(tv.getByText('Asha')).toHaveCount(0);

  await open(page, '#/d/orders/open');
  await page.getByRole('link', { name: /Phone/ }).first().click();
  await page.getByRole('button', { name: 'Show status code to customer' }).click();
  const link = await page
    .getByRole('dialog', { name: 'Order status' })
    .getByRole('link')
    .getAttribute('href');
  await accessible(page, 'status-code');
  await page.keyboard.press('Escape');

  const phoneContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const phone = await phoneContext.newPage();
  await phone.goto(diner(link ?? ''));
  await expect(phone.getByRole('status')).toHaveText('Accepted');
  await expect(phone.getByText(token)).toBeVisible();
  await expect(phone.getByText('Asha')).toHaveCount(0);

  await page.getByRole('button', { name: 'Mark ready' }).click();
  await expect(phone.getByRole('status')).toHaveText('Ready to collect');
  await expect(
    tv.getByRole('region', { name: 'Ready to collect' }).getByRole('listitem'),
  ).toHaveText(token);
  await accessible(phone, 'status-ready');
  await accessible(tv, 'pickup-screen');

  await open(page, '#/d/orders/pad');
  await expect(page.getByRole('list', { name: 'Alerts' })).toContainText(`Ready: ${token}`);
  await accessible(page, 'ready-alert');
  await open(page, '#/');
  await expect(page.getByRole('link', { name: `Ready: ${token}` })).toBeVisible();

  // Without internet the TV keeps what it showed, and the phone page says nothing false.
  await tvContext.setOffline(true);
  await expect(tv.getByRole('region', { name: 'Ready to collect' })).toContainText(token);
  await tvContext.setOffline(false);
  await phone.goto(diner(link ?? '').replace(/\/[0-9a-z]{16}$/, `/${'0'.repeat(16)}`));
  await expect(phone.getByText('This order is not here')).toBeVisible();

  // The counter sees the same list. Waiters and the kitchen have no way to it.
  for (const who of [CASHIER, MANAGER]) {
    await signIn(page, who);
    await open(page, '#/d/orders/preorders');
    await expect(page.getByRole('heading', { name: 'Pre-orders (0)' })).toBeVisible();
  }
  for (const who of [WAITER, KITCHEN]) {
    await signIn(page, who);
    await open(page, '#/');
    await expect(page.getByRole('link', { name: /Pre-orders/ })).toHaveCount(0);
  }

  await signIn(page, OWNER);
  await open(page, '#/d/orders/preorders');
  await expect(page.getByRole('heading', { name: 'Pre-orders (0)' })).toBeVisible();
  await page.context().setOffline(true);
  await expect(page.getByText('No internet. You can look')).toBeVisible();
  await accessible(page, 'preorders-offline');
  await page.context().setOffline(false);

  // Switched off: nothing new, and the customers' pages say so.
  await post(page, '/api/docks/orders/disable', { confirm: true });
  await tv.reload();
  await expect(tv.getByText('The pickup screen is switched off.')).toBeVisible();
  await phone.reload();
  await expect(phone.getByText('Order status is not available')).toBeVisible();
  await accessible(phone, 'status-off');
  await page.reload();
  await open(page, '#/d/orders/preorders');
  await expect(page.getByRole('link', { name: 'New', exact: true })).toHaveCount(0);
  await accessible(page, 'preorders-off');
  await tvContext.close();
  await phoneContext.close();
});

test('a takeaway order sent in the app waits for the restaurant', async ({ page, browser }) => {
  await setUp(page, 'orders,menu');
  await addMenu(page);
  await open(page, '#/d/menu/public');
  await page.getByLabel("Restaurant's WhatsApp number").fill('9000000002');
  await page.getByRole('button', { name: 'Save number' }).click();
  await expect(page.getByText('Number saved')).toBeVisible();
  const choice = page.getByLabel('Takeaway orders go to');
  await expect(choice).toHaveValue('whatsapp');
  await choice.selectOption('app');
  await expect(choice).toHaveValue('app');
  await accessible(page, 'where-orders-go');
  const address = await page.getByText(/#\/d\/menu\/view\//).textContent();
  const printed = `http://127.0.0.1:4174/${address?.slice(address.indexOf('#')) ?? ''}`;

  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const phone = await context.newPage();
  await phone.goto(printed);
  await phone.getByRole('button', { name: /^Veg Masala dosa/ }).click();
  await phone.getByRole('button', { name: /^Add to order/ }).click();
  await phone.getByRole('button', { name: /^View order/ }).click();
  await expect(phone.getByRole('link', { name: 'Open WhatsApp' })).toHaveCount(0);
  await phone.getByLabel('Your name').fill('Asha');
  await phone.getByLabel('Mobile number').fill('9000012345');
  await accessible(phone, 'takeaway-send');

  // The order arrives and its answer is lost. Then the menu stops answering, which closes the sheet.
  await phone.route(
    '**/docks/orders/preorders',
    async (route) => {
      await route.fetch();
      await route.abort();
    },
    { times: 1 },
  );
  await phone.getByRole('button', { name: 'Send order' }).click();
  await expect(phone.getByRole('alert')).toContainText('it will not be taken twice');
  await phone.route('**/api/public/*/docks/menu', (route) => route.abort());
  await phone.evaluate(() => window.dispatchEvent(new Event('online')));
  // Nothing is offered until the server answers again.
  await expect(phone.getByRole('button', { name: 'Send order' })).toHaveCount(0);
  await expect(phone.getByRole('button', { name: /^View order/ })).toHaveCount(0);
  await phone.unroute('**/api/public/*/docks/menu');
  await phone.getByRole('button', { name: 'Try again' }).click();
  await expect(phone.getByLabel('Your name')).toHaveValue('Asha');

  // The restaurant changes to WhatsApp meanwhile. An order it may have is not offered there too.
  await open(page, '#/d/menu/public');
  await choice.selectOption('whatsapp');
  await expect(choice).toHaveValue('whatsapp');
  await phone.getByRole('button', { name: 'Close' }).click();
  await phone.getByRole('button', { name: /^View order/ }).click();
  await expect(phone.getByRole('button', { name: 'Send order' })).toBeVisible();
  await expect(phone.getByRole('link', { name: 'Open WhatsApp' })).toHaveCount(0);
  // The same order: the restaurant has one card for it, below.
  await phone.getByRole('button', { name: 'Send order' }).click();
  await expect(phone.getByRole('status')).toHaveText('Waiting for the restaurant to accept');

  await signIn(page, CASHIER);
  await expect(page.getByRole('link', { name: '1 order from a phone to accept' })).toBeVisible();
  await page.getByRole('link', { name: '1 order from a phone to accept' }).click();
  const card = page.getByRole('article', { name: 'Asha' });
  await expect(card).toBeVisible();
  await expect(page.getByRole('article')).toHaveCount(1);
  await accessible(page, 'preorder-to-accept');
  await card.getByRole('button', { name: 'Accept' }).click();
  await expect(phone.getByRole('status')).toHaveText('Accepted');
  await card.getByRole('button', { name: 'Send to kitchen' }).click();
  await expect(phone.getByRole('list', { name: 'Progress' })).toBeVisible();
  await expect(phone.getByText(/^[A-Z]-\d+$/)).toBeVisible();
  await context.close();
});

test('an order changed after its answer was lost, also after a reload, is not taken twice', async ({
  page,
  browser,
}) => {
  await setUp(page, 'orders,menu');
  await addMenu(page);
  await open(page, '#/d/menu/public');
  const choice = page.getByLabel('Takeaway orders go to');
  await choice.selectOption('app');
  await expect(choice).toHaveValue('app');
  const address = await page.getByText(/#\/d\/menu\/view\//).textContent();
  const printed = `http://127.0.0.1:4174/${address?.slice(address.indexOf('#')) ?? ''}`;

  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const phone = await context.newPage();
  const pick = async () => {
    await phone.goto(printed);
    await phone.getByRole('button', { name: /^Veg Masala dosa/ }).click();
    await phone.getByRole('button', { name: /^Add to order/ }).click();
    await phone.getByRole('button', { name: /^View order/ }).click();
  };
  const fill = async (name: string, number: string) => {
    await phone.getByLabel('Your name').fill(name);
    await phone.getByLabel('Mobile number').fill(number);
  };
  /** `arrives`: the server has it, and only its answer is lost. */
  const lose = (arrives: boolean) =>
    phone.route(
      '**/docks/orders/preorders',
      async (route) => {
        if (arrives) await route.fetch();
        await route.abort();
      },
      { times: 1 },
    );
  const send = phone.getByRole('button', { name: 'Send order' });
  const noAnswer = async () => {
    await send.click();
    await expect(phone.getByRole('alert')).toContainText('it will not be taken twice');
  };
  const cards = async (count: number) => {
    await open(page, '#/');
    await open(page, '#/d/orders/preorders');
    await expect(page.getByRole('heading', { name: `Pre-orders (${count})` })).toBeVisible();
  };

  // It never reached the restaurant. Changed and sent again, it is one order with the new number.
  await pick();
  await fill('Asha', '9000012345');
  await lose(false);
  await noAnswer();
  await phone.getByLabel('Mobile number').fill('9000012346');
  await send.click();
  await expect(phone.getByRole('status')).toHaveText('Waiting for the restaurant to accept');
  await signIn(page, CASHIER);
  await cards(1);

  // This one did. The page is loaded again and everything typed anew.
  await pick();
  await fill('Ravi', '9000054321');
  await lose(true);
  await noAnswer();
  const kept = await phone.evaluate(() => JSON.stringify({ ...localStorage }));
  expect(kept).toContain('menu:tries:');
  expect(kept).not.toMatch(/Ravi|9000054321/);
  await phone.reload();
  await pick();
  await fill('Ravi K', '9000054322');
  await send.click();
  await expect(phone.getByRole('alert')).toContainText('already has the order you sent before');
  await accessible(phone, 'takeaway-already-here');
  await cards(2);

  // Only when they say so is it a second order.
  await phone.getByRole('button', { name: 'Send this as a second order' }).click();
  await expect(phone.getByRole('status')).toHaveText('Waiting for the restaurant to accept');
  await cards(3);
  const remembers = () => phone.evaluate(() => JSON.stringify({ ...localStorage }));
  expect(await remembers()).not.toContain('tries');

  // Orders is switched off while an answer is missing: the phone is not kept from other ways.
  await pick();
  await fill('Asha', '9000012347');
  await lose(false);
  await noAnswer();
  expect(await remembers()).toContain('tries');
  await signIn(page, OWNER);
  await post(page, '/api/docks/orders/disable', { confirm: true });
  await send.click();
  await expect(phone.getByRole('alert')).toContainText('no longer takes orders on this page');
  expect(await remembers()).not.toContain('tries');
  await context.close();
});
