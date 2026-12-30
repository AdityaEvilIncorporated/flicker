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
  CASHIER,
  heading,
  listed,
  MANAGER,
  must,
  post,
  setUp,
  setUpAnother,
  signIn,
  WAITER,
} from './till';

/** A waiter and a cashier on two devices, both without internet, against the real server. */

let folder: string;
const open: BrowserContext[] = [];
test.beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'flicker-orders-two-'));
});
test.afterEach(async () => {
  for (const context of open.splice(0)) await context.close();
  await rm(folder, { recursive: true, force: true });
});

async function openBrowser(name: string, args: string[] = []) {
  const context = await chromium.launchPersistentContext(join(folder, name), {
    baseURL: 'http://localhost:4173',
    viewport: { width: 390, height: 844 },
    args,
  });
  open.push(context);
  context.setDefaultTimeout(20_000);
  const page = context.pages()[0] ?? (await context.newPage());
  await page.goto('/');
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined));
  return page;
}

const sync = (page: Page) => page.getByRole('status', { name: 'Sync' });
const openRecords = async (page: Page) =>
  ((await call(page, '/api/sync/records')) as { records: { kind: string; reason: string }[] })
    .records;

/** Signs in and waits for what the pad keeps for later. */
async function readyPad(page: Page, who: typeof WAITER) {
  const kept = Promise.all(
    ['channel=parcel', '/orders?open=true'].map((part) =>
      page.waitForResponse((r) => r.url().includes(part)),
    ),
  );
  await signIn(page, who);
  await pad(page);
  await kept;
  await expect(page.getByRole('list', { name: 'Items' })).toBeVisible();
  await expect(sync(page)).toHaveText('Synced');
}
async function pad(page: Page) {
  await page.goto('/#/d/orders/pad');
  await expect(heading(page, 'Counter')).toBeVisible();
}
/** Sends what was picked, and says which token it got. */
async function sendIt(page: Page) {
  await button(page, /Review order/).click();
  await button(page, 'Send order').click();
  await expect(heading(page, 'Order taken')).toBeVisible();
  return must(/[A-Z]+-\d+/.exec(await page.getByText(/^Token/).innerText())?.[0]);
}
async function pin(page: Page, digits: string) {
  for (const digit of digits) await button(page, digit).click();
  await button(page, /^(Unlock|Done|OK|Enter|Confirm|Approve)$/).click();
}
const toOrder = async (page: Page, token: string) => {
  await page.goto('/#/d/orders/open');
  await page
    .getByRole('list', { name: 'Orders' })
    .getByRole('link', { name: new RegExp(token) })
    .click();
  await expect(heading(page, new RegExp(token))).toBeVisible();
};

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

