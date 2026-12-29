import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, expect, test, type BrowserContext, type Page } from '@playwright/test';
import {
  accessible,
  add,
  addMenu,
  button,
  call,
  CASHIER,
  heading,
  link,
  listed,
  MANAGER,
  must,
  nav,
  post,
  setUp,
  signIn,
  WAITER,
} from './till';

/** Orders taken without internet, in a real browser profile against the real server. */

let profile: string;
let context: BrowserContext;

async function openBrowser(offline = false): Promise<Page> {
  context = await chromium.launchPersistentContext(profile, {
    baseURL: 'http://localhost:4173',
    viewport: { width: 390, height: 844 },
    offline,
  });
  const page = context.pages()[0] ?? (await context.newPage());
  await page.goto('/');
  return page;
}

test.beforeEach(async () => {
  profile = await mkdtemp(join(tmpdir(), 'flicker-orders-'));
});
test.afterEach(async () => {
  await context.close();
  await rm(profile, { recursive: true, force: true });
});

const sync = (page: Page) => page.getByRole('status', { name: 'Sync' });
const token = async (page: Page) =>
  /[A-Z]+-\d+/.exec(await page.getByText(/^Token/).innerText())?.[0];
const pad = async (page: Page) => {
  await page.goto('/#/d/orders/pad');
  await expect(heading(page, 'Counter')).toBeVisible();
};
const sendIt = async (page: Page) => {
  await button(page, /Review order/).click();
  await button(page, 'Send order').click();
};

async function addTable(page: Page, name: string) {
  const id = randomUUID();
  await post(page, '/api/docks/tables/tables', {
    id: randomUUID(),
    tables: [{ id, name, sectionId: null, seats: 4, shape: 'square' }],
  });
  return id;
}

/** A till that has been used with internet by these people. */
async function readyTill(people: (typeof WAITER)[]) {
  const page = await openBrowser();
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined));
  await setUp(page, 'menu,orders,tables');
  await addMenu(page);
  const tableId = await addTable(page, 'T-3');
  for (const who of people) {
    // What the pad keeps for later. Some people start on it, so listen before they sign in.
    const kept = Promise.all(
      ['channel=parcel', '/orders?open=true'].map((part) =>
        page.waitForResponse((r) => r.url().includes(part)),
      ),
    );
    await signIn(page, who);
    await pad(page);
    await kept;
    await expect(page.getByRole('list', { name: 'Items' })).toBeVisible();
  }
  await expect(sync(page)).toHaveText('Synced');
  return { page, tableId };
}

