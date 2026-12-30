import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, expect, test, type BrowserContext, type Page } from '@playwright/test';
import { cameraArgs, filmCodes } from '../camera';
import type { WithClient } from '../restaurant';
import {
  accessible,
  add,
  addMenu,
  button,
  call,
  heading,
  KITCHEN,
  link,
  listed,
  MANAGER,
  must,
  post,
  setUp,
  setUpAnother,
  signIn,
  WAITER,
} from './till';

/** A waiter's phone and the kitchen's tablet, with and without internet, against the real server. */

let folder: string;
const open: BrowserContext[] = [];
test.beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'flicker-kitchen-'));
});
test.afterEach(async () => {
  for (const context of open.splice(0)) await context.close();
  await rm(folder, { recursive: true, force: true });
});

const PHONE = { width: 390, height: 844 };
const TABLET = { width: 1024, height: 768 };
async function openBrowser(
  name: string,
  viewport: typeof PHONE,
  { offline = false, args = [] as string[] } = {},
) {
  const context = await chromium.launchPersistentContext(join(folder, name), {
    baseURL: 'http://localhost:4173',
    viewport,
    offline,
    args,
  });
  open.push(context);
  context.setDefaultTimeout(20_000);
  const page = context.pages()[0] ?? (await context.newPage());
  await page.goto('/');
  if (!offline) await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined));
  return page;
}

const BOARD = '/#/d/kitchen/board';
const PAD = '/#/d/orders/pad';
const sync = (page: Page) => page.getByRole('status', { name: 'Sync' });
const card = (page: Page, name: RegExp) =>
  page.getByRole('list', { name: 'Tickets' }).getByRole('listitem', { name });
const step = (page: Page, name: RegExp, word: string) =>
  card(page, name).getByRole('button', { name: new RegExp(`^${word}: `) });

interface Board {
  tickets: {
    label: string;
    mark: string;
    items: { name: string; state: string; stationName: string }[];
  }[];
}
/** What the server's kitchen has open. */
const onServer = async (page: Page) =>
  ((await call(page, '/api/docks/kitchen/board')) as Board).tickets
    .map((t) => `${t.label} ${t.mark}: ${t.items.map((i) => `${i.name} ${i.state}`).join(', ')}`)
    .sort();
/**
 * What is to be made, by item: whether an added one has a ticket of its own, and whether a cancelled one
 * ever had any, depends on what was heard first.
 */
const itemsOnServer = async (page: Page) =>
  ((await call(page, '/api/docks/kitchen/board')) as Board).tickets
    .flatMap((t) => t.items.map((i) => `${t.label} ${i.name} ${i.state}`))
    .filter((item) => !item.endsWith(' cancelled'))
    .sort();
const openRecords = async (page: Page) =>
  ((await call(page, '/api/sync/records')) as { records: { kind: string; reason: string }[] })
    .records;

/** The codes that the screen shows for everything that waits on this device. */
const codesOf = (page: Page, prefix = '') =>
  page.evaluate(async (wanted) => {
    const { flickerOffline: offline, flickerQr } = window as unknown as WithClient;
    const { createQr } = await flickerQr;
    const waiting = (await offline.records()).filter(
      (r) => r.state === 'waiting' && r.kind.startsWith(wanted),
    );
    const kinds = [...new Set(waiting.map((r) => r.kind))].map((kind) => ({
      kind,
      body: { parse: (b: unknown) => b },
      view: () => ({ title: kind, lines: [] }),
    }));
    return [...(await createQr({ offline, kinds }).send(waiting.map((r) => r.id)))];
  }, prefix);

async function pin(page: Page, digits: string) {
  for (const digit of digits) await button(page, digit).click();
  await button(page, /^(Unlock|Done|OK|Enter|Confirm|Approve)$/).click();
}

/** Scans what the pretend camera sees, and accepts it. */
async function scan(
  page: Page,
  texts: readonly string[],
  shot: string,
  manager?: { readonly name: string; readonly pin: string },
) {
  await page.goto('/#/records/scan');
  const allow = button(page, 'Allow camera');
  const check = heading(page, 'Check before adding');
  await expect(allow.or(check).or(page.getByLabel('Camera', { exact: true }))).toBeVisible();
  if (await allow.isVisible()) await allow.click();
  await expect(check).toBeVisible({ timeout: 60_000 });
  for (const text of texts) await expect(page.getByText(text)).toBeVisible();
  await accessible(page, shot);
  await button(page, 'Accept').click();
  if (manager) {
    const ask = page.getByRole('dialog', { name: /PIN/ });
    await ask.getByRole('button', { name: manager.name }).click();
    await pin(page, manager.pin);
  }
  await expect(heading(page, /^Added \d/)).toBeVisible();
}

