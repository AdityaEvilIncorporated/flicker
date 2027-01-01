import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, expect, test, type BrowserContext, type Page } from '@playwright/test';
import { closeOffline } from '../close-offline';
import { cameraArgs, filmCodes } from '../camera';
import type { WithClient } from '../restaurant';
import {
  accessible,
  addMenu,
  button,
  call,
  heading,
  link,
  MANAGER,
  must,
  OWNER,
  setUp,
  setUpAnother,
  signIn,
  WAITER,
} from './till';

/** The menu without internet: people on two devices, against the real server. */

let folder: string;
const open: BrowserContext[] = [];
test.beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'flicker-menu-'));
});
test.afterEach(async () => {
  for (const context of open.splice(0)) await context.close();
  await rm(folder, { recursive: true, force: true });
});

async function openBrowser(name: string, { offline = false, args = [] as string[] } = {}) {
  const context = await chromium.launchPersistentContext(join(folder, name), {
    baseURL: 'http://localhost:4173',
    viewport: { width: 390, height: 844 },
    offline,
    args,
  });
  open.push(context);
  const page = context.pages()[0] ?? (await context.newPage());
  await page.goto('/');
  if (!offline) await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined));
  return page;
}

const sync = (page: Page) => page.getByRole('status', { name: 'Sync' });
const row = (page: Page, name: string) =>
  page.getByRole('list', { name: 'Items' }).getByRole('link', { name: new RegExp(name) });
const outNow = (page: Page) => page.getByRole('list', { name: 'Sold out now' });
const sent = (page: Page) => expect(sync(page)).not.toContainText('waiting', { timeout: 30_000 });

async function toItems(page: Page) {
  await page.goto('/#/d/menu/items');
  await expect(heading(page, /^Menu items/)).toBeVisible();
}
async function toSoldOut(page: Page) {
  await page.goto('/#/d/menu/sold-out');
  await expect(page.getByLabel('Find an item')).toBeVisible();
}
async function setPrice(page: Page, name: string, rupees: string) {
  await toItems(page);
  await row(page, name).click();
  await page.getByRole('link', { name: /^Prices/ }).click();
  await page.getByLabel('Dine-in').fill(rupees);
  await link(page, 'Done').click();
  await button(page, 'Save item').click();
  await expect(row(page, name)).toContainText(`₹${rupees}`);
}

interface ServerItem {
  id: string;
  name: string;
  description: string | null;
  soldOut: boolean;
  prices: { pricePaise: number } | null;
}
const itemOf = async (page: Page, name: string) =>
  must(
    ((await call(page, '/api/docks/menu')) as { menu: { items: ServerItem[] } }).menu.items.find(
      (i) => i.name === name,
    ),
  );
const openReasons = async (page: Page) =>
  (
    (await call(page, '/api/sync/records')) as { records: { kind: string; reason: string }[] }
  ).records
    .map(({ kind, reason }) => `${kind} ${reason}`)
    .sort();

/** The owner on one device and a manager on another. Both have seen the menu. */
async function twoDevices(second = MANAGER) {
  const first = await openBrowser('first');
  const r = await setUp(first, 'menu');
  await addMenu(first);
  const other = await openBrowser('second');
  await setUpAnother(other, r, 'Counter');
  await signIn(other, second);
  return { first, other };
}