test('orders taken offline survive a closed browser and arrive once, with their tokens', async () => {
  test.setTimeout(240_000);
  const ready = await readyTill([WAITER, CASHIER]);
  let { page } = ready;
  await add(page, 'Medu vada');
  await sendIt(page);
  await expect(heading(page, 'Order taken')).toBeVisible();
  const first = must(await token(page));
  const [letter = '', number = ''] = first.split('-');
  const next = (n: number) => `${letter}-${Number(number) + n}`;

  await context.setOffline(true);
  await pad(page);
  await expect(page.getByText('Orders are saved on this device')).toBeVisible();
  await expect(page.getByText(/The menu was last updated at \d\d:\d\d/)).toBeVisible();
  await add(page, 'Masala dosa');
  await add(page, 'Filter coffee');
  await accessible(page, '40-offline-pad');
  await button(page, /Review order/).click();
  // It cannot be held here, and the page says why.
  await expect(button(page, 'Hold')).toBeDisabled();
  await expect(page.getByText('Holding an order needs the internet')).toBeVisible();
  await accessible(page, '41-offline-cart');

  // A full device says so, and what was picked stays.
  await page.evaluate(() => {
    const store = IDBObjectStore.prototype as unknown as { put: unknown; was?: unknown };
    store.was = store.put;
    store.put = () => {
      throw new DOMException('full', 'QuotaExceededError');
    };
  });
  await button(page, 'Send order').click();
  await expect(page.getByRole('alert')).toContainText('This device is full');
  await accessible(page, '42-device-full');
  await page.evaluate(() => {
    const store = IDBObjectStore.prototype as unknown as { put: unknown; was?: unknown };
    store.put = store.was;
  });

  await button(page, 'Send order').click();
  await expect(heading(page, 'Order taken')).toBeVisible();
  await expect(page.getByText('Not sent yet').first()).toBeVisible();
  const second = must(await token(page));
  expect(second).toBe(next(1));
  await accessible(page, '43-offline-sent');
  await button(page, 'Mark ₹185 as paid').click();
  await expect(page.getByText('Marked as paid')).toBeVisible();

  // A parcel, then a table that nobody had seated.
  await button(page, 'New order').click();
  await add(page, 'Filter coffee');
  await button(page, /Review order/).click();
  await button(page, 'Parcel').click();
  await expect(page.getByText('₹50', { exact: true }).first()).toBeVisible();
  await button(page, 'Send order').click();
  await expect(page.getByText(/^Token/)).toContainText(next(2));
  for (let i = 0; i < 2; i++) {
    await page.goto(`/#/d/orders/pad/table/${ready.tableId}`);
    await expect(heading(page, 'T-3')).toBeVisible();
    await add(page, 'Medu vada');
    await sendIt(page);
    await expect(heading(page, 'Order taken')).toBeVisible();
  }

  await nav(page, 'Orders');
  await expect(heading(page, 'Open orders (5)')).toBeVisible();
  const list = page.getByRole('list', { name: 'Orders' });
  await expect(list.getByText('Not sent yet')).toHaveCount(4);
  await expect(page.getByText(/Last updated at \d\d:\d\d/)).toBeVisible();
  await accessible(page, '44-offline-orders');
  await list.getByRole('link', { name: new RegExp(second) }).click();
  await expect(button(page, 'Cancel order')).toBeDisabled();
  await expect(page.getByText('Cancelling needs the internet')).toBeVisible();
  await accessible(page, '45-offline-detail');
  await button(page, 'Add items').click();
  await add(page, 'Medu vada');
  await button(page, /Review order/).click();
  await button(page, 'Add to order').click();
  await expect(page.getByRole('list', { name: 'Lines' })).toContainText('Medu vada');
  await expect(button(page, 'Mark ₹75 as paid')).toBeVisible();
  await expect(sync(page)).toHaveText('Offline, 6 waiting');
  await context.close();

  // The app opens from the device. Another person takes over, still without internet.
  page = await openBrowser(true);
  const names = page.getByRole('list', { name: 'Staff' });
  await names.getByRole('button', { name: new RegExp(`^${WAITER.name}`) }).click();
  for (const digit of WAITER.pin) await button(page, digit).click();
  await button(page, 'Unlock').click();
  await expect(page.getByRole('navigation', { name: 'Main' })).toBeVisible();
  await nav(page, 'Orders');
  await expect(page.getByRole('list', { name: 'Orders' }).getByText('Not sent yet')).toHaveCount(4);
  await pad(page);
  await add(page, 'Masala dosa');
  await sendIt(page);
  await expect(page.getByText(/^Token/)).toContainText(next(3));
  await expect(page.getByText('Not sent yet').first()).toBeVisible();

  await context.setOffline(false);
  await expect(sync(page)).toHaveText('Synced', { timeout: 30_000 });
  // The PIN was only checked by the device, so the server asks for it again.
  await signIn(page, WAITER);
  await page.goto('/#/d/orders/open');
  await expect(heading(page, 'Open orders (6)')).toBeVisible();
  await expect(page.getByText('Not sent yet')).toHaveCount(0);
  const all = (await listed(page)).map((o) => ({
    name: o.token ?? o.place?.name,
    by: o.staffId,
    offline: o.madeOffline,
    items: o.lines.map((l) => l.name),
  }));
  const byName = (a: { name?: string | undefined }, b: { name?: string | undefined }) =>
    (a.name ?? '').localeCompare(b.name ?? '');
  const mine = { by: CASHIER.id, offline: true };
  expect(all.sort(byName)).toEqual(
    [
      { name: first, by: CASHIER.id, offline: false, items: ['Medu vada'] },
      { name: second, ...mine, items: ['Masala dosa', 'Filter coffee', 'Medu vada'] },
      { name: next(2), ...mine, items: ['Filter coffee'] },
      { name: next(3), by: WAITER.id, offline: true, items: ['Masala dosa'] },
      { name: 'T-3', ...mine, items: ['Medu vada'] },
      { name: 'T-3', ...mine, items: ['Medu vada'] },
    ].sort(byName),
  );
  // Both orders of the table are one party, and the floor has them.
  const parties = new Set((await listed(page)).flatMap((o) => o.place?.sittingId ?? []));
  expect(parties.size).toBe(1);
  const floor = (await call(page, '/api/docks/tables')) as {
    tables: { sittingId: string | null }[];
  };
  expect(floor.tables.map((t) => t.sittingId)).toEqual([...parties]);
  // The next one goes on counting.
  await pad(page);
  await add(page, 'Medu vada');
  await sendIt(page);
  await expect(page.getByText(/^Token/)).toContainText(next(4));
});