/** A waiter who has seen the menu, so that it is there without internet. */
async function readyPad(page: Page) {
  const kept = Promise.all(
    ['channel=parcel', '/orders?open=true'].map((part) =>
      page.waitForResponse((r) => r.url().includes(part)),
    ),
  );
  await signIn(page, WAITER);
  await page.goto(PAD);
  await kept;
  await expect(page.getByRole('list', { name: 'Items' })).toBeVisible();
  await expect(sync(page)).toHaveText('Synced');
}

/** Sends what was picked, and says which token it got. */
async function sendIt(page: Page) {
  await button(page, /Review order/).click();
  await button(page, 'Send order').click();
  await expect(heading(page, 'Order taken')).toBeVisible();
  return must(/[A-Z]+-\d+/.exec(await page.getByText(/^Token/).innerText())?.[0]);
}
const toOrder = async (page: Page, token: string) => {
  await page.goto('/#/d/orders/open');
  await page
    .getByRole('list', { name: 'Orders' })
    .getByRole('link', { name: new RegExp(token) })
    .click();
  await expect(heading(page, new RegExp(token))).toBeVisible();
};

/** A restaurant whose drinks go to the bar, and food is made before it is paid. */
async function restaurant(page: Page) {
  const r = await setUp(page, 'menu,orders,kitchen');
  await addMenu(page);
  await page.evaluate(
    async ([id]) => {
      await fetch('/api/settings/orders', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', 'x-record-id': id },
        body: JSON.stringify({ kitchenAfterPayment: false }),
      });
    },
    [randomUUID()] as const,
  );
  const bar = randomUUID();
  await post(page, '/api/docks/kitchen/stations', {
    id: bar,
    name: 'Bar',
    targetMinutes: 5,
    screen: true,
    slip: false,
    spoken: false,
  });
  const { categories } = (await call(page, '/api/docks/kitchen/routing')) as {
    categories: { id: string; name: string }[];
  };
  const drinks = must(categories.find((c) => c.name === 'Drinks')).id;
  const status = await page.evaluate(
    async ([body, id]) =>
      (
        await fetch('/api/docks/kitchen/routing', {
          method: 'PUT',
          headers: { 'content-type': 'application/json', 'x-record-id': id },
          body,
        })
      ).status,
    [
      JSON.stringify({ routes: [{ kind: 'category', targetId: drinks, stationId: bar }] }),
      randomUUID(),
    ] as const,
  );
  expect(status).toBe(200);
  return r;
}

test('with internet: a waiter orders, adds and cancels, and the kitchen sees each change', async () => {
  test.setTimeout(180_000);
  const waiter = await openBrowser('waiter', PHONE);
  const r = await restaurant(waiter);
  const cook = await openBrowser('cook', TABLET);
  await setUpAnother(cook, r, 'Kitchen tablet');
  await signIn(cook, KITCHEN);
  await expect(heading(cook, 'Kitchen (0)')).toBeVisible();

  await readyPad(waiter);
  await add(waiter, 'Masala dosa');
  await add(waiter, 'Filter coffee');
  const token = await sendIt(waiter);
  const name = new RegExp(`^${token}`);
  await expect(card(cook, name)).toHaveCount(2);
  await expect(card(cook, name).filter({ hasText: 'Bar' })).toContainText('Filter coffee');

  await toOrder(waiter, token);
  await button(waiter, 'Add items').click();
  await add(waiter, 'Medu vada');
  await button(waiter, /Review order/).click();
  await button(waiter, 'Add to order').click();
  await expect(card(cook, name).filter({ hasText: 'Added' })).toContainText('Medu vada');

  // Cancelling needs a manager's PIN, which the order screens' own test enters.
  const order = must((await listed(waiter)).find((o) => o.token === token)) as unknown as {
    orderId: string;
    lines: { lineId: string; name: string; linePaise: number }[];
  };
  await signIn(waiter, MANAGER);
  const vada = must(order.lines.find((l) => l.name === 'Medu vada'));
  await post(waiter, `/api/docks/orders/orders/${order.orderId}/lines/${vada.lineId}/cancel`, {
    reason: 'Guest left',
  });
  const stop = card(cook, name).filter({ hasText: 'Stop making these' });
  await expect(stop).toContainText('Guest left');
  await expect(stop).toContainText('Medu vada');
  await button(cook, 'Seen').click();
  await expect(stop).toBeHidden();
  await expect(card(cook, name)).toHaveCount(2);
});

