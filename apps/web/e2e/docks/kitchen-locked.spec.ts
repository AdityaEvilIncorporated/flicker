import { randomUUID } from 'node:crypto';
import { expect, test, type Browser, type Page } from '@playwright/test';
import {
  accessible,
  button,
  call,
  heading,
  KITCHEN,
  link,
  lookUp,
  MANAGER,
  nav,
  OWNER,
  post,
  setUp,
  signIn,
  WAITER,
} from './till';

/** A kitchen screen that locks and stays readable, against the real server (T-072). */

const card = (page: Page, name: RegExp) =>
  page.getByRole('list', { name: 'Tickets' }).getByRole('listitem', { name });
const sheet = (page: Page) => page.getByRole('dialog', { name: 'Enter your PIN' });
const tones = (page: Page) =>
  page.evaluate(() => Number(document.documentElement.dataset['tones'] ?? 0));

async function pin(page: Page, who: typeof OWNER) {
  for (const digit of who.pin) {
    await sheet(page).getByRole('button', { name: digit, exact: true }).click();
  }
  await sheet(page).getByRole('button', { name: 'Unlock', exact: true }).click();
}

const ticket = (page: Page, table: string, name: string) =>
  post(page, '/api/docks/kitchen/tickets', {
    id: randomUUID(),
    to: { label: table },
    note: null,
    lines: [
      {
        lineId: randomUUID(),
        name,
        amount: { unit: 'piece', count: 2 },
        note: 'Less oil',
        stationId: null,
        course: null,
        hold: false,
      },
    ],
  });

const status = (page: Page, path: string, body?: object) =>
  page.evaluate(
    async ([to, json, id]) =>
      (
        await fetch(to, {
          method: json ? 'POST' : 'GET',
          headers: { 'content-type': 'application/json', 'x-record-id': id },
          ...(json ? { body: json } : {}),
        })
      ).status,
    [path, body ? JSON.stringify(body) : '', randomUUID()] as const,
  );

type Restaurant = Awaited<ReturnType<typeof setUp>>;

/** Another browser beside the kitchen tablet, on which the owner has just signed in. */
async function kitchen(page: Page, browser: Browser) {
  // Counts the notes played, which a test cannot hear.
  await page.addInitScript(() => {
    const create = AudioContext.prototype.createOscillator;
    AudioContext.prototype.createOscillator = function (this: AudioContext) {
      const { dataset } = document.documentElement;
      dataset['tones'] = String(Number(dataset['tones'] ?? 0) + 1);
      return create.call(this);
    };
  });
  await page.setViewportSize({ width: 1024, height: 768 });
  const r = await setUp(page, 'kitchen');
  const { device } = (await call(page, '/api/device')) as { device: { id: string } };
  const away = await (await browser.newContext()).newPage();
  return { deviceId: device.id, r, away };
}

/** Another device of the same restaurant, with this person signed in on it. */
async function second(page: Page, r: Restaurant, who: typeof OWNER) {
  await page.setExtraHTTPHeaders({
    'cf-connecting-ip': `203.0.113.${Math.ceil(Math.random() * 250)}`,
  });
  await page.goto('/');
  await expect(heading(page, 'Sign in')).toBeVisible();
  await post(page, '/api/auth/email-otp/send', { email: r.email });
  let otp: string | null = null;
  await expect.poll(async () => (otp = await lookUp(`/otp?email=${r.email}`))).toBeTruthy();
  await post(page, '/api/auth/email-otp/verify', { email: r.email, otp });
  await post(page, '/api/auth/select-tenant', { tenantId: r.tenantId });
  await post(page, '/api/devices', { id: randomUUID(), name: 'Office', outletId: r.outletId });
  await signIn(page, who);
}

async function patch(page: Page, path: string, body: object) {
  const done = await page.evaluate(
    async ([to, json, id]) =>
      (
        await fetch(to, {
          method: 'PATCH',
          headers: { 'content-type': 'application/json', 'x-record-id': id },
          body: json,
        })
      ).status,
    [path, JSON.stringify(body), randomUUID()] as const,
  );
  expect(done, path).toBe(200);
}

