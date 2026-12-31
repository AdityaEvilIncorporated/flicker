import { expect, test, type Page } from '@playwright/test';
import { ownAddress } from '../address';
import { accessible, button, heading, link, OWNER, setUp, WAITER } from './till';

/** The owner adds several phones in a row from their own screen, without an email for each. */

/** Set to a folder to keep pictures of the pages. */
const SHOTS = process.env['SHOTS'];
async function shot(page: Page, name: string) {
  await accessible(page, name);
  if (!SHOTS) return;
  for (const [size, width, height] of [
    ['phone', 390, 844],
    ['wide', 1280, 800],
  ] as const) {
    await page.setViewportSize({ width, height });
    await page.screenshot({ path: `${SHOTS}/${name}-${size}.png` });
  }
  await page.setViewportSize({ width: 390, height: 844 });
}

/** Shows a code, and returns the address that a phone's camera reads from it. */
async function showCode(owner: Page, name: string) {
  const made = owner.waitForResponse((r) => r.url().endsWith('/api/device-codes'));
  await owner.getByLabel('Device name').fill(name);
  await button(owner, 'Show code').click();
  const { code } = (await (await made).json()) as { code: string };
  await expect(owner.getByRole('img', { name: `Code to add ${name}` })).toBeVisible();
  return `/#add/${code}`;
}

test('an owner adds five phones in a row, and each opens for staff', async ({ page, browser }) => {
  test.setTimeout(120_000);
  await setUp(page, 'orders', { till: false });
  await page.goto('/#/settings/devices');
  await link(page, /^Add a phone or till/).click();
  await expect(button(page, 'Waiter phone')).toBeVisible();
  await shot(page, 'add-1-name');

  for (let n = 1; n <= 5; n += 1) {
    const name = n === 1 ? 'Waiter phone' : `Waiter phone ${n}`;
    // The next free name is offered.
    await expect(button(page, name)).toBeVisible();
    const address = await showCode(page, name);
    if (n === 1) await shot(page, 'add-2-code');

    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      extraHTTPHeaders: ownAddress(),
    });
    const phone = await context.newPage();
    const asked: string[] = [];
    phone.on('request', (r) => asked.push(r.url()));
    await phone.goto(address);
    await expect(heading(phone, 'Use this device for staff')).toBeVisible();
    // The code leaves the address, the browser's history and what the server is asked.
    expect(phone.url()).toMatch(/#add$/);
    const secret = address.split('.')[1] ?? '';
    expect(await phone.evaluate(() => JSON.stringify(sessionStorage))).not.toContain(secret);
    if (n === 1) await shot(phone, 'add-3-phone');
    await button(phone, 'Set up device').click();
    await expect(heading(phone, name)).toBeVisible();
    expect(asked.some((url) => new URL(url).pathname.includes(secret))).toBe(false);
    await expect(page.getByRole('status').filter({ hasText: `${name} is added` })).toBeVisible();

    if (n === 1) {
      await shot(page, 'add-4-added');
      await phone.getByRole('button', { name: new RegExp(`^${WAITER.name}`) }).click();
      for (const digit of WAITER.pin) await button(phone, digit).click();
      await expect(phone.getByRole('navigation', { name: 'Main' })).toBeVisible();

      // The same code on a second phone, then on the one that has it.
      const other = await (await browser.newContext()).newPage();
      await other.goto(address);
      await button(other, 'Set up device').click();
      await expect(other.getByRole('alert')).toContainText('no longer works');
      await shot(other, 'add-5-used');
      await other.context().close();
      // The app is open there already, so only the part after the # changes. It is the same try.
      await phone.evaluate((to) => window.location.assign(to), address);
      await button(phone, 'Set up device').click();
      await expect(phone.getByRole('navigation', { name: 'Main' })).toBeVisible();
      await phone.goto('about:blank');
      await phone.goto(address);
      await button(phone, 'Set up device').click();
      await expect(phone.getByRole('alert')).toContainText('already set up');
      await button(phone, 'Not now').click();
      await expect(phone.getByRole('list', { name: 'Staff' })).toBeVisible();
    }
    await context.close();
    await button(page, 'Add another').click();
  }

  await page.goto('/#/settings/devices');
  await expect(page.getByRole('list', { name: 'Devices' }).getByRole('button')).toHaveCount(5);
  await shot(page, 'add-6-devices');
  await page.goto('/#/activity');
  await expect(
    page
      .getByRole('list', { name: 'Activity' })
      .getByRole('listitem')
      .filter({ hasText: 'Device added' }),
  ).toHaveCount(5);
});

test('a name in use is refused, and a code that ended says so', async ({ page }) => {
  await setUp(page, 'orders', { till: false });
  await page.goto('/#/settings/add-device');
  await showCode(page, 'Bar');
  await page.route('**/api/device-codes/*', (route) => route.fulfill({ json: { state: 'ended' } }));
  await expect(page.getByText('This code has ended')).toBeVisible();
  await button(page, 'Make a new code').click();
  await expect(page.getByLabel('Device name')).toHaveValue('');

  await page.route('**/api/device-codes', (route) =>
    route.fulfill({ status: 409, json: { error: { code: 'CONFLICT', message: 'x' } } }),
  );
  await page.getByLabel('Device name').fill('Bar');
  await button(page, 'Show code').click();
  await expect(page.getByRole('alert')).toContainText('Another device has this name');
});

test('too many emails: the sign-in says when to try again', async ({ page }) => {
  await page.setExtraHTTPHeaders(ownAddress());
  await page.goto('/');
  for (let n = 1; n <= 4; n += 1) {
    await page.getByLabel('Your email address').fill(`${OWNER.name}-limit@example.test`);
    await button(page, 'Email me a code').click();
    if (n < 4) await button(page, 'Start again').click();
  }
  await expect(page.getByRole('alert')).toHaveText('Too many tries. Try again in 5 minutes.');
});