test('two managers change a price without internet, and one of them decides', async () => {
  test.setTimeout(240_000);
  const { first, other } = await twoDevices();
  for (const page of [first, other]) {
    await toItems(page);
    await expect(row(page, 'Masala dosa')).toContainText('₹140');
    await page.context().setOffline(true);
    await expect(page.getByText('Changes are saved on this device')).toBeVisible();
  }

  await setPrice(first, 'Masala dosa', '150');
  await expect(row(first, 'Masala dosa')).toContainText('Not sent yet');
  await expect(sync(first)).toHaveText('Offline, 1 waiting');
  await accessible(first, '70-menu-offline');

  // The other manager sets another price, and writes a description too.
  await setPrice(other, 'Masala dosa', '160');
  await row(other, 'Masala dosa').click();
  await other.getByLabel('Description').fill('Crisp, with potato');
  await button(other, 'Save item').click();
  await expect(sync(other)).toHaveText('Offline, 2 waiting');

  // Closed and opened again, still without internet: nothing is lost.
  await closeOffline(other.context());
  const second = await openBrowser('second', { offline: true });
  await signIn(second, MANAGER);
  await toItems(second);
  await expect(row(second, 'Masala dosa')).toContainText('₹160');
  await row(second, 'Masala dosa').click();
  await expect(second.getByLabel('Description')).toHaveValue('Crisp, with potato');

  await first.context().setOffline(false);
  await sent(first);
  await expect
    .poll(async () => (await itemOf(first, 'Masala dosa')).prices?.pricePaise)
    .toBe(15000);
  await second.context().setOffline(false);
  await sent(second);

  // The first price stays on the menu. The second is not merged in, and not lost.
  expect((await itemOf(first, 'Masala dosa')).prices?.pricePaise).toBe(15000);
  expect(await openReasons(first)).toContain('menu.item.edit changed_by_someone');
  for (const page of [first, second]) {
    await signIn(page, page === first ? OWNER : MANAGER);
    await toItems(page);
    await expect(row(page, 'Masala dosa')).toContainText('₹150', { timeout: 60_000 });
    await expect(row(page, 'Masala dosa')).toContainText('Check', { timeout: 60_000 });
  }
  await accessible(second, '71-menu-conflict');
  await row(second, 'Masala dosa').click();
  const waits = second.getByRole('region', { name: 'Changes that wait' });
  await expect(waits).toContainText('Dine-in: ₹150 to ₹160');
  await expect(waits).toContainText('Description: none to Crisp, with potato');
  await accessible(second, '72-item-conflict');

  await waits.getByRole('link', { name: 'Decide' }).click();
  const article = second
    .getByRole('article', { name: 'Changed: Masala dosa' })
    .filter({ hasText: '₹140 to ₹160' });
  await expect(article).toContainText('Someone else changed this too');
  await accessible(second, '73-decide');
  await article.getByRole('button', { name: 'Accept' }).click();
  await expect
    .poll(async () => (await itemOf(first, 'Masala dosa')).prices?.pricePaise)
    .toBe(16000);
  const left = second.getByRole('article', { name: 'Changed: Masala dosa' });
  if (await left.isVisible()) await left.getByRole('button', { name: 'Accept' }).click();
  await expect(heading(second, 'Nothing to check')).toBeVisible();
  expect(await itemOf(first, 'Masala dosa')).toMatchObject({
    description: 'Crisp, with potato',
    prices: { pricePaise: 16000 },
  });
  await toItems(first);
  await expect(row(first, 'Masala dosa')).toContainText('₹160', { timeout: 60_000 });
  await expect(row(first, 'Masala dosa')).not.toContainText('Check', { timeout: 60_000 });
});

test('a price corrected without internet stays corrected when accepted from the top', async () => {
  test.setTimeout(240_000);
  const { first, other } = await twoDevices();
  await toItems(other);
  await expect(row(other, 'Masala dosa')).toContainText('₹140');
  await other.context().setOffline(true);
  await expect(other.getByText('Changes are saved on this device')).toBeVisible();
  await setPrice(other, 'Masala dosa', '510');
  await setPrice(other, 'Masala dosa', '150');
  await setPrice(first, 'Masala dosa', '160');
  await other.context().setOffline(false);
  await sent(other);

  await first.goto('/#/records/review');
  const cards = first.getByRole('article', { name: 'Changed: Masala dosa' });
  await expect(cards).toHaveCount(2, { timeout: 60_000 });
  const correction = cards.filter({ hasText: '₹510 to ₹150' });
  const mistake = cards.filter({ hasText: '₹140 to ₹510' });
  await correction.getByRole('button', { name: 'Accept' }).click();
  await expect(correction).toContainText('Decide that one first');
  expect((await itemOf(first, 'Masala dosa')).prices?.pricePaise).toBe(16000);
  await accessible(first, '76-earlier-first');
  await mistake.getByRole('button', { name: 'Accept' }).click();
  await expect(cards).toHaveCount(1);
  await correction.getByRole('button', { name: 'Accept' }).click();
  await expect(heading(first, 'Nothing to check')).toBeVisible();
  expect((await itemOf(first, 'Masala dosa')).prices?.pricePaise).toBe(15000);
});