test('the tablet locks by itself, and the cook goes on reading, hearing and working', async ({
  page,
  browser,
}) => {
  test.setTimeout(180_000);
  await page.clock.install();
  const { deviceId, r, away } = await kitchen(page, browser);
  await second(away, r, MANAGER);

  // The owner marks the device in Settings.
  await nav(page, 'Settings');
  await link(page, 'Devices').click();
  await page.getByRole('list', { name: 'Devices' }).getByRole('button', { name: /^Till/ }).click();
  const mark = page.getByRole('checkbox', { name: 'Kitchen screen' });
  await expect(mark).not.toBeChecked();
  await mark.check();
  await accessible(page, 'T-072-mark');
  await button(page, 'Save').click();
  await expect(page.getByText('Saved', { exact: true })).toBeVisible();

  await signIn(page, KITCHEN);
  await expect(heading(page, 'Kitchen (0)')).toBeVisible();
  await ticket(away, 'T4', 'Masala dosa');
  await expect(card(page, /^T4/)).toBeVisible();
  await expect.poll(() => tones(page)).toBe(2);

  // Nobody touches it for longer than the lock time.
  await page.clock.fastForward('05:30');
  await expect(button(page, 'Unlock')).toBeVisible();
  await expect(card(page, /^T4/)).toContainText('Masala dosa');
  await expect(card(page, /^T4/)).toContainText('Less oil');
  await expect(page.getByRole('navigation')).toHaveCount(0);
  for (const name of ['New ticket', 'Done', 'Stations'])
    await expect(link(page, name)).toHaveCount(0);
  await accessible(page, 'T-072-locked');

  // It sounds for a new one, and only once.
  await ticket(away, 'T5', 'Idli vada');
  await expect(card(page, /^T5/)).toBeVisible();
  await expect.poll(() => tones(page)).toBe(4);

  // The server gives this browser the tickets and nothing else.
  expect(await status(page, '/api/locked/docks/kitchen/board')).toBe(200);
  for (const path of [
    '/api/staff-session',
    '/api/docks/kitchen/board',
    '/api/docks/kitchen/done',
    '/api/docks/switches',
    '/api/staff',
    '/api/devices',
    '/api/activity',
    '/api/live',
  ]) {
    expect(await status(page, path), path).toBe(401);
  }
  expect(await status(page, '/api/customers/search', { text: 'a' })).toBe(401);
  const board = JSON.stringify(await call(page, '/api/locked/docks/kitchen/board'));
  expect(board).not.toMatch(/paise|price|phone|customer/i);

  // A tap that changes something asks for the PIN, and then does it.
  await button(page, /^Start: T4/).click();
  await expect(sheet(page)).toContainText('Asha');
  await accessible(page, 'T-072-pin');
  expect(await status(page, '/api/docks/kitchen/items/move', { to: 'ready', items: [] })).toBe(401);
  await pin(page, KITCHEN);
  await expect(card(page, /^T4/)).toContainText('Cooking');
  await expect(card(page, /^T5/)).not.toContainText('Cooking');
  await expect(page.getByRole('navigation', { name: 'Main' })).toBeVisible();
  // Coming back made no sound for what it had sounded for.
  expect(await tones(page)).toBe(4);

  // The tablet reloaded while locked: still the board.
  await page.clock.fastForward('05:30');
  await expect(button(page, 'Unlock')).toBeVisible();
  await page.reload();
  await expect(card(page, /^T5/)).toBeVisible();

  // Someone walks off in the middle of a PIN: the board comes back, and nothing was done.
  await button(page, /^Start: T5/).click();
  await expect(sheet(page)).toBeVisible();
  await page.clock.fastForward('01:05');
  await expect(sheet(page)).toHaveCount(0);
  await expect(card(page, /^T5/)).not.toContainText('Cooking');

  // Taking the mark away ends it.
  await patch(away, `/api/devices/${deviceId}`, { kitchenScreen: false });
  await expect(page.getByRole('list', { name: 'Staff' })).toBeVisible();
  await expect(card(page, /^T5/)).toHaveCount(0);
  expect(await status(page, '/api/locked/docks/kitchen/board')).toBe(401);
});