test('orders passed by QR arrive once, and a cancel or a typed price needs a manager', async () => {
  test.setTimeout(240_000);
  const waiter = await openBrowser('waiter');
  const r = await setUp(waiter, 'menu,orders');
  await addMenu(waiter);
  // Food is made before it is paid, so that cancelling needs a manager.
  await waiter.evaluate(
    async ([id]) => {
      await fetch('/api/settings/orders', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', 'x-record-id': id },
        body: JSON.stringify({ kitchenAfterPayment: false }),
      });
    },
    [randomUUID()] as const,
  );
  await readyPad(waiter, MANAGER);
  await readyPad(waiter, WAITER);
  // One order is on the server already.
  await add(waiter, 'Medu vada');
  await add(waiter, 'Filter coffee');
  const early = await sendIt(waiter);
  await toOrder(waiter, early);
  await expect(sync(waiter)).toHaveText('Synced');

  await waiter.context().setOffline(true);
  await pad(waiter);
  await expect(waiter.getByText('Orders are saved on this device')).toBeVisible();
  await add(waiter, 'Masala dosa');
  const first = await sendIt(waiter);

  // The guest does not want the coffee: a manager enters their PIN on the waiter's device.
  await toOrder(waiter, early);
  await waiter.getByRole('link', { name: 'Cancel Filter coffee' }).click();
  await expect(heading(waiter, 'Cancel item')).toBeVisible();
  await expect(waiter.getByText('Items that others added since are not cancelled')).toBeVisible();
  await waiter.getByLabel('Manager', { exact: true }).selectOption({ label: MANAGER.name });
  await accessible(waiter, '55-offline-cancel');
  await pin(waiter, '1111');
  await expect(waiter.getByText('Wrong PIN. Try again.')).toBeVisible();
  await pin(waiter, MANAGER.pin);
  await expect(heading(waiter, new RegExp(early))).toBeVisible();
  await expect(waiter.getByText('Cancelled: Guest changed their mind')).toBeVisible();
  await expect(waiter.getByText('Not sent yet').first()).toBeVisible();
  await accessible(waiter, '56-offline-cancelled');

  // A manager sells something that is not on the menu, at their own price.
  await signIn(waiter, MANAGER);
  await pad(waiter);
  await button(waiter, 'Add something not on the menu').click();
  const typed = waiter.getByRole('dialog', { name: 'Not on the menu' });
  await typed.getByLabel('Item').fill('Plum cake');
  await typed.getByLabel(/Price/).fill('250');
  await typed.getByRole('button', { name: 'Add item' }).click();
  const second = await sendIt(waiter);
  await expect(sync(waiter)).toHaveText('Offline, 3 waiting');

  // The cashier's device is set up meanwhile, then it has no internet either.
  const film = join(folder, 'film.y4m');
  await filmCodes(film, await codesOf(waiter));
  const cashier = await openBrowser('cashier', cameraArgs(film));
  await setUpAnother(cashier, r, 'Counter');
  await readyPad(cashier, MANAGER);
  await readyPad(cashier, CASHIER);
  await cashier.context().setOffline(true);
  await expect(cashier.getByText('Orders are saved on this device')).toBeVisible();
  await add(cashier, 'Medu vada');
  const own = await sendIt(cashier);
  // Each device has its own letter, so no token is given twice.
  expect(new Set([early, first, second, own]).size).toBe(4);
  expect(own.split('-')[0]).not.toBe(first.split('-')[0]);

  await cashier.goto('/#/records/scan');
  const allow = button(cashier, 'Allow camera');
  const check = heading(cashier, 'Check before adding');
  await expect(allow.or(check).or(cashier.getByLabel('Camera', { exact: true }))).toBeVisible();
  if (await allow.isVisible()) await allow.click();
  await expect(check).toBeVisible({ timeout: 60_000 });
  await expect(cashier.getByText('2 changes need a manager’s PIN')).toBeVisible();
  await expect(cashier.getByText('Typed price: Plum cake ₹250')).toBeVisible();
  await expect(
    cashier.getByText(new RegExp(`Cancel ₹45: .*${early}: 1× Filter coffee`)),
  ).toBeVisible();
  await accessible(cashier, '57-orders-scanned');
  await button(cashier, 'Accept').click();
  const ask = cashier.getByRole('dialog', { name: /PIN/ });
  await ask.getByRole('button', { name: MANAGER.name }).click();
  await pin(cashier, MANAGER.pin);
  await expect(heading(cashier, 'Added 3 records')).toBeVisible();
  await cashier.goto('/#/d/orders/open');
  for (const token of [first, second, own]) {
    await expect(cashier.getByRole('link', { name: new RegExp(token) })).toBeVisible();
  }

  // The cashier's device sends them. Then the waiter's sends the same ones again.
  const saved = async () =>
    (await listed(cashier))
      .map((o) => `${o.token} ${o.totalPaise} ${o.lines.map((l) => l.name).join('+')}`)
      .sort();
  const expected = [
    `${early} 7500 Medu vada+Filter coffee`,
    `${first} 14000 Masala dosa`,
    `${second} 25000 Plum cake`,
    `${own} 7500 Medu vada`,
  ].sort();
  for (const page of [cashier, waiter]) {
    await page.context().setOffline(false);
    await expect(sync(page)).not.toContainText('waiting', { timeout: 30_000 });
    expect(await saved()).toEqual(expected);
    expect(await openRecords(cashier)).toEqual([]);
  }
  const people = new Map((await listed(cashier)).map((o) => [o.token, o.staffId]));
  expect([first, second, own].map((t) => people.get(t))).toEqual([
    WAITER.id,
    MANAGER.id,
    CASHIER.id,
  ]);
});