test('the later sold-out mark counts, in whatever order the devices send them', async () => {
  test.setTimeout(240_000);
  const { first, other } = await twoDevices(WAITER);
  for (const page of [first, other]) {
    await toSoldOut(page);
    await page.context().setOffline(true);
    await expect(page.getByText('Changes are saved on this device')).toBeVisible();
  }
  // Coffee: out on the first, then back on the other. Vada: out on both, nothing to disagree on.
  await button(first, 'Mark out: Filter coffee').click();
  await button(first, 'Mark out: Medu vada').click();
  await expect(outNow(first)).toContainText('Medu vada');
  await button(other, 'Mark out: Medu vada').click();
  await button(other, 'Mark out: Filter coffee').click();
  await button(other, 'Back in stock: Filter coffee').click();
  await expect(outNow(other)).not.toContainText('Filter coffee');
  await accessible(other, '74-sold-out-offline');

  // The device with the later marks sends first.
  await other.context().setOffline(false);
  await sent(other);
  await first.context().setOffline(false);
  await sent(first);
  for (const page of [first, other]) {
    await expect(outNow(page)).toContainText('Medu vada', { timeout: 60_000 });
    await expect(outNow(page)).not.toContainText('Filter coffee');
  }
  expect((await itemOf(first, 'Filter coffee')).soldOut).toBe(false);
  expect(await openReasons(first)).toEqual([]);

  // Both people's marks are in the history.
  await first.goto('/#/records/activity');
  await expect(first.getByText(/sold out/i).first()).toBeVisible();
  await accessible(first, '75-history');
});

test('changes sent just as the browser closes arrive once', async () => {
  test.setTimeout(180_000);
  const { first, other } = await twoDevices();
  await toItems(other);
  await other.context().setOffline(true);
  await setPrice(other, 'Masala dosa', '160');
  await row(other, 'Masala dosa').click();
  await other.getByLabel('Description').fill('Crisp, with potato');
  await button(other, 'Save item').click();
  await expect(sync(other)).toHaveText('Offline, 2 waiting');

  // The server takes them, and the browser is gone before it hears that.
  let taken = () => {};
  const took = new Promise<void>((resolve) => (taken = resolve));
  await other.context().route('**/api/sync', async (route) => {
    await route.fetch();
    taken();
  });
  await other.context().setOffline(false);
  await took;
  await other.context().close();
  // Somebody else changes the price meanwhile. What is sent again must not undo that.
  await setPrice(first, 'Masala dosa', '170');
  await sent(first);

  const second = await openBrowser('second', { offline: true });
  await signIn(second, MANAGER);
  await toItems(second);
  await expect(sync(second)).toHaveText('Offline, 2 waiting');
  await second.context().setOffline(false);
  await sent(second);
  expect(await itemOf(first, 'Masala dosa')).toMatchObject({
    description: 'Crisp, with potato',
    prices: { pricePaise: 17000 },
  });
  expect(await openReasons(first)).toEqual([]);
});

