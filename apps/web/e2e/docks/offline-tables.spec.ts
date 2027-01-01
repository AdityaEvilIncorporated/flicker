import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, expect, test, type BrowserContext, type Page } from '@playwright/test';
import { closeOffline } from '../close-offline';
import { cameraArgs, filmCodes } from '../camera';
import type { WithClient } from '../restaurant';
import {
  accessible,
  button,
  call,
  heading,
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

/** The floor without internet: a waiter and a manager on two devices, against the real server. */

let folder: string;
const open: BrowserContext[] = [];
test.beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'flicker-tables-'));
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

const FLOOR = '/#/d/tables/floor';
const sync = (page: Page) => page.getByRole('status', { name: 'Sync' });
const tile = (page: Page, name: string) =>
  page.locator('li > a, li > button').filter({ has: page.getByText(name, { exact: true }) });

interface Floor {
  tables: { id: string; name: string; sittingId: string | null }[];
  sittings: { sittingId: string; guests: number | null; tables: { name: string }[] }[];
}
const floorOf = async (page: Page) => (await call(page, '/api/docks/tables')) as Floor;
/** Who sits where, as the server has it. */
const parties = async (page: Page) =>
  (await floorOf(page)).sittings
    .map((s) => `${s.tables.map((t) => t.name).join('+')} ${s.guests}`)
    .sort();
const openRecords = async (page: Page) =>
  ((await call(page, '/api/sync/records')) as { records: { kind: string; reason: string }[] })
    .records;

async function toFloor(page: Page) {
  await page.goto(FLOOR);
  await expect(button(page, /^All/)).toBeVisible();
}
async function seat(page: Page, table: string, guests: string) {
  await toFloor(page);
  await tile(page, table).click();
  await button(page, guests).click();
  await expect(page.getByRole('region', { name: `Table ${table}` })).toBeVisible();
}
async function free(page: Page, table: string, answer = 'Mark free') {
  await toFloor(page);
  await tile(page, table).click();
  await link(page, 'Free table').click();
  await button(page, answer).click();
  await expect(button(page, /^All/)).toBeVisible();
  await expect(tile(page, table)).toContainText('Free');
}

/** A device with four parties: T4 owes ₹90. The waiter is signed in and has seen the floor. */
async function waiterWithFloor() {
  const page = await openBrowser('waiter');
  const r = await setUp(page, 'orders,tables');
  await post(page, '/api/docks/tables/tables', {
    id: randomUUID(),
    tables: ['T1', 'T2', 'T3', 'T4', 'T5', 'T6'].map((name) => ({
      id: randomUUID(),
      name,
      sectionId: null,
      seats: 4,
      shape: 'square',
    })),
  });
  await signIn(page, WAITER);
  for (const [table, guests] of [
    ['T1', '2'],
    ['T2', '3'],
    ['T3', '2'],
    ['T4', '4'],
  ] as const) {
    await seat(page, table, guests);
  }
  const fourth = must((await floorOf(page)).tables.find((t) => t.name === 'T4'));
  const orderId = randomUUID();
  await post(page, '/api/docks/orders/orders', {
    id: orderId,
    channel: 'dine_in',
    note: null,
    table: { tableId: fourth.id, sittingId: fourth.sittingId },
    lines: [
      {
        lineId: randomUUID(),
        typed: { name: 'Filter coffee', unitPaise: 9000, taxClass: null },
        amount: { unit: 'piece', count: 1 },
        note: null,
      },
    ],
    totalPaise: 9000,
  });
  for (const stage of ['preparing', 'ready', 'served']) {
    await post(page, `/api/docks/orders/orders/${orderId}/stage`, { stage });
  }
  await toFloor(page);
  await expect(tile(page, 'T4')).toContainText('Bill due');
  await expect(sync(page)).toHaveText('Synced');
  return { page, r, orderId };
}

/** The codes that the waiter's screen shows for everything that waits there. */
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

