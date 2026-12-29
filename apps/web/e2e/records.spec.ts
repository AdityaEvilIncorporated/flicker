import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { chromium, expect, test, type BrowserContext, type Page } from '@playwright/test';
import { cameraArgs, filmCodes } from './camera';
import {
  CASHIER,
  lookUp,
  OWNER,
  post,
  sales,
  setUpSecondDevice,
  setUpTill,
  signIn,
  type Restaurant,
  type WithClient,
} from './restaurant';

/** The offline, backup and alert screens, with the real server and real browser profiles. */
const person = (name: string, role: string, pin: string) => ({ id: randomUUID(), name, role, pin });
const MANAGER = person('Devi', 'manager', '7314');
const WAITER = person('Ravi', 'waiter', '6158');
const KITCHEN = person('Sana', 'kitchen', '9042');

let folder: string;
const open: BrowserContext[] = [];
test.beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'flicker-records-'));
});
test.afterEach(async () => {
  for (const context of open.splice(0)) await context.close();
  await rm(folder, { recursive: true, force: true });
});

async function openBrowser(name: string, args: string[] = []): Promise<Page> {
  const context = await chromium.launchPersistentContext(join(folder, name), {
    baseURL: 'http://localhost:4173',
    viewport: { width: 390, height: 844 },
    args,
  });
  open.push(context);
  const page = context.pages()[0] ?? (await context.newPage());
  await page.goto('/');
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined));
  return page;
}

const save = (page: Page, item: string) =>
  page.evaluate(
    async (i) =>
      (await (window as unknown as WithClient).flickerOffline.save('shop.sale.add', { item: i }))
        .id,
    item,
  );
const go = (page: Page, hash: string) => page.evaluate((h) => (window.location.hash = h), hash);
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });

async function shot(page: Page, name: string) {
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
  await page.screenshot({ path: `test-results/records/${name}.png` });
}

/** A PIN at the app's own PIN screen. */
async function unlock(page: Page, who: typeof OWNER) {
  const names = page.getByRole('list', { name: 'Staff' });
  await names.getByRole('button', { name: new RegExp(`^${who.name}`) }).click();
  for (const digit of who.pin) await button(page, digit).click();
  await button(page, 'Unlock').click();
  await expect(page.getByRole('navigation', { name: 'Main' })).toBeVisible();
}
/** Another person takes over. */
async function switchTo(page: Page, who: typeof OWNER) {
  await button(page, 'Switch').click();
  await unlock(page, who);
}

async function addStaff(page: Page) {
  await signIn(page, OWNER);
  for (const who of [MANAGER, WAITER, KITCHEN]) await post(page, '/api/staff', who);
}