test('the PIN decides who may do what was tapped', async ({ page, browser }) => {
  test.setTimeout(120_000);
  const { deviceId } = await kitchen(page, browser);
  await patch(page, `/api/devices/${deviceId}`, { kitchenScreen: true });
  await ticket(page, 'T4', 'Masala dosa');
  await page.goto('/#/d/kitchen/board');
  await signIn(page, KITCHEN);
  await nav(page, 'Settings');
  await button(page, 'Lock screen').click();

  // An item opens after the PIN, also for an owner, who otherwise starts at home.
  await card(page, /^T4/)
    .getByRole('button', { name: /Masala dosa/ })
    .click();
  await sheet(page).getByRole('button', { name: 'Back' }).click();
  await sheet(page)
    .getByRole('list', { name: 'Staff' })
    .getByRole('button', { name: /^Meera/ })
    .click();
  await pin(page, { ...OWNER, pin: '1379' });
  await expect(sheet(page).getByRole('alert')).toHaveText('Wrong PIN. Try again.');
  await pin(page, OWNER);
  await page
    .getByRole('dialog', { name: 'Masala dosa, T4' })
    .getByRole('button', { name: 'Mark ready' })
    .click();
  await expect(card(page, /^T4/)).toContainText('Ready');

  // A waiter may not say how far the cooking is, whatever the locked board offered.
  await ticket(page, 'T5', 'Idli vada');
  await expect(card(page, /^T5/)).toBeVisible();
  await nav(page, 'Settings');
  await button(page, 'Lock screen').click();
  await button(page, /^Start: T5/).click();
  await sheet(page).getByRole('button', { name: 'Back' }).click();
  await sheet(page)
    .getByRole('list', { name: 'Staff' })
    .getByRole('button', { name: /^Ravi/ })
    .click();
  await pin(page, WAITER);
  await expect(page.getByRole('navigation', { name: 'Main' })).toBeVisible();
  await expect(page.getByText('Action not allowed')).toBeVisible();
  await expect(card(page, /^T5/)).not.toContainText('Cooking');

  // Unlock alone does nothing else.
  await nav(page, 'Settings');
  await button(page, 'Lock screen').click();
  await button(page, 'Unlock').click();
  await pin(page, WAITER);
  await expect(page.getByRole('navigation', { name: 'Main' })).toBeVisible();
  await expect(card(page, /^T5/)).not.toContainText('Cooking');
});

test('stopping whoever signed in last ends the board, and so does removing the device', async ({
  page,
  browser,
}) => {
  test.setTimeout(120_000);
  const { deviceId, r, away } = await kitchen(page, browser);
  await second(away, r, OWNER);
  await patch(page, `/api/devices/${deviceId}`, { kitchenScreen: true });
  await ticket(page, 'T4', 'Masala dosa');
  const lock = async () => {
    await nav(page, 'Settings');
    await button(page, 'Lock screen').click();
    await expect(card(page, /^T4/)).toBeVisible();
  };
  await signIn(page, KITCHEN);
  await lock();
  await patch(away, `/api/staff/${KITCHEN.id}`, { active: false });
  await expect(page.getByRole('list', { name: 'Staff' })).toBeVisible();
  await expect(card(page, /^T4/)).toHaveCount(0);
  expect(await status(page, '/api/locked/docks/kitchen/board')).toBe(401);

  // The next person brings it back. Without Kitchen there is nothing to show.
  await signIn(page, MANAGER);
  await lock();
  await post(away, '/api/docks/kitchen/disable', { confirm: true });
  await expect(page.getByRole('list', { name: 'Staff' })).toBeVisible();
  await expect(card(page, /^T4/)).toHaveCount(0);
  await post(away, '/api/docks/kitchen/enable', {});
  await signIn(page, MANAGER);
  await lock();

  await post(away, `/api/devices/${deviceId}/remove`, {});
  await expect(heading(page, 'This device was removed')).toBeVisible();
  await expect(card(page, /^T4/)).toHaveCount(0);
  expect(await status(page, '/api/locked/docks/kitchen/board')).toBe(401);
});

