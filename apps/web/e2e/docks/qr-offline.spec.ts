import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, expect, test, type BrowserContext, type Page } from '@playwright/test';
import { cameraArgs, filmSquares } from '../camera';
import {
  accessible,
  addMenu,
  button,
  call,
  heading,
  link,
  lookUp,
  must,
  OWNER,
  post,
  setUp,
  signIn,
  WAITER,
} from './till';

/**
 * A guest's phone without internet shows its order as codes, and a waiter's phone without internet
 * reads them with its camera. Both come back, in either order, and there is one order.
 */

const DINER = 'http://127.0.0.1:4174';
const CODE = 'Your order, for your waiter';

let folder: string;
const open: BrowserContext[] = [];
test.beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'flicker-qr-'));
});
test.afterEach(async () => {
  for (const context of open.splice(0)) await context.close();
  await rm(folder, { recursive: true, force: true });
});

/** The codes on a screen as squares, all parts of a set. */
async function codesOn(page: Page): Promise<boolean[][][]> {
  const seen = new Map<string, boolean[][]>();
  const part = page.getByText(/^Code \d+ of \d+$/);
  let of = 1;
  await expect
    .poll(
      async () => {
        const code = await page.getByRole('img', { name: CODE }).evaluate((svg) => {
          const size = Number(svg.getAttribute('viewBox')?.split(' ')[2]);
          const drawn = svg.querySelector('path')?.getAttribute('d') ?? '';
          const pen = document.createElement('canvas').getContext('2d');
          const path = new Path2D(drawn);
          const squares = Array.from({ length: size }, (_, y) =>
            Array.from(
              { length: size },
              (_, x) => pen?.isPointInPath(path, x + 0.5, y + 0.5) === true,
            ),
          );
          return { drawn, squares };
        });
        seen.set(code.drawn, code.squares);
        if (await part.isVisible()) of = Number(/of (\d+)/.exec(await part.innerText())?.[1]);
        return seen.size === of;
      },
      { intervals: [150], timeout: 20_000 },
    )
    .toBe(true);
  return [...seen.values()];
}

/** The waiter's own phone, which was used with internet before. */
async function waitersPhone(
  film: string,
  r: { tenantId: string; outletId: string; email: string },
) {
  const context = await chromium.launchPersistentContext(join(folder, 'waiter'), {
    baseURL: 'http://localhost:4173',
    viewport: { width: 390, height: 844 },
    args: cameraArgs(film),
  });
  open.push(context);
  const page = context.pages()[0] ?? (await context.newPage());
  await page.setExtraHTTPHeaders({ 'cf-connecting-ip': '192.0.2.46' });
  await page.goto('/');
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined));
  await post(page, '/api/auth/email-otp/send', { email: r.email });
  let otp: string | null = null;
  await expect.poll(async () => (otp = await lookUp(`/otp?email=${r.email}`))).toBeTruthy();
  await post(page, '/api/auth/email-otp/verify', { email: r.email, otp });
  await post(page, '/api/auth/select-tenant', { tenantId: r.tenantId });
  await post(page, '/api/devices', { id: randomUUID(), name: 'Phone', outletId: r.outletId });
  // Each person's copy is their own, so the owner's answer must not pass for the waiter's.
  const menuLoaded = () =>
    page.waitForEvent('requestfinished', (r) => r.url().endsWith('/api/docks/qr/scan'));
  const owners = menuLoaded();
  await signIn(page, OWNER);
  await owners;
  const waiters = menuLoaded();
  await signIn(page, WAITER);
  await page.evaluate(() => (window.location.hash = '#/'));
  await waiters;
  return page;
}

async function scan(page: Page) {
  await page.evaluate(() => (window.location.hash = '#/d/qr/orders'));
  await link(page, 'Scan a guest’s code').click();
  const allow = button(page, 'Allow camera');
  const camera = page.getByLabel('Camera', { exact: true });
  await expect(allow.or(camera)).toBeVisible();
  if (await allow.isVisible()) await allow.click();
  await expect(heading(page, 'Check before adding')).toBeVisible({ timeout: 30_000 });
}

interface Listed {
  orderId: string;
  totalPaise: number;
  lines: { name: string }[];
}
const waiting = async (page: Page) =>
  ((await call(page, '/api/docks/qr/orders?status=waiting')) as { orders: Listed[] }).orders;

