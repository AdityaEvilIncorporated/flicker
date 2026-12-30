import { randomUUID } from 'node:crypto';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { ownAddress } from '../address';

/** The Menu screens against the real server, as each role uses them. All names are made up. */

const lookUp = async <T>(path: string) =>
  (await (await fetch(`http://127.0.0.1:3001${path}`)).json()) as T;

const person = (name: string, role: string, pin: string) => ({ id: randomUUID(), name, role, pin });
const OWNER = person('Meera', 'owner', '2580');
const WAITER = person('Ravi', 'waiter', '4826');
const KITCHEN = person('Asha', 'kitchen', '7391');
const CASHIER = person('Kiran', 'cashier', '1593');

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

const comeBack = (page: Page) =>
  page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));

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
  await page.screenshot({ path: `test-results/menu/${name}.png` });
}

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

async function setUp(page: Page) {
  const r = await lookUp<{ tenantId: string; outletId: string; email: string }>(
    '/restaurant?dock=menu',
  );
  await page.setExtraHTTPHeaders(ownAddress());
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  await post(page, '/api/auth/email-otp/send', { email: r.email });
  let otp: string | null = null;
  await expect.poll(async () => (otp = await lookUp(`/otp?email=${r.email}`))).toBeTruthy();
  await post(page, '/api/auth/email-otp/verify', { email: r.email, otp });
  await post(page, '/api/auth/select-tenant', { tenantId: r.tenantId });
  for (const who of [OWNER, WAITER, KITCHEN, CASHIER]) await post(page, '/api/staff', who);
  await post(page, '/api/devices', { id: randomUUID(), name: 'Till', outletId: r.outletId });
  await signIn(page, OWNER);
}

const nav = (page: Page, name: string) =>
  page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name, exact: true }).click();
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const link = (page: Page, name: string) => page.getByRole('link', { name, exact: true });
const heading = (page: Page, name: string | RegExp) => page.getByRole('heading', { name });

/** Excel-like text: 100 items, three of them with a mistake. */
function menuFile(change: (row: number) => number = () => 0): Buffer {
  const lines = ['Section,Dish,Rate,Type,Tax'];
  for (let n = 1; n <= 100; n += 1) {
    const price = n === 7 ? '' : n === 8 ? 'ask' : String(40 + n + change(n));
    const name = n === 9 ? '' : `Dish ${n}`;
    lines.push(
      `Section ${(n % 5) + 1},${name},${price},${n % 4 === 0 ? '' : 'veg'},${n % 3 === 0 ? '' : '5'}`,
    );
  }
  return Buffer.from(lines.join('\n'));
}

async function upload(page: Page, file: Buffer) {
  await page
    .getByLabel('Menu file')
    .setInputFiles({ name: 'menu.csv', mimeType: 'text/csv', buffer: file });
  await expect(heading(page, 'Match the columns')).toBeVisible();
}