test('an answer that is lost on the way does not save a menu change twice', async () => {
  test.setTimeout(180_000);
  const page = await openBrowser('first');
  await setUp(page, 'menu');
  await addMenu(page);
  const loseAnswer = (path: string) =>
    page.context().route(path, async (route) => {
      await route.fetch();
      await route.abort();
    });
  await toItems(page);
  await loseAnswer('**/api/docks/menu/items');
  await link(page, 'New item').click();
  await page.getByLabel('Name', { exact: true }).fill('Rava idli');
  await page.getByLabel('Category', { exact: true }).selectOption('Tiffin');
  await button(page, 'Veg').click();
  await page.getByRole('link', { name: /^Prices/ }).click();
  await page.getByLabel('Dine-in').fill('60');
  await link(page, 'Done').click();
  await button(page, 'Save item').click();
  await expect(row(page, 'Rava idli')).toHaveCount(1);
  await sent(page);

  await loseAnswer('**/api/docks/menu/items/*');
  await setPrice(page, 'Rava idli', '65');
  await sent(page);
  expect((await itemOf(page, 'Rava idli')).prices?.pricePaise).toBe(6500);
  expect(await openReasons(page)).toEqual([]);
  await toItems(page);
  await expect(row(page, 'Rava idli')).toHaveCount(1);
});

/** The codes that the screen shows for everything that waits on this device. */
const codesOf = (page: Page) =>
  page.evaluate(async () => {
    const { flickerOffline: offline, flickerQr } = window as unknown as WithClient;
    const { createQr } = await flickerQr;
    const waiting = (await offline.records()).filter((r) => r.state === 'waiting');
    const kinds = [...new Set(waiting.map((r) => r.kind))].map((kind) => ({
      kind,
      body: { parse: (b: unknown) => b },
      view: () => ({ title: kind, lines: [] }),
    }));
    return [...(await createQr({ offline, kinds }).send(waiting.map((r) => r.id)))];
  });

test('changes passed on by QR arrive once', async () => {
  test.setTimeout(240_000);
  const first = await openBrowser('first');
  const r = await setUp(first, 'menu');
  await addMenu(first);
  await toItems(first);
  await expect(sync(first)).toHaveText('Synced');
  await first.context().setOffline(true);
  await setPrice(first, 'Masala dosa', '150');
  await toSoldOut(first);
  await button(first, 'Mark out: Medu vada').click();
  await expect(outNow(first)).toContainText('Medu vada');
  await expect(sync(first)).toHaveText('Offline, 2 waiting');

  const film = join(folder, 'film.y4m');
  await filmCodes(film, await codesOf(first));
  const other = await openBrowser('second', { args: cameraArgs(film) });
  await setUpAnother(other, r, 'Counter');
  await signIn(other, MANAGER);
  await other.goto('/#/records/scan');
  const allow = button(other, 'Allow camera');
  const check = heading(other, 'Check before adding');
  await expect(allow.or(check).or(other.getByLabel('Camera', { exact: true }))).toBeVisible();
  if (await allow.isVisible()) await allow.click();
  await expect(check).toBeVisible({ timeout: 60_000 });
  await expect(other.getByText('Changed: Masala dosa')).toBeVisible();
  await expect(other.getByText(/Dine-in: ₹140 to ₹150/).first()).toBeVisible();
  await expect(other.getByText('Sold out: Medu vada')).toBeVisible();
  await accessible(other, '76-check-scanned');
  await button(other, 'Accept').click();
  await expect(heading(other, 'Added 2 records')).toBeVisible();
  await expect.poll(async () => (await itemOf(other, 'Medu vada')).soldOut).toBe(true);
  expect((await itemOf(other, 'Masala dosa')).prices?.pricePaise).toBe(15000);

  // Changed again meanwhile. The first device sends the same records, and nothing is put back.
  await toSoldOut(other);
  await button(other, 'Back in stock: Medu vada').click();
  await expect(outNow(other)).toBeHidden();
  await first.context().setOffline(false);
  await sent(first);
  expect((await itemOf(other, 'Medu vada')).soldOut).toBe(false);
  expect((await itemOf(other, 'Masala dosa')).prices?.pricePaise).toBe(15000);
  expect(await openReasons(other)).toEqual([]);
});