test('an order goes from a phone without internet to a waiter without internet, once', async ({
  page,
  browser,
}) => {
  test.setTimeout(240_000);
  const r = await setUp(page, 'qr');
  await addMenu(page);
  const made = (await call(page, '/api/docks/qr/places', {
    id: randomUUID(),
    kind: 'table',
    name: 'T4',
    section: null,
  })) as { code: { code: string } };

  const phone = await browser.newContext({ viewport: { width: 360, height: 740 } });
  open.push(phone);
  const diner = await phone.newPage();
  await diner.goto(`${DINER}/#/d/qr/view/${made.code.code}`);
  const add = async (dish: RegExp) => {
    await diner.getByRole('button', { name: dish }).click();
    await button(diner, /Add to the cart/).click();
  };
  // One dish with internet, the others without.
  await add(/Masala dosa/);
  await expect(button(diner, /1 dish in the cart/)).toBeVisible();
  await phone.setOffline(true);
  await expect(diner.getByText(/Weak internet/)).toBeVisible();
  await add(/Filter coffee/);
  await diner.getByRole('button', { name: /Lassi/ }).click();
  await diner.getByRole('radio', { name: /Large/ }).check();
  await diner.getByRole('radio', { name: 'Salted' }).check();
  await button(diner, /Add to the cart/).click();
  await button(diner, /3 dishes in the cart/).click();
  await diner.getByLabel('Note for your waiter').fill('We share everything');
  await button(diner, 'Show a QR to your waiter').click();
  await expect(diner.getByText('T4 · 3 dishes · ₹275')).toBeVisible();
  await accessible(diner, '60-offline-code');
  const film = join(folder, 'film.y4m');
  await filmSquares(film, await codesOn(diner));

  const waiter = await waitersPhone(film, r);
  await waiter.context().setOffline(true);
  await scan(waiter);
  await expect(waiter.getByText('From a diner’s phone. Nobody has checked it.')).toBeVisible();
  const card = waiter.getByRole('article', { name: 'Table order, T4' });
  await expect(card).toContainText('1 × Lassi (Large), Salted');
  await expect(card).toContainText('Note: We share everything');
  await expect(card).toContainText('Total₹275');
  await accessible(waiter, '61-scanned');
  await button(waiter, 'Accept').click();
  await expect(heading(waiter, 'Added 1 record')).toBeVisible();
  // The same codes a second time.
  await scan(waiter);
  await expect(waiter.getByText('Already here')).toBeVisible();
  await button(waiter, 'Close').click();
  await waiter.evaluate(() => (window.location.hash = '#/records'));
  await expect(waiter.getByRole('list', { name: 'Records' }).getByRole('listitem')).toHaveCount(1);
  await accessible(waiter, '62-records');
  expect(await waiting(page)).toEqual([]);

  // The guest is back first, so the dishes go into the shared cart. Then the waiter.
  await phone.setOffline(false);
  await expect(button(diner, 'Send from here instead')).toBeVisible({ timeout: 20_000 });
  await waiter.context().setOffline(false);
  await expect.poll(async () => (await waiting(page)).length, { timeout: 30_000 }).toBe(1);
  const order = must((await waiting(page))[0]);
  expect(order.totalPaise).toBe(27_500);
  expect(order.lines.map((l) => l.name).sort()).toEqual(['Filter coffee', 'Lassi', 'Masala dosa']);
  // The phone hears of it: nothing is left to send again.
  await expect(heading(diner, 'Your order is with your waiter')).toBeVisible({ timeout: 10_000 });
  await button(diner, 'See your orders').click();
  await expect(diner.getByText('Waiting for your waiter', { exact: true })).toHaveCount(1);

  // It is an order like any other: nothing is made until a waiter accepts it.
  await waiter.evaluate(() => (window.location.hash = '#/d/qr/orders'));
  await button(waiter, 'Accept the order of T4').click();
  await expect(diner.getByText('Accepted', { exact: true })).toBeVisible({ timeout: 8000 });

  // Scanned once more, now that it is here: still one order.
  await scan(waiter);
  await expect(waiter.getByText('Already here')).toBeVisible();
  expect(await waiting(page)).toEqual([]);
});

for (const how of ['changed', 'taken out'] as const) {
  test(`a dish ${how} without internet, but ordered meanwhile by someone else`, async ({
    page,
    browser,
  }) => {
    await setUp(page, 'qr');
    await addMenu(page);
    const place = { id: randomUUID(), kind: 'table', name: 'T4', section: null };
    const { code } = (await call(page, '/api/docks/qr/places', place)) as {
      code: { code: string };
    };
    const scan = async () => {
      const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
      open.push(context);
      const phone = await context.newPage();
      await phone.goto(`${DINER}/#/d/qr/view/${code.code}`);
      return phone;
    };
    const guest = await scan();
    const friend = await scan();
    await guest.getByRole('button', { name: /Masala dosa/ }).click();
    await button(guest, /Add to the cart/).click();
    await button(guest, /1 dish in the cart/).click();
    await expect(button(friend, /1 dish in the cart/)).toBeVisible();

    await guest.context().setOffline(true);
    await expect(guest.getByText(/Weak internet/)).toBeVisible();
    await guest
      .getByRole('button', { name: how === 'changed' ? /more/i : /remove/i })
      .first()
      .click();
    await button(friend, /1 dish in the cart/).click();
    await button(friend, 'Send to your waiter').click();
    await expect(friend.getByText('Waiting for your waiter', { exact: true })).toBeVisible();

    await guest.context().setOffline(false);
    await expect(guest.getByRole('alert')).toContainText(
      'Masala dosa was ordered before your change arrived',
      { timeout: 30_000 },
    );
    await button(guest, 'OK').click();
    await expect(guest.getByRole('alert')).toBeHidden();
  });
}