test('a new owner types a menu in, and each role gets what it may do', async ({ page }) => {
  test.setTimeout(150_000);
  await setUp(page);
  await nav(page, 'Menu');
  await expect(heading(page, 'No items yet')).toBeVisible();
  await accessible(page, '01-empty');

  await link(page, 'New item').click();
  await page.getByLabel('Name', { exact: true }).fill('Masala dosa');
  await button(page, 'Save item').click();
  await expect(page.getByText('Choose a category.')).toBeVisible();
  await button(page, 'Dismiss').click();
  await button(page, 'New').click();
  await page.getByLabel('Category name').fill('Dosa');
  await button(page, 'Add category').click();
  await expect(page.getByLabel('Category', { exact: true })).not.toHaveValue('');
  await button(page, 'Veg').click();
  await button(page, 'New tax').click();
  await page.getByLabel('Rate').selectOption('5');
  await button(page, 'Add tax').click();
  await expect(page.getByLabel('Tax', { exact: true })).not.toHaveValue('');
  await page.getByLabel('Description').fill('Crisp dosa with potato filling');
  await page.getByRole('link', { name: /^Prices/ }).click();
  await page.getByLabel('Dine-in').fill('140');
  await page.getByLabel('Parcel').fill('150');
  await accessible(page, '02-prices');
  await link(page, 'Done').click();

  await page.getByRole('link', { name: /^Sizes and add-ons/ }).click();
  await button(page, '+ Add-on').click();
  await page.getByRole('dialog').getByLabel('Name').fill('Extra ghee');
  await page.getByLabel('Extra price').fill('25');
  await button(page, 'Add add-on').click();
  await button(page, '+ Add size').click();
  await page.getByRole('dialog').getByLabel('Name').fill('Regular');
  await button(page, 'Add size').click();
  await button(page, '+ Add size').click();
  await page.getByRole('dialog').getByLabel('Name').fill('Paper roast');
  await page.getByRole('dialog').getByLabel('Dine-in').fill('180');
  await button(page, 'Add size').click();
  await accessible(page, '03-sizes');
  await link(page, 'Done').click();

  // A photo is made small in the browser before it is sent.
  const png = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 600;
    const brush = canvas.getContext('2d');
    if (brush) {
      brush.fillStyle = '#c98a3d';
      brush.fillRect(0, 0, 600, 600);
    }
    return canvas.toDataURL('image/png').split(',')[1] ?? '';
  });
  await page
    .getByLabel('Photo file')
    .setInputFiles({ name: 'dosa.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') });
  await expect(button(page, 'Change')).toBeVisible();
  await accessible(page, '04-item');
  await button(page, 'Save item').click();
  await expect(page.getByRole('list', { name: 'Items' })).toContainText('Masala dosa');
  await expect(page.getByRole('list', { name: 'Items' })).toContainText('from ₹140');

  // A second item, then a combo of the two.
  await link(page, 'New item').click();
  await page.getByLabel('Name', { exact: true }).fill('Filter coffee');
  await button(page, 'Veg').click();
  await page.getByRole('link', { name: /^Prices/ }).click();
  await page.getByLabel('Dine-in').fill('45');
  await link(page, 'Done').click();
  await button(page, 'Save item').click();
  await expect(page.getByRole('list', { name: 'Items' })).toContainText('Filter coffee');
  await accessible(page, '05-list');

  await link(page, 'Combos').click();
  await link(page, 'New combo').click();
  await page.getByLabel('Name', { exact: true }).fill('Breakfast');
  for (const item of ['Masala dosa', 'Filter coffee']) {
    await button(page, 'Add item').click();
    await page
      .getByRole('list', { name: 'Items to add' })
      .getByRole('button', { name: new RegExp(item) })
      .click();
  }
  await expect(page.getByText('Bought separately ₹185')).toBeVisible();
  await page.getByLabel('Combo price').fill('160');
  await accessible(page, '06-new-combo');
  await button(page, 'Save combo').click();
  await expect(page.getByRole('list', { name: 'Combos' })).toContainText('Saves ₹25');
  await accessible(page, '07-combos');

  await link(page, 'Back').click();
  await link(page, 'Timed menus').click();
  await link(page, 'New').click();
  await page.getByLabel('Name', { exact: true }).fill('Morning');
  await page.getByRole('button', { name: /^Items/ }).click();
  await page.getByLabel('Filter coffee').check();
  await button(page, 'Done').click();
  await accessible(page, '08-new-timed');
  await button(page, 'Save').click();
  await expect(page.getByRole('list', { name: 'Timed menus' })).toContainText(
    '07:00 to 11:00 · 1 item',
  );
  await accessible(page, '09-timed');

  await link(page, 'Back').click();
  await link(page, 'Categories').click();
  await button(page, 'Add category').click();
  await page.getByLabel('Category name').fill('Drinks');
  await button(page, 'Save category').click();
  await button(page, 'Move Drinks up').click();
  await expect(page.getByRole('list', { name: 'Categories' }).locator('li').first()).toContainText(
    'Drinks',
  );
  await accessible(page, '10-categories');

  // Archived and brought back.
  await link(page, 'Back').click();
  await link(page, 'Combos').click();
  await page.getByRole('link', { name: /Breakfast/ }).click();
  await button(page, 'Archive combo').click();
  await accessible(page, '11-archive-ask');
  await page.getByRole('dialog').getByRole('button', { name: 'Archive combo' }).click();
  await expect(heading(page, 'No combos yet')).toBeVisible();
  await link(page, 'Back').click();
  await link(page, 'Archived').click();
  await button(page, 'Bring back').click();
  await expect(heading(page, 'Nothing archived')).toBeVisible();

  // A waiter marks sold out and cannot change the menu.
  await signIn(page, WAITER);
  await expect(
    page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Menu', exact: true }),
  ).toBeHidden();
  await page.goto('/#/d/menu/sold-out');
  await button(page, 'Mark out: Filter coffee').click();
  await expect(page.getByRole('list', { name: 'Sold out now' })).toContainText('Filter coffee');
  await page.getByLabel('Find an item').fill('paper');
  await expect(page.getByRole('list', { name: 'Available' })).toContainText(
    'Masala dosa · Paper roast',
  );
  await page.getByLabel('Find an item').fill('');
  await accessible(page, '12-waiter-sold-out');
  await page.goto('/#/d/menu/items');
  await expect(heading(page, /^Menu items/)).toBeHidden();
  const refused = await page.evaluate(async () => {
    const res = await fetch('/api/docks/menu/categories', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-record-id': crypto.randomUUID() },
      body: JSON.stringify({ id: crypto.randomUUID(), record: { name: 'No' } }),
    });
    return res.status;
  });
  expect(refused).toBe(403);

  await signIn(page, KITCHEN);
  await nav(page, 'Sold out');
  await button(page, 'Back in stock: Filter coffee').click();
  await expect(page.getByRole('list', { name: 'Sold out now' })).toBeHidden();
  await accessible(page, '13-kitchen-sold-out');

  // Without the internet the last list stays, and a mark is saved on the till and sent later.
  await page.context().setOffline(true);
  await expect(page.getByText('No internet. Changes are saved on this device')).toBeVisible();
  await button(page, 'Mark out: Filter coffee').click();
  await expect(page.getByRole('list', { name: 'Sold out now' })).toContainText('Filter coffee');
  await accessible(page, '14-offline');
  await page.context().setOffline(false);
  await expect(page.getByRole('status', { name: 'Sync' })).toHaveText('Synced');
  await button(page, 'Back in stock: Filter coffee').click();
  await expect(page.getByRole('list', { name: 'Sold out now' })).toBeHidden();

  await signIn(page, CASHIER);
  await expect(
    page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Sold out' }),
  ).toBeHidden();

  // Switched off: the owner still reads the menu and is offered no change.
  await signIn(page, OWNER);
  await nav(page, 'Menu');
  await post(page, '/api/docks/menu/disable', { confirm: true });
  await expect(page.getByRole('status').filter({ hasText: 'switched off' })).toBeVisible();
  await expect(page.getByRole('list', { name: 'Items' })).toContainText('Masala dosa');
  await expect(link(page, 'New item')).toBeHidden();
  await accessible(page, '15-switched-off');
});