test('without internet: orders come by QR, and what the cook taps arrives once', async () => {
  test.setTimeout(300_000);
  const waiter = await openBrowser('waiter', PHONE);
  const r = await restaurant(waiter);
  // Known on this phone, so that their PIN works here without internet.
  await signIn(waiter, MANAGER);
  await readyPad(waiter);
  await add(waiter, 'Medu vada');
  const early = await sendIt(waiter);
  await waiter.goto('/#/d/orders/open');
  await expect(sync(waiter)).toHaveText('Synced');

  // The waiter's phone takes one more order, adds to it and cancels an item.
  await waiter.context().setOffline(true);
  await waiter.goto(PAD);
  await add(waiter, 'Masala dosa');
  await add(waiter, 'Filter coffee');
  const late = await sendIt(waiter);
  await toOrder(waiter, late);
  await button(waiter, 'Add items').click();
  await add(waiter, 'Medu vada');
  await button(waiter, /Review order/).click();
  await button(waiter, 'Add to order').click();
  await expect(sync(waiter)).toHaveText('Offline, 2 waiting');
  await toOrder(waiter, late);
  await link(waiter, 'Cancel Filter coffee').click();
  await waiter.getByLabel('Manager', { exact: true }).selectOption({ label: MANAGER.name });
  await pin(waiter, MANAGER.pin);
  await expect(waiter.getByText('Cancelled: Guest changed their mind')).toBeVisible();
  await expect(sync(waiter)).toHaveText('Offline, 3 waiting');

  // The kitchen saw the first order before the internet went.
  const film = join(folder, 'orders.y4m');
  await filmCodes(film, await codesOf(waiter));
  let cook = await openBrowser('cook', TABLET, { args: cameraArgs(film) });
  await setUpAnother(cook, r, 'Kitchen tablet');
  await signIn(cook, MANAGER);
  await signIn(cook, KITCHEN);
  await expect(card(cook, new RegExp(`^${early}`))).toBeVisible();
  await expect(sync(cook)).toHaveText('Synced');
  await cook.context().setOffline(true);
  await expect(cook.getByText(/New orders do not arrive by themselves/)).toBeVisible();
  await step(cook, new RegExp(`^${early}`), 'Start').click();
  await expect(card(cook, new RegExp(`^${early}`))).toContainText('Cooking');
  await expect(card(cook, new RegExp(`^${early}`))).toContainText('Not sent yet');
  await accessible(cook, '70-kitchen-offline');

  await link(cook, 'Scan an order').click();
  await scan(cook, [`Added to ${late}`, 'Item cancelled'], '71-kitchen-check-order', MANAGER);
  await cook.goto(BOARD);
  const name = new RegExp(`^${late}`);
  await expect(card(cook, name)).toHaveCount(3);
  // The bar is told to stop, and has nothing else to make.
  const stop = card(cook, name).filter({ hasText: 'Stop making these' });
  await expect(stop).toContainText('Filter coffee');
  await expect(stop).toContainText('Guest changed their mind');
  await expect(card(cook, name).filter({ hasText: 'Bar' })).toHaveCount(1);
  await expect(card(cook, name).filter({ hasText: 'Added' })).toContainText('Medu vada');
  await expect(heading(cook, 'Kitchen (4)')).toBeVisible();
  await expect(card(cook, name).first()).toContainText('It may not be paid yet');
  await accessible(cook, '72-kitchen-order-by-qr');
  await stop.getByRole('button', { name: 'Seen' }).click();
  await expect(card(cook, name)).toHaveCount(2);
  const dosa = card(cook, name).filter({ hasText: 'Masala dosa' });
  await dosa.getByRole('button', { name: /^Start: / }).click();
  await dosa.getByRole('button', { name: /^Ready: / }).click();
  await expect(dosa.getByRole('button', { name: /^Served: / })).toBeVisible();

  // Closed and opened again without internet: nothing is lost.
  const passed = await codesOf(cook, 'kitchen.');
  await cook.context().close();
  cook = await openBrowser('cook', TABLET, { offline: true });
  await signIn(cook, KITCHEN);
  await cook.goto(BOARD);
  await expect(card(cook, name)).toHaveCount(2);
  await expect(card(cook, name).filter({ hasText: 'Masala dosa' })).toContainText('Ready');
  await expect(card(cook, new RegExp(`^${early}`))).toContainText('Cooking');
  await expect(sync(cook)).toHaveText('Offline, 6 waiting');

  // "Ready" goes back to the waiter by QR, and their phone sends it all first.
  const back = join(folder, 'ready.y4m');
  await filmCodes(back, passed);
  await waiter.context().close();
  const phone = await openBrowser('waiter', PHONE, { offline: true, args: cameraArgs(back) });
  await signIn(phone, WAITER);
  await scan(phone, [`Ready: ${late}`], '73-waiter-check-ready');
  await phone.goto(BOARD);
  await expect(card(phone, name).filter({ hasText: 'Masala dosa' })).toContainText('Ready');
  await phone.context().setOffline(false);
  await expect(sync(phone)).not.toContainText('waiting', { timeout: 30_000 });
  // The PIN was only checked by the phone. The server hears of it now.
  await signIn(phone, WAITER);
  const expected = [
    `${early} Medu vada preparing`,
    `${late} Masala dosa ready`,
    `${late} Medu vada new`,
  ].sort();
  await expect.poll(() => itemsOnServer(phone)).toEqual(expected);
  const readyOnce = await events(phone, late);

  // The tablet sends the same ones again. Nothing happens twice.
  await cook.context().setOffline(false);
  await expect(sync(cook)).not.toContainText('waiting', { timeout: 30_000 });
  expect(await itemsOnServer(phone)).toEqual(expected);
  expect(await events(phone, late)).toEqual(readyOnce);
  expect(await openRecords(phone)).toEqual([]);
  const saved = must((await listed(phone)).find((o) => o.token === late)) as unknown as {
    lines: { name: string; cancelled: { reason: string } | null }[];
  };
  expect(saved.lines.map((l) => [l.name, l.cancelled?.reason ?? null])).toEqual([
    ['Masala dosa', null],
    ['Filter coffee', 'Guest changed their mind'],
    ['Medu vada', null],
  ]);
  await signIn(cook, KITCHEN);
  await cook.goto(BOARD);
  await expect(heading(cook, /^Kitchen \(\d\)/)).toBeVisible();
  await expect(cook.getByText('Not sent yet')).toHaveCount(0);
  await expect(cook.getByText('No number yet')).toHaveCount(0);
  await expect(card(cook, name).filter({ hasText: 'Masala dosa' })).toContainText('Ready');
  await accessible(cook, '74-kitchen-synced');
});