test('two devices without internet: each shows its own changes, and they arrive once', async () => {
  test.setTimeout(300_000);
  const ready = await waiterWithFloor();
  let waiter = ready.page;
  await waiter.context().setOffline(true);
  await expect(waiter.getByText(/this device’s own changes, and others may have/)).toBeVisible();
  await expect(waiter.getByText(/Last updated at \d\d:\d\d/)).toBeVisible();

  // T1 is freed and seated again, T2 moves to T5, and T3 joins them there.
  await free(waiter, 'T1');
  await expect(tile(waiter, 'T1')).toContainText('Not sent yet');
  await seat(waiter, 'T1', '3');
  await expect(waiter.getByText('Not sent yet. It is only on this device.')).toBeVisible();
  await expect(button(waiter, 'Mark bill due')).toBeDisabled();
  await expect(waiter.getByText(/problems need the internet/)).toBeVisible();
  await accessible(waiter, '60-offline-table');
  await toFloor(waiter);
  await tile(waiter, 'T2').click();
  await waiter.getByText('More for this table').click();
  await link(waiter, 'Move').click();
  await waiter.getByRole('radio', { name: /^T5/ }).check();
  await button(waiter, 'Move to T5').click();
  await expect(heading(waiter, 'Table T5')).toBeVisible();
  await waiter.getByText('More for this table').click();
  await link(waiter, 'Join tables').click();
  await waiter.getByRole('radio', { name: /^T3/ }).check();
  await button(waiter, 'Join T3').click();
  await expect(heading(waiter, 'Table T5 + T3')).toBeVisible();
  await expect(waiter.getByRole('region', { name: 'Table T5 + T3' })).toContainText('5 guests');

  // T4 still owed when the internet went. The waiter says that they paid.
  await toFloor(waiter);
  await tile(waiter, 'T4').click();
  await link(waiter, 'Free table').click();
  await expect(waiter.getByRole('alert')).toContainText('₹90 was not paid when this was last');
  await accessible(waiter, '61-offline-free-owed');
  await button(waiter, 'They paid, mark free').click();
  await expect(tile(waiter, 'T4')).toContainText('Free');
  await expect(tile(waiter, 'T2')).toContainText('Free');
  await expect(sync(waiter)).toHaveText('Offline, 5 waiting');
  await accessible(waiter, '62-offline-floor');

  // Closed and opened again, still without internet: nothing is lost.
  await closeOffline(waiter.context());
  waiter = await openBrowser('waiter', { offline: true });
  await signIn(waiter, WAITER);
  await toFloor(waiter);
  await expect(tile(waiter, 'T5')).toContainText('with T3');
  await expect(tile(waiter, 'T4')).toContainText('Free');
  await expect(sync(waiter)).toHaveText('Offline, 5 waiting');
  await link(waiter, 'Send by QR').click();
  await expect(waiter.getByText('Moved from T2 to T5')).toBeVisible();
  await expect(waiter.getByText('T3 joined T5')).toBeVisible();
  await accessible(waiter, '63-send-by-qr');

  // The manager's device saw the floor as it was. Then it has no internet either, and the same
  // table is freed and seated there too.
  const film = join(folder, 'film.y4m');
  await filmCodes(film, await codesOf(waiter));
  const manager = await openBrowser('manager', { args: cameraArgs(film) });
  await setUpAnother(manager, ready.r, 'Counter');
  await signIn(manager, MANAGER);
  await toFloor(manager);
  await expect(tile(manager, 'T2')).toContainText('3 guests');
  await expect(sync(manager)).toHaveText('Synced');
  await manager.context().setOffline(true);
  await free(manager, 'T1');
  await seat(manager, 'T1', '4');

  // The waiter's changes go over by QR.
  await manager.goto('/#/records/scan');
  const allow = button(manager, 'Allow camera');
  const check = heading(manager, 'Check before adding');
  await expect(allow.or(check).or(manager.getByLabel('Camera', { exact: true }))).toBeVisible();
  if (await allow.isVisible()) await allow.click();
  await expect(check).toBeVisible({ timeout: 60_000 });
  await expect(manager.getByText('Freed T4')).toBeVisible();
  await accessible(manager, '64-check-scanned');
  await button(manager, 'Accept').click();
  await expect(heading(manager, 'Added 5 records')).toBeVisible();

  // The manager's device sends them all first. Then the waiter's sends the same ones again.
  await manager.context().setOffline(false);
  await expect(sync(manager)).not.toContainText('waiting', { timeout: 30_000 });
  // Most likely one party that both let in, so the guests are not counted twice.
  const expected = ['T1 4', 'T4 4', 'T5+T3 5'];
  await expect.poll(() => parties(manager)).toEqual(expected);
  const toCheck = ['tables.sitting.free unpaid', 'tables.sitting.seat table_taken'];
  const open = async () =>
    (await openRecords(manager)).map(({ kind, reason }) => `${kind} ${reason}`).sort();
  expect(await open()).toEqual(toCheck);
  const before = await floorOf(manager);
  await waiter.context().setOffline(false);
  await expect(sync(waiter)).not.toContainText('waiting', { timeout: 30_000 });
  expect(await parties(manager)).toEqual(expected);
  expect(await open()).toEqual(toCheck);
  expect((await floorOf(manager)).sittings.map((s) => s.sittingId).sort()).toEqual(
    before.sittings.map((s) => s.sittingId).sort(),
  );

  // Both see the conflict, and that T4 could not be freed.
  await signIn(waiter, WAITER);
  for (const page of [waiter, manager]) {
    await toFloor(page);
    await expect(tile(page, 'T1')).toContainText('Check', { timeout: 60_000 });
    await expect(tile(page, 'T4')).toContainText('Bill due');
    await expect(tile(page, 'T4')).toContainText('Check');
    await expect(page.getByText('Not sent yet')).toHaveCount(0);
  }
  await accessible(waiter, '65-floor-conflict');
  await tile(waiter, 'T1').click();
  await expect(waiter.getByText(/Someone else seated this table too/)).toBeVisible();
  await accessible(waiter, '66-table-conflict');
  await toFloor(waiter);
  await tile(waiter, 'T4').click();
  await expect(waiter.getByText(/Freeing the table was not saved: Something is not/)).toBeVisible();
  await accessible(waiter, '67-table-held');

  // The manager looks. Accepting does not get round the bill. Once it is paid, it does.
  await manager.goto('/#/records/review');
  const held = manager.getByRole('article', { name: 'Freed T4' });
  await expect(held).toContainText('Something is not paid');
  await accessible(manager, '68-to-check');
  await held.getByRole('button', { name: 'Accept' }).click();
  await expect(manager.getByText('It is still held.')).toBeVisible();
  expect(await parties(manager)).toEqual(expected);
  const [order] = await listed(manager);
  expect(order?.orderId).toBe(ready.orderId);
  await post(manager, `/api/docks/orders/orders/${ready.orderId}/paid`, { totalPaise: 9000 });
  await held.getByRole('button', { name: 'Accept' }).click();
  await expect.poll(() => parties(manager)).toEqual(['T1 4', 'T5+T3 5']);
  await button(manager, 'Mark as checked').click();
  await expect(heading(manager, 'Nothing to check')).toBeVisible();
  await toFloor(manager);
  await expect(tile(manager, 'T4')).toContainText('Free');
  await expect(tile(manager, 'T1')).not.toContainText('Check');
});