test('100 items go from a file to the menu, and a second upload shows changes first', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await setUp(page);
  await nav(page, 'Menu');
  await link(page, 'Upload a file').first().click();
  await accessible(page, '20-upload-pick');
  await upload(page, menuFile());
  await accessible(page, '21-columns');
  await page.setViewportSize({ width: 1440, height: 900 });
  await accessible(page, '22-columns-desktop');

  await button(page, 'Check the rows').click();
  await expect(page.getByText(/^To fix\d+$/)).toContainText('3');
  await accessible(page, '23-errors-desktop');
  await page.setViewportSize({ width: 390, height: 844 });
  await accessible(page, '24-errors');
  // Each mistake is fixed in place.
  for (const [row, label, value] of [
    ['8', 'Price', '47'],
    ['9', 'Price', '48'],
    ['10', 'Item', 'Dish 9'],
  ] as const) {
    await page
      .getByRole('list', { name: 'Rows' })
      .getByRole('button', { name: new RegExp(`^${row} `) })
      .click();
    await page.getByRole('dialog').getByLabel(label, { exact: true }).fill(value);
    await button(page, 'Keep').click();
  }
  await expect(page.getByText(/^To fix\d+$/)).toContainText('0');
  await button(page, 'Check what will change').click();

  // New items that do not say their diet or GST are asked about once.
  await expect(heading(page, 'A few answers needed')).toBeVisible();
  await page.getByLabel(/^Veg or non-veg/).selectOption('veg');
  await page.getByLabel(/^GST for/).selectOption('5');
  await accessible(page, '25-answers');
  await button(page, 'Continue').click();
  await expect(page.getByRole('tab', { name: 'New (100)' })).toBeVisible();
  await accessible(page, '26-new');
  await button(page, 'Apply changes').click();
  await expect(heading(page, 'Menu updated')).toBeVisible();
  await expect(page.getByText('100 added')).toBeVisible();
  await link(page, 'See the menu').click();
  await expect(heading(page, 'Menu items (100)')).toBeVisible();
  await accessible(page, '27-hundred');

  // Again: two prices up, one item gone.
  await link(page, 'Upload a file').click();
  const second = menuFile((n) => (n === 1 || n === 2 ? 10 : 0))
    .toString()
    .split('\n')
    .filter((line) => !line.includes(',Dish 100,'))
    .join('\n')
    .replace(',,47,', ',Dish 7,47,')
    .replace('Dish 7,,', 'Dish 7,47,')
    .replace('Dish 8,ask,', 'Dish 8,48,')
    .replace(/(Section \d),,49,/, '$1,Dish 9,49,');
  await upload(page, Buffer.from(second));
  await button(page, 'Check the rows').click();
  await button(page, 'Check what will change').click();
  await expect(page.getByRole('tab', { name: 'Changed (2)' })).toBeVisible();
  await page.getByRole('tab', { name: 'Changed (2)' }).click();
  await page.setViewportSize({ width: 1440, height: 900 });
  await accessible(page, '28-changed-desktop');
  await page.getByRole('tab', { name: 'Not in file (1)' }).click();
  await accessible(page, '29-not-in-file-desktop');
  await page.getByLabel('Dish 100').check();
  await button(page, 'Apply changes').click();
  await expect(page.getByText('0 added, 2 changed, 1 archived.')).toBeVisible();
});

