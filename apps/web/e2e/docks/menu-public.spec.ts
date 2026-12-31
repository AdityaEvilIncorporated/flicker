import { randomUUID } from 'node:crypto';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { ownAddress } from '../address';
import { MANAGER, signIn } from './till';

/**
 * The printed menu and the WhatsApp order: the owner in the staff app, a diner with no login in the
 * diner app, both against the real server. All names and numbers are made up.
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

async function setUp(page: Page, docks = 'menu') {
  const r = await lookUp<{ tenantId: string; outletId: string; email: string }>(
    `/restaurant?dock=${docks}`,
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
  await page.screenshot({ path: `test-results/menu-public/${name}.png` });
}

const button = (page: Page, name: string | RegExp) => page.getByRole('button', { name });

/** The owner opens Public menu, saves a number and reads the printed address off the screen. */
async function publish(page: Page, number: string) {
  await page.goto('/#/d/menu/public');
  await page.getByLabel("Restaurant's WhatsApp number").fill(number);
  await button(page, 'Save number').click();
  await expect(page.getByText('Number saved')).toBeVisible();
  const address = await page.getByText(/#\/d\/menu\/view\//).textContent();
  return `${DINER}/${address?.slice(address.indexOf('#')) ?? ''}`;
}

test('a diner reads the menu and writes an order for WhatsApp', async ({ page, browser }) => {
  test.setTimeout(120_000);
  await setUp(page);
  await addMenu(
    page,
    ['Dosa', 'Drinks'],
    [
      {
        section: 0,
        name: 'Masala dosa',
        diet: 'veg',
        paise: 14_000,
        extra: {
          description: 'Crisp dosa with potato filling',
          prices: { pricePaise: 14_000, parcelPaise: 15_000, deliveryPaise: null },
          groups: [
            {
              id: randomUUID(),
              name: 'Extras',
              min: 0,
              max: 2,
              choices: [{ id: randomUUID(), name: 'Extra ghee', pricePaise: 2500 }],
            },
          ],
        },
      },
      { section: 0, name: 'Egg dosa', diet: 'egg', paise: 12_000 },
      {
        section: 1,
        name: 'Filter coffee',
        diet: 'veg',
        paise: 4500,
        extra: {
          prices: null,
          variants: ['Small', 'Large'].map((name, i) => ({
            id: randomUUID(),
            name,
            pricePaise: 4500 + i * 2000,
            // Only the large costs more to take away.
            parcelPaise: i === 1 ? 7500 : null,
            deliveryPaise: null,
          })),
        },
      },
      { section: 1, name: 'Tea & <b>"Chai"</b> #1?', diet: 'veg', paise: 2000 },
    ],
  );
  const address = await publish(page, '90000 00001');
  await accessible(page, '01-staff');
  await page.emulateMedia({ media: 'print' });
  await page.screenshot({ path: 'test-results/menu-public/07-print.png', fullPage: true });
  await page.emulateMedia({ media: 'screen' });

  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const diner = await context.newPage();
  let requests = 0;
  diner.on('request', (r) => {
    if (r.url().includes('/api/')) requests += 1;
  });
  await diner.goto(address);
  await expect(diner.getByRole('heading', { name: 'Cafe' })).toBeVisible();
  await expect(diner.getByText('Prices do not include tax.')).toBeVisible();
  await expect(diner).toHaveTitle('Cafe');
  // One that stays open, to hear of changes, and one for the menu.
  expect(requests, 'two requests for one diner').toBe(2);
  await accessible(diner, '02-menu');

  await diner.getByRole('button', { name: 'Egg', exact: true }).click();
  await expect(diner.getByText('Masala dosa')).toBeHidden();
  await expect(diner.getByText('Egg dosa')).toBeVisible();
  await diner.getByRole('button', { name: 'Egg', exact: true }).click();

  await button(diner, /^Veg Masala dosa/).click();
  await diner.getByRole('button', { name: 'More Extra ghee' }).click();
  await expect(diner.getByRole('dialog')).toContainText('₹140');
  await expect(diner.getByRole('dialog')).toContainText('Takeaway ₹150');
  await accessible(diner, '03-item');
  await button(diner, 'Add to order · ₹175 takeaway').click();
  await button(diner, /Filter coffee/).click();
  // Each size shows what it costs to eat here, and takeaway beside it where that differs.
  await expect(diner.getByRole('dialog')).toContainText(/Small₹45Large₹65Takeaway ₹75/);
  await diner.getByLabel(/^Large/).check();
  await button(diner, 'More quantity').click();
  await accessible(diner, '03b-sizes');
  await button(diner, 'Add to order · ₹150 takeaway').click();
  await button(diner, /Chai/).click();
  await button(diner, 'Add to order · ₹20').click();

  await button(diner, 'View order · ₹345').click();
  await diner.getByLabel('Your name (optional)').fill('Anu');
  await diner.getByLabel('Pickup time (optional)').fill('21:15');
  await accessible(diner, '04-order');
  await expect(diner.getByRole('dialog', { name: 'Takeaway order from Cafe' })).toBeVisible();
  await expect(diner.getByRole('dialog')).toContainText('Cafe replies there.');
  const href = await diner.getByRole('link', { name: 'Open WhatsApp' }).getAttribute('href');
  const sent = new URL(href ?? '');
  expect(sent.origin + sent.pathname).toBe('https://wa.me/919000000001');
  expect(sent.searchParams.get('text')).toBe(
    [
      'Takeaway order for Cafe',
      '1 x Masala dosa + Extra ghee: ₹175',
      '2 x Filter coffee (Large): ₹150',
      '1 x Tea & <b>"Chai"</b> #1?: ₹20',
      'Total: ₹345 plus tax',
      'Pickup time: 21:15',
      'Name: Anu',
    ].join('\n'),
  );

  // The same menu from a table's own code: eat-here prices, and the order names the table.
  await page.getByLabel('Table numbers').fill('1-3, Patio');
  await expect(page.getByRole('img', { name: /^Code for table/i })).toHaveCount(4);
  await accessible(page, '08-table-codes');
  // On paper: the codes and their names, without the app's bars or the message still showing.
  // Where print() returns at once, the page must stay as it is until the print box has closed.
  await page.evaluate(() => {
    window.print = () => undefined;
  });
  await button(page, 'Print 4 table codes').click();
  await page.emulateMedia({ media: 'print' });
  await expect(page.getByRole('navigation', { name: 'Main' })).toBeHidden();
  await expect(page.getByRole('heading', { name: 'Public menu' })).toBeHidden();
  await expect(page.getByRole('img', { name: 'Code that opens the menu' })).toBeHidden();
  await expect(page.getByText('Table Patio')).toBeVisible();
  await page.screenshot({ path: 'test-results/menu-public/10-print-tables.png', fullPage: true });
  await page.evaluate(() => window.dispatchEvent(new Event('afterprint')));
  await page.emulateMedia({ media: 'screen' });
  const seated = await context.newPage();
  await seated.goto(`${address}/t/Patio`);
  await expect(seated.getByText('Table Patio')).toBeVisible();
  await button(seated, /^Veg Masala dosa/).click();
  await button(seated, 'Add to order · ₹140').click();
  await button(seated, 'View order · ₹140').click();
  await expect(seated.getByLabel('Pickup time (optional)')).toBeHidden();
  await accessible(seated, '09-table-order');
  const order = await seated.getByRole('link', { name: 'Open WhatsApp' }).getAttribute('href');
  expect(new URL(order ?? '').searchParams.get('text')).toBe(
    ['Order for table Patio at Cafe', '1 x Masala dosa: ₹140', 'Total: ₹140 plus tax'].join('\n'),
  );
  // WhatsApp switched off: the table still gets the menu, with nothing to order by.
  await page.getByLabel("Restaurant's WhatsApp number").fill('');
  await button(page, 'Save number').click();
  await expect(page.getByText('WhatsApp ordering is off')).toBeVisible();
  const later = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const off = await later.newPage();
  await off.goto(`${address}/t/Patio`);
  await button(off, /^Veg Masala dosa/).click();
  await expect(off.getByRole('dialog')).toBeVisible();
  await expect(off.getByRole('button', { name: /^Add to order/ })).toHaveCount(0);
  // No signal: the copy kept on the phone is shown, and says it is a copy.
  await diner.route('**/api/**', (route) => route.abort());
  await diner.reload();
  await expect(diner.getByText(/This is the menu as it was at/)).toBeVisible();
  await expect(diner.getByText('Egg dosa')).toBeVisible();
  await accessible(diner, '05-saved-copy');
  await diner.unroute('**/api/**');
  await button(diner, 'Try again').click();
  await expect(diner.getByText(/This is the menu as it was at/)).toBeHidden();
  // A replaced code opens nothing, from a table's address too.
  await button(page, 'Make a new code').click();
  await page.getByRole('dialog').getByRole('button', { name: 'Make a new code' }).click();
  await expect(page.getByText('New code made. Print it again.')).toBeVisible();
  const last = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const stale = await last.newPage();
  await stale.goto(`${address}/t/Patio`);
  await expect(stale.getByText('This menu is not available')).toBeVisible();
  await later.close();
  await last.close();
  await seated.close();

  await context.close();
});

test('with QR ordering on, a table has WhatsApp or the app, never both', async ({
  page,
  browser,
}) => {
  test.setTimeout(150_000);
  await setUp(page, 'menu,qr,tables');
  await addMenu(page, ['Dosa'], [{ section: 0, name: 'Masala dosa', diet: 'veg', paise: 14_000 }]);
  const sectionId = randomUUID();
  const tableId = randomUUID();
  await post(page, '/api/docks/tables/tables', {
    id: randomUUID(),
    sections: [{ id: sectionId, name: 'Hall' }],
    tables: [{ id: tableId, name: 'T7', sectionId, seats: 4 }],
  });
  const code = await page.evaluate(
    async ([placeId, id]) => {
      const res = await fetch('/api/docks/qr/places/codes', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-record-id': id },
        body: JSON.stringify({ placeIds: [placeId] }),
      });
      return ((await res.json()) as { codes: { code: string }[] }).codes[0]?.code ?? '';
    },
    [tableId, randomUUID()] as const,
  );
  const printed = `${DINER}/#/d/qr/view/${code}`;
  const menuPage = await publish(page, '9000000001');
  const choice = page.getByLabel('Table orders go to');

  await expect(choice).toHaveValue('other');
  // Table codes are printed in one place, and this page leads there.
  await expect(page.getByLabel('Table numbers')).toHaveCount(0);
  await expect(page.getByText('Diners can call a waiter from their table code')).toBeVisible();
  await page.getByRole('link', { name: /^Codes for tables/ }).click();
  await expect(page.getByRole('heading', { name: 'Order places' })).toBeVisible();
  await expect(button(page, 'Print QR codes')).toBeVisible();
  await page.goto('/#/d/menu/public');

  // A diner who has not looked before, so that nothing is kept on the phone.
  const look = async (address: string) => {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const diner = await context.newPage();
    await diner.goto(address);
    return { context, diner };
  };

  // The app: a menu's table code shows the menu only, and says where to order.
  const first = await look(`${menuPage}/t/7`);
  await expect(first.diner.getByText(/scan the ordering code at your table/)).toBeVisible();
  await button(first.diner, /^Veg Masala dosa/).click();
  await expect(first.diner.getByRole('dialog')).toBeVisible();
  await expect(first.diner.getByRole('button', { name: /^Add to order/ })).toHaveCount(0);
  // The menu's own code does not say to staff which table it is.
  await expect(button(first.diner, 'Call waiter')).toHaveCount(0);
  await accessible(first.diner, '11-table-in-app');
  await first.context.close();

  await choice.selectOption('whatsapp');
  await expect(page.getByText('Saved')).toBeVisible();
  await expect(choice).toHaveValue('whatsapp');
  await accessible(page, '12-where-orders-go');

  // QR ordering's own code leads to the order for WhatsApp, under the table's name.
  const second = await look(printed);
  await expect(second.diner).toHaveURL(`${DINER}/#/d/menu/view/${code}/t/T7`);
  await expect(second.diner.getByText('Table T7')).toBeVisible();
  await button(second.diner, /^Veg Masala dosa/).click();
  await button(second.diner, 'Add to order · ₹140').click();
  await button(second.diner, 'View order · ₹140').click();
  const link = await second.diner.getByRole('link', { name: 'Open WhatsApp' }).getAttribute('href');
  expect(new URL(link ?? '').searchParams.get('text')).toContain('Order for table T7 at Cafe');
  await accessible(second.diner, '13-qr-code-to-whatsapp');
  await second.diner.getByRole('button', { name: 'Close' }).click();
  // A waiter can be called from there, without losing the order.
  await button(second.diner, 'Call waiter').click();
  await button(second.diner, 'Water').click();
  await expect(second.diner.getByRole('dialog').getByText('Called')).toBeVisible();
  await accessible(second.diner, '13b-call-waiter');
  await second.diner.getByRole('button', { name: 'Close' }).click();
  await accessible(second.diner, '13c-waiter-called');
  const heard = await page.evaluate(async () => (await fetch('/api/docks/qr/calls')).json());
  expect(heard.calls).toMatchObject([{ placeName: 'T7', reason: 'water' }]);
  await button(second.diner, 'View order · ₹140').click();
  // The order is opened again after the choice has changed: it is asked again, and not offered.
  await second.diner.getByRole('button', { name: 'Close' }).click();
  await second.diner.route('**/docks/qr/place', (r) => r.fulfill({ json: { whatsapp: false } }));
  await button(second.diner, 'View order · ₹140').click();
  await expect(second.diner.getByText(/scan the ordering code at your table/)).toBeVisible();
  await expect(second.diner.getByRole('dialog')).toHaveCount(0);
  // Loaded again, the call is still there and can be taken back.
  await second.diner.unroute('**/docks/qr/place');
  await second.diner.reload();
  await button(second.diner, 'Waiter called').click();
  await button(second.diner, 'Cancel: Water').click();
  await expect(button(second.diner, 'Water')).toBeVisible();
  // The table is freed: this phone cannot call to whoever sits there next without a new scan.
  const sittingId = randomUUID();
  await post(page, '/api/docks/tables/sittings', {
    id: sittingId,
    tableIds: [tableId],
    guests: 2,
  });
  await post(page, `/api/docks/tables/sittings/${sittingId}/free`, {});
  const over = second.diner.getByRole('dialog', { name: 'This visit has ended' });
  await expect(over).toContainText('scan the code on your table again');
  await expect(over.getByRole('button')).toHaveCount(1);
  await accessible(second.diner, '13d-visit-ended');
  await second.diner.getByRole('button', { name: 'Close' }).click();
  await button(second.diner, 'Call waiter').click();
  await expect(over).toBeVisible();
  await second.diner.getByRole('button', { name: 'Close' }).click();
  // No answer from QR ordering: the saved menu is shown, with nothing to order by.
  await second.diner.route('**/docks/qr/place', (r) => r.fulfill({ status: 500 }));
  await second.diner.reload();
  await expect(second.diner.getByText(/This is the menu as it was at/)).toBeVisible();
  await button(second.diner, /^Veg Masala dosa/).click();
  await expect(second.diner.getByRole('button', { name: /^Add to order/ })).toHaveCount(0);
  await second.context.close();

  // Takeaway is switched by itself.
  const takeaway = page.getByLabel('Takeaway orders go to');
  await takeaway.selectOption('off');
  await expect(takeaway).toHaveValue('off');
  const third = await look(menuPage);
  await button(third.diner, /^Veg Masala dosa/).click();
  await expect(third.diner.getByRole('dialog')).toBeVisible();
  await expect(third.diner.getByRole('button', { name: /^Add to order/ })).toHaveCount(0);
  await third.context.close();

  // Back to the app: the same printed code takes the order there.
  await choice.selectOption('other');
  await expect(choice).toHaveValue('other');
  const fourth = await look(printed);
  await expect(fourth.diner.getByRole('heading', { name: 'Dosa', exact: true })).toBeVisible();
  expect(fourth.diner.url()).toBe(printed);
  // Sold out is said on the phone at once, and taken back too.
  const dish = button(fourth.diner, /Masala dosa/);
  await page.goto('/#/d/menu/sold-out');
  await page.getByRole('button', { name: 'Mark out: Masala dosa' }).click();
  await expect(dish).toContainText('Sold out', { timeout: 15_000 });
  await page.getByRole('button', { name: 'Back in stock: Masala dosa' }).click();
  await expect(dish).not.toContainText('Sold out', { timeout: 15_000 });
  await page.goto('/#/d/menu/public');
  // A meal begun in the app stays there when the choice changes.
  await button(fourth.diner, /Masala dosa/).click();
  await button(fourth.diner, /^Add to the cart/).click();
  await expect(button(fourth.diner, /1 dish in the cart/)).toBeVisible();
  await choice.selectOption('whatsapp');
  await expect(choice).toHaveValue('whatsapp');
  await fourth.diner.route('**/docks/qr/place', async (r) => {
    const answer = await r.fetch();
    await r.fulfill({ response: answer });
  });
  await fourth.diner.reload();
  await expect(button(fourth.diner, /1 dish in the cart/)).toBeVisible();
  expect(fourth.diner.url()).toBe(printed);
  await fourth.context.close();
});