test('an answer that is lost on the way does not seat or free anyone twice', async () => {
  test.setTimeout(180_000);
  const { page } = await waiterWithFloor();
  const loseAnswer = async (path: string) => {
    await page.context().route(path, async (route) => {
      await route.fetch();
      await route.abort();
    });
  };
  // The server seated them, and the device never heard. It sends the same record again.
  await loseAnswer('**/api/docks/tables/sittings');
  await seat(page, 'T6', '2');
  await expect(sync(page)).toHaveText('Synced', { timeout: 30_000 });
  expect(await parties(page)).toEqual(['T1 2', 'T2 3', 'T3 2', 'T4 4', 'T6 2']);

  await loseAnswer('**/api/docks/tables/sittings/*/free');
  await free(page, 'T6');
  await expect(sync(page)).toHaveText('Synced', { timeout: 30_000 });
  expect(await parties(page)).toEqual(['T1 2', 'T2 3', 'T3 2', 'T4 4']);
  expect(await openRecords(page)).toEqual([]);
});

test('accepting a late "free" does not send away who was seated there since', async () => {
  test.setTimeout(180_000);
  const { page, orderId } = await waiterWithFloor();
  await page.context().setOffline(true);
  await expect(page.getByText(/others may have/)).toBeVisible();
  await free(page, 'T4', 'They paid, mark free');
  await seat(page, 'T4', '2');
  await page.context().setOffline(false);
  await expect(sync(page)).not.toContainText('waiting', { timeout: 30_000 });
  // The bill was still open: the table stayed, and the new guests are one party with it, to check.
  await expect
    .poll(async () => (await openRecords(page)).map((r) => r.reason).sort())
    .toEqual(['table_taken', 'unpaid']);
  await signIn(page, MANAGER);
  await post(page, `/api/docks/orders/orders/${orderId}/paid`, { totalPaise: 9000 });
  await page.goto('/#/records/review');
  const held = page.getByRole('article', { name: 'Freed T4' });
  await held.getByRole('button', { name: 'Accept' }).click();
  await expect(page.getByText(/still held. Others were seated there/)).toBeVisible();
  await accessible(page, '69-others-seated');
  expect(await parties(page)).toContain('T4 4');

  // They leave, and the floor frees the table. Then nothing is left to do for the record.
  await toFloor(page);
  await expect(tile(page, 'T4')).toContainText('Check');
  await free(page, 'T4');
  await page.goto('/#/records/review');
  await held.getByRole('button', { name: 'Accept' }).click();
  await expect(held).toBeHidden();
  expect(await parties(page)).toEqual(['T1 2', 'T2 3', 'T3 2']);
});