/** What a manager does on another device, while this screen is open. */
async function elsewhere(page: Page, method: string, path: string, body: unknown) {
  const status = await page.evaluate(
    async ([m, to, json]) => {
      const sent = JSON.parse(json) as { id?: string };
      const res = await fetch(`/api/docks/menu${to}`, {
        method: m,
        headers: {
          'content-type': 'application/json',
          'x-record-id': sent.id ?? crypto.randomUUID(),
        },
        body: json,
      });
      return res.status;
    },
    [method, path, JSON.stringify(body)] as const,
  );
  expect(status, `${method} ${path}`).toBe(200);
}

const listed = (page: Page, name: string) =>
  page.getByRole('list', { name: 'Items' }).getByRole('link', { name: new RegExp(name) });

test('nothing is undone or left stuck when things change under an open screen', async ({
  page,
}) => {
  test.setTimeout(150_000);
  await setUp(page);
  const [categoryId, taxId, itemId] = [randomUUID(), randomUUID(), randomUUID()];
  await elsewhere(page, 'POST', '/categories', { id: categoryId, record: { name: 'Dosa' } });
  await elsewhere(page, 'POST', '/taxes', {
    id: taxId,
    record: { name: 'GST 5%', taxClass: 'gst_5' },
  });
  const record = (name: string, pricePaise: number) => ({
    categoryId,
    taxId,
    photoId: null,
    name,
    description: null,
    diet: 'veg',
    soldBy: 'piece',
    channels: ['dine_in'],
    prices: { pricePaise, parcelPaise: null, deliveryPaise: null },
    variants: [],
    groups: [],
    parts: [],
  });
  await elsewhere(page, 'POST', '/items', { id: itemId, record: record('Plain dosa', 10000) });

  // Someone else sets a new price while the item is open: Save cannot put the old one back.
  await nav(page, 'Menu');
  await comeBack(page);
  await listed(page, 'Plain dosa').click();
  await page.getByLabel('Description').fill('Thin and crisp');
  await elsewhere(page, 'PUT', `/items/${itemId}`, {
    version: 1,
    record: record('Plain dosa', 15000),
  });
  await comeBack(page);
  await expect(page.getByRole('alert')).toContainText('Someone else changed this');
  await expect(button(page, 'Save item')).toBeDisabled();
  await accessible(page, '30-changed-elsewhere');
  await button(page, 'Show the new values').click();
  await expect(page.getByRole('link', { name: /^Prices/ })).toContainText('₹150');

  // A pick-one group stays pick one, however many choices it is given.
  await page.getByRole('link', { name: /^Sizes and add-ons/ }).click();
  const addChoice = async (nth: number, name: string) => {
    await button(page, '+ Add-on').nth(nth).click();
    await page.getByRole('dialog').getByLabel('Name').fill(name);
    await button(page, 'Add add-on').click();
  };
  await addChoice(0, 'Ghee');
  await button(page, 'Add another choice group').click();
  await page.getByRole('dialog').getByLabel('Name').fill('Spice');
  await button(page, 'Add choice group').click();
  for (const name of ['Mild', 'Medium', 'Hot']) await addChoice(1, name);
  await expect(button(page, 'Spice (pick 1)')).toBeVisible();

  // A group that nobody could satisfy is not saved.
  await button(page, 'Spice (pick 1)').click();
  await page.getByLabel('Must pick at least').selectOption('2');
  await button(page, 'Keep').click();
  for (const name of ['Medium', 'Hot']) {
    await page.getByRole('button', { name: new RegExp(`^${name}`) }).click();
    await button(page, 'Remove').click();
  }
  await link(page, 'Done').click();
  await button(page, 'Save item').click();
  await expect(page.getByText('asks for at least 2, but has 1')).toBeVisible();
  await button(page, 'Dismiss').click();

  // The answer to one photo is lost: another one still goes through.
  const picture = (colour: string) =>
    page.evaluate((fill) => {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 40;
      const brush = canvas.getContext('2d');
      if (brush) {
        brush.fillStyle = fill;
        brush.fillRect(0, 0, 40, 40);
      }
      return canvas.toDataURL('image/png').split(',')[1] ?? '';
    }, colour);
  const pick = async (name: string, colour: string) =>
    page.getByLabel('Photo file').setInputFiles({
      name,
      mimeType: 'image/png',
      buffer: Buffer.from(await picture(colour), 'base64'),
    });
  await page.route('**/api/docks/menu/photos', async (route) => {
    await route.fetch();
    await route.abort();
  });
  await pick('first.png', '#c00');
  await expect(page.getByText('It may or may not have saved')).toBeVisible();
  await page.unroute('**/api/docks/menu/photos');
  await pick('second.png', '#00c');
  await expect(button(page, 'Change')).toBeVisible();
  await button(page, 'Dismiss').click();

  // Something ticked to archive is archived by someone else: the upload still goes through.
  await link(page, 'Back').click();
  await link(page, 'Upload a file').click();
  await upload(page, Buffer.from('Category,Item,Price,Veg,GST\nDosa,Rava dosa,90,veg,5\n'));
  await button(page, 'Check the rows').click();
  await button(page, 'Check what will change').click();
  await page.getByRole('tab', { name: 'Not in file (1)' }).click();
  await page.getByLabel('Plain dosa').check();
  await elsewhere(page, 'POST', `/items/${itemId}/archive`, { version: 2 });
  await button(page, 'Apply changes').click();
  await expect(page.getByRole('tab', { name: 'Not in file (0)' })).toBeVisible();
  await button(page, 'Dismiss').click();
  await button(page, 'Apply changes').click();
  await expect(page.getByText('1 added, 0 changed, 0 archived.')).toBeVisible();
});