test('waiting, sent and held records, the log and the download', async () => {
  test.setTimeout(90_000);
  const r = await lookUp<Restaurant>('/restaurant');
  const page = await openBrowser('till');
  await setUpTill(page, r);
  await addStaff(page);
  await signIn(page, CASHIER);
  await page.reload();
  await unlock(page, CASHIER);

  await go(page, '#/records');
  await expect(page.getByText('Nothing saved here lately')).toBeVisible();
  await shot(page, '01-queue-empty');

  await page.context().setOffline(true);
  await save(page, 'Masala dosa');
  await save(page, 'Filter coffee');
  const badge = page.getByRole('status', { name: 'Sync' });
  await expect(badge).toHaveText('Offline, 2 waiting');
  await expect(page.getByRole('list', { name: 'Records' }).getByRole('listitem')).toHaveCount(2);
  await expect(button(page, 'Send now')).toBeDisabled();
  await shot(page, '02-queue-offline');
  // Closing now asks first.
  const asks = await page.evaluate(() => {
    const event = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  });
  expect(asks).toBe(true);

  await go(page, '#/records/send');
  await button(page, 'Show 2 records').click();
  await expect(page.getByRole('img', { name: 'Records for the other phone' })).toBeVisible();
  await shot(page, '03-send-codes');

  await go(page, '#/alerts');
  await expect(page.getByRole('link', { name: /2 waiting to be sent/ })).toBeVisible();
  await shot(page, '04-alerts-offline');

  await page.context().setOffline(false);
  await expect(badge).toHaveText('Synced');
  await expect(page.getByText('Nothing needs you')).toBeVisible();
  await shot(page, '05-alerts-empty');
  await go(page, '#/records');
  await expect(page.getByText('Sent', { exact: true })).toHaveCount(2);

  // Two the server cannot apply.
  await save(page, `Too long ${'x'.repeat(80)}`);
  await save(page, `Also too long ${'y'.repeat(80)}`);
  await expect(badge).toHaveText('Synced');
  // The badge hears of held records from the server, on its next look.
  await page.evaluate(() => (window as unknown as WithClient).flickerOffline.refresh());
  await expect(badge).toHaveText('2 to check');
  await badge.getByRole('link').click();
  await expect(page.getByRole('article')).toHaveCount(2);
  await expect(page.getByText('A manager decides')).toBeVisible();
  await expect(button(page, 'Accept')).toHaveCount(0);
  await shot(page, '06-review-cashier');

  // Not for a cashier, also by typing the address.
  for (const hash of ['#/activity', '#/data']) {
    await go(page, hash);
    await expect(page.getByText('You are not allowed to see this.')).toBeVisible();
  }
  await go(page, '#/settings');
  await expect(page.getByRole('link', { name: 'Alerts' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Activity log' })).toHaveCount(0);
  await shot(page, '07-settings-cashier');

  for (const who of [WAITER, KITCHEN]) {
    await switchTo(page, who);
    await go(page, '#/settings');
    await expect(page.getByRole('link', { name: 'Alerts' })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Download my data' })).toHaveCount(0);
    await go(page, '#/records');
    await expect(page.getByRole('list', { name: 'Records' })).toBeVisible();
    await go(page, '#/records/review');
    await expect(page.getByRole('heading', { name: 'To check' })).toBeVisible();
    await go(page, '#/');
  }

  await switchTo(page, MANAGER);
  await go(page, '#/data');
  await expect(page.getByText('You are not allowed to see this.')).toBeVisible();
  await go(page, '#/records/review');
  await expect(page.getByRole('article')).toHaveCount(2);
  await shot(page, '08-review-manager');
  await button(page, 'Dismiss').first().click();
  await shot(page, '09-review-dismiss');
  await button(page, 'Dismiss record').click();
  await expect(page.getByRole('article')).toHaveCount(1);
  await button(page, 'Accept').click();
  await expect(page.getByRole('alert')).toContainText('It is still held.');
  // The dismissed one no longer reads as held on the device's own list.
  await go(page, '#/records');
  await expect(page.getByText('Decided', { exact: true })).toHaveCount(1);
  await expect(page.getByText('Held', { exact: true })).toHaveCount(1);

  await go(page, '#/activity');
  await expect(page.getByRole('list', { name: 'Activity' })).toBeVisible();
  await shot(page, '10-activity-phone');
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect(page.getByRole('region', { name: 'Activity' })).toBeVisible();
  await shot(page, '11-activity-desktop');
  await page.setViewportSize({ width: 390, height: 844 });
  await button(page, 'Voids').click();
  await expect(page.getByText('Nothing here yet')).toBeVisible();
  await page.context().setOffline(true);
  await button(page, 'Staff').click();
  await expect(page.getByText('No connection').first()).toBeVisible();
  await shot(page, '12-activity-offline');
  await page.context().setOffline(false);

  await switchTo(page, OWNER);
  await go(page, '#/data');
  await expect(page.getByText('Last good backup')).toBeVisible();
  await expect(page.getByText('Failed', { exact: true })).toBeVisible();
  await expect(page.getByText('more than a day old')).toHaveCount(0);
  await shot(page, '13-download');
  await lookUp('/backups?hours=30');
  await go(page, '#/settings');
  await go(page, '#/data');
  await expect(page.getByText('more than a day old')).toBeVisible();
  await shot(page, '13b-download-old-backup');
  const [file] = await Promise.all([
    page.waitForEvent('download'),
    button(page, 'Download my data').click(),
  ]);
  expect(file.suggestedFilename()).toMatch(/^flicker-data-\d{4}-\d\d-\d\d\.zip$/);
  await page.context().setOffline(true);
  await expect(button(page, 'Download my data')).toBeDisabled();
  await page.context().setOffline(false);

  await go(page, '#/install');
  await expect(
    page.getByRole('heading', { name: 'Add this app to the home screen' }),
  ).toBeVisible();
  await shot(page, '14-install');
  await go(page, '#/update');
  await expect(page.getByRole('heading', { name: 'No new version is waiting' })).toBeVisible();
  await go(page, '#/settings');
  await shot(page, '15-settings-owner');
  expect((await sales(r)).map((s) => s.item)).toEqual(['Filter coffee', 'Masala dosa']);
});

test('scan a code, check it, give a manager’s PIN and take it in', async () => {
  test.setTimeout(90_000);
  const r = await lookUp<Restaurant>('/restaurant');
  const sender = await openBrowser('sender');
  await setUpTill(sender, r);
  await addStaff(sender);
  await signIn(sender, CASHIER);
  await sender.context().setOffline(true);
  const ids = [await save(sender, 'Masala dosa'), await save(sender, 'cheaper coffee')];
  const codes = await sender.evaluate(async (wanted) => {
    const { flickerOffline: offline, flickerQr } = window as unknown as WithClient;
    const { createQr } = await flickerQr;
    const kinds = [
      {
        kind: 'shop.sale.add',
        body: { parse: (b: unknown) => b },
        view: () => ({ title: 'Sale', lines: [] }),
      },
    ];
    return [...(await createQr({ offline, kinds }).send(wanted))];
  }, ids);

  const film = join(folder, 'film.y4m');
  await filmCodes(film, codes);
  const till = await openBrowser('till', cameraArgs(film));
  await setUpSecondDevice(till, r);
  // The manager has used this device, so it can check that PIN without internet.
  await signIn(till, MANAGER);
  await signIn(till, CASHIER);
  await till.reload();
  await unlock(till, CASHIER);
  await till.context().setOffline(true);

  await go(till, '#/records/scan');
  const allow = button(till, 'Allow camera');
  const camera = till.getByLabel('Camera', { exact: true });
  await expect(allow.or(camera)).toBeVisible();
  if (await allow.isVisible()) {
    await shot(till, '16-camera-ask');
    await allow.click();
  }
  await expect(till.getByRole('heading', { name: 'Check before adding' })).toBeVisible({
    timeout: 30_000,
  });
  await expect(till.getByText('1 change needs a manager’s PIN')).toBeVisible();
  await shot(till, '17-check');
  await button(till, 'Accept').click();
  await till.getByRole('list', { name: 'Managers' }).getByRole('button', { name: 'Devi' }).click();
  await shot(till, '18-manager-pin');
  for (const digit of '1111') await button(till, digit).click();
  await button(till, 'Unlock').click();
  await expect(till.getByRole('alert')).toContainText('Wrong PIN');
  for (const digit of MANAGER.pin) await button(till, digit).click();
  await button(till, 'Unlock').click();
  await expect(till.getByRole('heading', { name: 'Added 2 records' })).toBeVisible();
  await shot(till, '19-added');

  await button(till, 'Scan another').click();
  await expect(till.getByText('Already here')).toHaveCount(2, { timeout: 30_000 });
  await shot(till, '20-already-here');

  await till.context().setOffline(false);
  await sender.context().setOffline(false);
  await expect.poll(async () => (await sales(r)).length).toBe(2);
});

test('what cannot go by QR is said, and a refused record can still be read', async () => {
  test.setTimeout(90_000);
  const r = await lookUp<Restaurant>('/restaurant');
  const first = await openBrowser('first');
  await setUpTill(first, r);
  await signIn(first, CASHIER);
  const second = await openBrowser('second');
  await setUpSecondDevice(second, r);
  await signIn(second, CASHIER);
  await second.reload();
  await unlock(second, CASHIER);

  await second.context().setOffline(true);
  await second.evaluate(() =>
    (window as unknown as WithClient).flickerOffline.save('other.thing.add', { note: 'window' }),
  );
  await go(second, '#/records/send');
  await expect(second.getByRole('heading', { name: 'Nothing to send by QR' })).toBeVisible();
  await expect(second.getByText('1 waiting record cannot be sent by QR yet.')).toBeVisible();
  await shot(second, '21-send-left-out');
  await second.context().setOffline(false);
  await expect(second.getByRole('status', { name: 'Sync' })).not.toContainText('waiting');

  // The same id with something else in it, from two devices.
  const id = randomUUID();
  const saveAs = (page: Page, item: string) =>
    page.evaluate(
      ([i, record]) =>
        (window as unknown as WithClient).flickerOffline.save(
          'shop.sale.add',
          { item: i },
          { id: record ?? '' },
        ),
      [item, id] as const,
    );
  await saveAs(first, 'Masala dosa');
  await expect.poll(async () => (await sales(r)).length).toBe(1);
  await saveAs(second, 'Ghee roast');
  await expect(second.getByRole('status', { name: 'Sync' })).toContainText('not sent');

  for (const [hash, name] of [
    ['#/records', '22-refused-queue'],
    ['#/records/review', '23-refused-review'],
  ] as const) {
    await go(second, hash);
    await expect(second.getByText('The server refused it')).toBeVisible();
    await expect(second.getByText('Ghee roast')).toBeVisible();
    await shot(second, name);
  }
  await expect(second.getByRole('article').filter({ hasText: 'Ghee roast' })).toContainText('Asha');
});