test('a tap whose answer is lost on the way counts once', async () => {
  test.setTimeout(150_000);
  const page = await openBrowser('cook', TABLET);
  await setUp(page, 'kitchen');
  await signIn(page, KITCHEN);
  await page.goto(BOARD);
  const loseAnswer = (path: string) =>
    page.context().route(path, async (route) => {
      await route.fetch();
      await route.abort();
    });
  await loseAnswer('**/api/docks/kitchen/tickets');
  await link(page, 'New ticket').click();
  await page.getByLabel('Table or name').fill('T4');
  await page.getByLabel('Item', { exact: true }).fill('Idli');
  await button(page, 'Send to kitchen').click();
  await expect(card(page, /^T4/)).toBeVisible();
  await expect(sync(page)).toHaveText('Synced', { timeout: 30_000 });
  expect(await onServer(page)).toEqual(['T4 new: Idli new']);

  await loseAnswer('**/api/docks/kitchen/items/move');
  await step(page, /^T4/, 'Start').click();
  await expect(sync(page)).toHaveText('Synced', { timeout: 30_000 });
  await step(page, /^T4/, 'Ready').click();
  await expect(sync(page)).toHaveText('Synced', { timeout: 30_000 });
  await expect.poll(() => onServer(page)).toEqual(['T4 new: Idli ready']);
  expect(await openRecords(page)).toEqual([]);
});

/** How often the order was moved on, from what the server's kitchen shows of it. */
async function events(page: Page, token: string) {
  const { orderId } = must((await listed(page)).find((o) => o.token === token));
  const { tickets } = (await call(page, `/api/docks/kitchen/orders/${orderId}`)) as {
    tickets: { mark: string; items: { lineId: string; state: string; readyAt: string | null }[] }[];
  };
  return tickets.map((t) => ({ mark: t.mark, items: t.items }));
}