test('while the server still has the person before, nothing is done in their name', async () => {
  test.setTimeout(240_000);
  const { page } = await readyTill([WAITER, CASHIER]);
  const take = async () => {
    await pad(page);
    await add(page, 'Medu vada');
    await sendIt(page);
    await expect(heading(page, 'Order taken')).toBeVisible();
  };
  // The uplink fails: requests end without an answer, while the browser thinks it is online.
  await context.route('**/api/**', (route) => route.abort());
  await button(page, 'Switch').click();
  const names = page.getByRole('list', { name: 'Staff' });
  await names.getByRole('button', { name: new RegExp(`^${WAITER.name}`) }).click();
  for (const digit of WAITER.pin) await button(page, digit).click();
  await button(page, 'Unlock').click();
  await expect(page.getByRole('navigation', { name: 'Main' })).toBeVisible();
  await take();
  await expect(page.getByText('Not sent yet').first()).toBeVisible();

  // It is back, but the server has not heard yet that the cashier left.
  const asCashier: string[] = [];
  page.on('request', (r) => {
    if (r.url().includes('/api/docks/')) asCashier.push(`${r.method()} ${r.url()}`);
  });
  await context.route(/\/api\/(live|staff-session\/lock)$/, (route) => route.abort());
  await context.unroute('**/api/**');
  await page.evaluate(() => window.flickerOffline?.sync());
  await expect(sync(page)).toHaveText('Synced');
  await take();
  await expect(sync(page)).toHaveText('Synced');
  expect(asCashier).toEqual([]);
  const mine = { staffId: WAITER.id, madeOffline: true };
  expect(await listed(page)).toMatchObject([mine, mine]);

  // Now it can hear, and does with the next answer, without waiting for the live line.
  await context.unroute(/\/api\/(live|staff-session\/lock)$/);
  await context.route('**/api/live', (route) => route.abort());
  await page.evaluate(() => window.flickerOffline?.refresh());
  await expect(names).toBeVisible();
  await signIn(page, WAITER);
  await take();
  expect((await listed(page)).filter((o) => o.madeOffline)).toHaveLength(2);
  expect((await listed(page)).map((o) => o.staffId)).toEqual(Array(3).fill(WAITER.id));
});

test('an order the server holds is shown with its reason, and a manager lets it through', async () => {
  test.setTimeout(180_000);
  const { page, tableId } = await readyTill([MANAGER, WAITER]);
  const take = async () => {
    await page.goto(`/#/d/orders/pad/table/${tableId}`);
    await expect(heading(page, 'T-3')).toBeVisible();
    await add(page, 'Masala dosa');
    await sendIt(page);
    await expect(heading(page, 'Order taken')).toBeVisible();
  };
  await take();
  const { orderId, place } = must((await listed(page))[0]);
  // The table card, so that the floor with its party is kept.
  await page.goto('/#/');
  await page.goto(`/#/d/orders/pad/table/${tableId}`);
  await expect(heading(page, 'T-3')).toBeVisible();

  await context.setOffline(true);
  await take();
  // Meanwhile the table is freed on another device. Here: before the saved order can be sent.
  await context.route('**/api/sync', (route) => route.abort());
  await context.setOffline(false);
  await call(page, `/api/docks/orders/orders/${orderId}/stage`, { stage: 'served' });
  await call(page, `/api/docks/orders/orders/${orderId}/paid`, { totalPaise: 14000 });
  await call(page, `/api/docks/tables/sittings/${must(place).sittingId}/free`, {});
  await context.unroute('**/api/sync');

  await nav(page, 'Orders');
  const list = page.getByRole('list', { name: 'Orders' });
  await expect(list.getByText('For a manager')).toBeVisible({ timeout: 60_000 });
  await expect(list).toContainText('The table was freed before this arrived');
  await accessible(page, '50-held-order');
  expect(await listed(page)).toHaveLength(0);
  await list.getByRole('link').first().click();
  await expect(button(page, 'Add items')).toBeHidden();
  await expect(page.getByText('A manager has to decide')).toBeVisible();
  await accessible(page, '51-held-detail');

  await signIn(page, MANAGER);
  await page.goto('/#/records/review');
  await expect(page.getByText('Order for T-3')).toBeVisible();
  await accessible(page, '52-to-check');
  await button(page, 'Accept').first().click();
  await expect.poll(async () => (await listed(page)).length).toBe(1);
  await page.goto('/#/d/orders/open');
  await expect(heading(page, 'Open orders (1)')).toBeVisible();
  await expect(page.getByText('For a manager')).toBeHidden();
  await expect(link(page, 'Token board')).toBeVisible();
});