test('what a manager changes reaches a diner who has the menu open', async ({ page, browser }) => {
  test.setTimeout(120_000);
  await setUp(page);
  await addMenu(
    page,
    ['Dosa'],
    [
      { section: 0, name: 'Masala dosa', diet: 'veg', paise: 14_000 },
      { section: 0, name: 'Egg dosa', diet: 'egg', paise: 12_000 },
    ],
  );
  const address = await publish(page, '9000000003');
  await post(page, '/api/staff', MANAGER);
  await signIn(page, MANAGER);
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const diner = await context.newPage();
  await diner.goto(address);
  const dish = (name: RegExp) => diner.getByRole('button', { name });
  await expect(dish(/^Veg Masala dosa/)).toContainText('₹140');
  await dish(/^Egg Egg dosa/).click();
  await button(diner, /^Add to order/).click();
  await expect(button(diner, 'View order · ₹120')).toBeVisible();

  // Another price, typed on the item page.
  await page.goto('/#/d/menu/items');
  await page.getByRole('link', { name: /Masala dosa/ }).click();
  await page.getByRole('link', { name: /^Prices/ }).click();
  await page.getByLabel('Dine-in').fill('155');
  await page.getByRole('link', { name: 'Done', exact: true }).click();
  await page.getByRole('button', { name: 'Save item', exact: true }).click();
  await expect(dish(/^Veg Masala dosa/)).toContainText('₹155');

  // Sold out, with the dish already in the order.
  await page.goto('/#/d/menu/sold-out');
  await page.getByRole('button', { name: 'Mark out: Egg dosa' }).click();
  await expect(dish(/^Egg Egg dosa/)).toContainText('Sold out');
  await accessible(diner, '14-sold-out-while-open');
  await button(diner, /^View order/).click();
  await expect(diner.getByRole('dialog')).not.toContainText('₹120');
  await diner.getByRole('button', { name: 'Close' }).click();
  await page.getByRole('button', { name: 'Back in stock: Egg dosa' }).click();
  await expect(dish(/^Egg Egg dosa/)).not.toContainText('Sold out');

  // A mark made without internet arrives when the device is online again.
  await page.context().setOffline(true);
  await expect(page.getByText('Changes are saved on this device')).toBeVisible();
  await page.getByRole('button', { name: 'Mark out: Egg dosa' }).click();
  await expect(page.getByRole('list', { name: 'Sold out now' })).toContainText('Egg dosa');
  await expect(dish(/^Egg Egg dosa/)).not.toContainText('Sold out');
  await page.context().setOffline(false);
  await expect(dish(/^Egg Egg dosa/)).toContainText('Sold out', { timeout: 30_000 });

  // The code is replaced: the open page stops too, without being opened again.
  await page.goto('/#/d/menu/public');
  await button(page, 'Make a new code').click();
  await page.getByRole('dialog').getByRole('button', { name: 'Make a new code' }).click();
  await expect(diner.getByText('This menu is not available')).toBeVisible({ timeout: 45_000 });
  await context.close();
});

test('two hundred items open quickly on a slow phone', async ({ page, browser }) => {
  test.setTimeout(150_000);
  await setUp(page);
  const sections = ['One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight'];
  await addMenu(
    page,
    sections,
    Array.from({ length: 200 }, (_, i) => ({
      section: i % sections.length,
      name: `Dish number ${i + 1}`,
      diet: ['veg', 'egg', 'non_veg'][i % 3] ?? 'veg',
      paise: 5000 + i * 100,
      extra: { description: 'Made to order with what is fresh today' },
    })),
  );
  const address = await publish(page, '9000000002');

  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const diner = await context.newPage();
  const slow = await context.newCDPSession(diner);
  await slow.send('Emulation.setCPUThrottlingRate', { rate: 6 });
  await slow.send('Network.emulateNetworkConditions', {
    offline: false,
    latency: 150,
    downloadThroughput: 200_000,
    uploadThroughput: 100_000,
  });
  const started = Date.now();
  await diner.goto(address);
  await expect(diner.getByText('Dish number 1', { exact: true })).toBeVisible({ timeout: 20_000 });
  const took = Date.now() - started;
  expect(took).toBeLessThan(8000);
  await accessible(diner, '06-long-menu');
  await context.close();
});