test('a suspended restaurant loses its board, and has it again once it is allowed', async ({
  page,
  browser,
}) => {
  test.setTimeout(180_000);
  const { deviceId, r } = await kitchen(page, browser);
  await patch(page, `/api/devices/${deviceId}`, { kitchenScreen: true });
  await ticket(page, 'T4', 'Masala dosa');
  await signIn(page, KITCHEN);
  const lock = async () => {
    await nav(page, 'Settings');
    await button(page, 'Lock screen').click();
    await expect(card(page, /^T4/)).toBeVisible();
  };
  await lock();
  await lookUp(`/suspend?id=${r.tenantId}&on=true`);
  // The server looks at an open connection again within half a minute.
  await expect(card(page, /^T4/)).toHaveCount(0, { timeout: 60_000 });
  expect(await status(page, '/api/locked/docks/kitchen/board')).toBe(403);

  await lookUp(`/suspend?id=${r.tenantId}&on=false`);
  await page.reload();
  await expect(card(page, /^T4/)).toBeVisible();
});

test('new tickets sound on every page, and the board stays when it locks offline', async ({
  page,
  browser,
  context,
}) => {
  test.setTimeout(120_000);
  const { deviceId, r, away } = await kitchen(page, browser);
  await second(away, r, OWNER);
  await signIn(page, KITCHEN);
  await expect(heading(page, 'Kitchen (0)')).toBeVisible();

  // The cook, on a device without the mark.
  let expected = 0;
  const heardOn = async (table: string) => {
    await ticket(away, table, 'Masala dosa');
    expected += 2;
    await expect.poll(() => tones(page), { message: table }).toBe(expected);
  };
  await heardOn('T1');
  await link(page, 'Done').click();
  await expect(heading(page, /^Done today/)).toBeVisible();
  await heardOn('T2');
  await nav(page, 'Settings');
  await heardOn('T3');
  await nav(page, 'Kitchen');
  await expect(card(page, /^T3/)).toBeVisible();
  expect(await tones(page)).toBe(expected);

  // A manager on a kitchen screen hears them too, but not on another device.
  await signIn(page, MANAGER);
  await nav(page, 'Settings');
  await ticket(away, 'T4', 'Masala dosa');
  await page.waitForTimeout(1_000);
  expect(await tones(page)).toBe(expected);
  await patch(away, `/api/devices/${deviceId}`, { kitchenScreen: true });
  await page.reload();
  // The browser lets a page play again once it is touched.
  await button(page, 'Unlock').click();
  await sheet(page)
    .getByRole('list', { name: 'Staff' })
    .getByRole('button', { name: /^Farah/ })
    .click();
  await pin(page, MANAGER);
  await nav(page, 'Settings');
  expected = await tones(page);
  await page.waitForTimeout(500);
  await heardOn('T5');

  // It locks while there is no internet: what was there can still be read.
  await nav(page, 'Kitchen');
  await expect(card(page, /^T5/)).toBeVisible();
  await nav(page, 'Settings');
  await expect(button(page, 'Lock screen')).toBeVisible();
  await context.setOffline(true);
  await button(page, 'Lock screen').click();
  await expect(card(page, /^T5/)).toBeVisible();
  await expect(page.getByRole('alert').first()).toContainText('No internet');
  await context.setOffline(false);
  await ticket(away, 'T6', 'Masala dosa');
  await expect(card(page, /^T6/)).toBeVisible({ timeout: 20_000 });
  expect(await status(page, '/api/staff-session')).toBe(401);
});
