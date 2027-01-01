import { createHmac, randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type BrowserContext, type Page, type Route } from '@playwright/test';

/** The sign-in, staff, device, feature and security screens, used as a person would. */

const lookUp = async <T>(path: string) =>
  (await (await fetch(`http://127.0.0.1:3001${path}`)).json()) as T;

/** Sign-in codes are counted by address. The server reads it from this header, as behind Cloudflare. */
const fromAddress = (page: Page, last: number) =>
  page.setExtraHTTPHeaders({ 'cf-connecting-ip': `203.0.113.${last}` });

interface Restaurant {
  tenantId: string;
  email: string;
}

const PINS = {
  Meera: '2580',
  Devi: '3691',
  Kiran: '1593',
  Ravi: '4826',
  Asha: '7391',
} as const;
type Name = keyof typeof PINS;

async function checkLayout(page: Page, name: string) {
  const sideways = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  expect(sideways, `${name} horizontal overflow`).toBeLessThanOrEqual(0);
  const small = await page.locator('button, a, input, select').evaluateAll((all) =>
    all
      .filter((el) => {
        const style = getComputedStyle(el);
        return style.display !== 'none' && style.visibility !== 'hidden';
      })
      .map((el) => {
        const target = el.tagName === 'INPUT' ? (el.closest('label') ?? el.parentElement) : el;
        const box = (target ?? el).getBoundingClientRect();
        return {
          name: el.textContent?.trim() || el.getAttribute('aria-label') || el.tagName,
          box,
        };
      })
      .filter(({ box }) => box.width > 0 && box.height > 0 && box.height < 47.5)
      .map(({ name: label, box }) => `${label} ${Math.round(box.width)}x${Math.round(box.height)}`),
  );
  expect(small, `${name} small touch targets`).toEqual([]);
}

async function accessible(page: Page, name: string) {
  const { violations } = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze();
  expect(
    violations.map((v) => v.id),
    name,
  ).toEqual([]);
  await checkLayout(page, name);
  await page.screenshot({ path: `test-results/base/${name}.png` });
}

const heading = (page: Page, name: string) => page.getByRole('heading', { name, exact: true });
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const link = (page: Page, name: string | RegExp) => page.getByRole('link', { name });

async function emailCode(page: Page, email: string) {
  await page.getByLabel('Email').fill(email);
  await button(page, 'Email me a code').click();
  await expect(heading(page, 'Check your email')).toBeVisible();
  let otp: string | null = null;
  await expect.poll(async () => (otp = await lookUp(`/otp?email=${email}`))).toBeTruthy();
  await page.getByLabel('6-digit code').fill(otp ?? '');
  await button(page, 'Sign in').click();
}

async function typePin(page: Page, pin: string) {
  for (const digit of pin) await button(page, digit).click();
}
async function pinSignIn(page: Page, name: Name, pin: string = PINS[name]) {
  await page
    .getByRole('list', { name: 'Staff' })
    .getByRole('button', { name: new RegExp(`^${name}`) })
    .click();
  await typePin(page, pin);
}
/** The app's own header, not the name above the PIN pad. An owner reads the restaurant's name there. */
const signedInAs = (page: Page, name: Name | 'Owner') =>
  expect(
    page.getByRole('heading', { level: 1, name: name === 'Owner' ? 'Cafe' : name, exact: true }),
  ).toBeVisible();

async function settings(page: Page, entry?: string | RegExp) {
  await page.getByRole('navigation').getByRole('link', { name: 'Settings' }).click();
  if (entry) await link(page, entry).click();
}
async function lockNow(page: Page) {
  await settings(page);
  await button(page, 'Lock screen').click();
  await expect(page.getByRole('list', { name: 'Staff' })).toBeVisible();
}

async function addPerson(page: Page, name: Name, role: string) {
  await page.getByRole('button', { name: /^Add (person|yourself)$/ }).click();
  const sheet = page.getByRole('dialog');
  await sheet.getByLabel('Name').fill(name);
  await sheet.getByLabel('Role').selectOption({ label: role });
  await sheet.getByLabel('4-digit PIN').fill(PINS[name]);
  await sheet.getByRole('button', { name: 'Save' }).click();
  await expect(sheet).toBeHidden();
  await expect(page.getByRole('list', { name: 'Staff' })).toContainText(name);
}

/** The owner's own phone: signed in by email, not one of the restaurant's devices. */
async function ownPhone(context: BrowserContext, email: string) {
  const page = await context.newPage();
  await fromAddress(page, 2);
  await page.goto('/');
  await emailCode(page, email);
  await signedInAs(page, 'Owner');
  return page;
}

test('a till is set up, staff are added, and each role sees only its own', async ({
  page,
  browser,
}) => {
  test.setTimeout(120_000);
  const r = await lookUp<Restaurant>('/restaurant');
  await fromAddress(page, 1);
  await page.goto('/');
  await expect(heading(page, 'Sign in to your restaurant')).toBeVisible();
  await accessible(page, 'email');
  await emailCode(page, r.email);
  await signedInAs(page, 'Owner');

  // A till cannot be set up before an owner has a PIN.
  await settings(page, /Use this browser for staff/);
  await page.getByLabel('Device name').fill('Counter');
  await button(page, 'Set up device').click();
  await expect(page.getByRole('alert')).toContainText('owner with a PIN');
  await accessible(page, 'device-setup');

  await settings(page, 'Staff and roles');
  await expect(page.getByText('No one yet')).toBeVisible();
  await accessible(page, 'staff-empty');
  await addPerson(page, 'Meera', 'Owner');
  await addPerson(page, 'Devi', 'Manager');
  await addPerson(page, 'Kiran', 'Cashier');
  await addPerson(page, 'Ravi', 'Waiter');
  await addPerson(page, 'Asha', 'Kitchen');
  await accessible(page, 'staff');

  await settings(page, /Use this browser for staff/);
  await page.getByLabel('Device name').fill('Counter');
  await button(page, 'Set up device').click();
  await expect(heading(page, 'Counter')).toBeVisible();
  await accessible(page, 'who-is-signing-in');

  await pinSignIn(page, 'Ravi', '1111');
  await expect(page.getByRole('alert')).toContainText('Wrong PIN');
  await accessible(page, 'wrong-pin');
  await typePin(page, PINS.Ravi);
  await signedInAs(page, 'Ravi');

  // A waiter: no owner or manager entries, not by address, and the server refuses too.
  await settings(page);
  await expect(link(page, 'Change my PIN')).toBeVisible();
  for (const name of ['Staff and roles', 'Devices', 'Features', 'Security']) {
    await expect(link(page, name)).toBeHidden();
  }
  await accessible(page, 'waiter-settings');
  for (const hash of ['staff', 'devices', 'features', 'security', 'device-setup']) {
    await page.goto(`/#/settings/${hash}`);
    await expect(link(page, 'Change my PIN')).toBeVisible();
  }
  const statuses = await page.evaluate(async () => {
    const get = async (path: string) => (await fetch(path)).status;
    return Promise.all(['/api/staff', '/api/devices', '/api/settings', '/api/outlets'].map(get));
  });
  expect(statuses).toEqual([403, 403, 403, 401]);

  // Own PIN.
  await link(page, 'Change my PIN').click();
  await page.getByLabel('Current PIN').fill(PINS.Ravi);
  await page.getByLabel('New PIN', { exact: true }).fill('9713');
  await page.getByLabel('New PIN again').fill('9713');
  await accessible(page, 'change-pin');
  await button(page, 'Change PIN').click();
  await expect(page.getByText('PIN changed')).toBeVisible();

  // Switch staff, with a way back.
  await button(page, 'Switch').click();
  await accessible(page, 'switch-staff');
  await button(page, 'Cancel').click();
  await signedInAs(page, 'Ravi').catch(() => expect(link(page, 'Change my PIN')).toBeVisible());
  await button(page, 'Switch').click();
  await pinSignIn(page, 'Kiran');
  await signedInAs(page, 'Kiran');

  await lockNow(page);
  await expect(heading(page, 'Screen locked')).toBeVisible();
  await expect(button(page, 'Unlock as Kiran')).toBeVisible();
  await accessible(page, 'locked');
  await page.reload();
  await expect(page.getByRole('list', { name: 'Staff' })).toBeVisible();

  // A new version takes over while the till is locked and left alone, by itself.
  await page.evaluate(() => Object.assign(window, { before: true }));
  const worker = fileURLToPath(new URL('../../dist/service-worker.js', import.meta.url));
  const built = readFileSync(worker, 'utf8');
  // Another version of the same length, as the preview server remembers the size.
  writeFileSync(worker, built.replace(/[0-9a-f]{16}/, 'f'.repeat(16)));
  try {
    await page.evaluate(async () => (await navigator.serviceWorker.getRegistration())?.update());
    await expect
      .poll(() => page.evaluate(() => 'before' in window).catch(() => true), { timeout: 20_000 })
      .toBe(false);
  } finally {
    writeFileSync(worker, built);
  }
  await expect(page.getByRole('list', { name: 'Staff' })).toBeVisible();

  // A manager manages only the roles below.
  await pinSignIn(page, 'Devi');
  await signedInAs(page, 'Devi');
  await settings(page);
  await expect(link(page, 'Security')).toBeHidden();
  await link(page, 'Staff and roles').click();
  await expect(page.getByRole('button', { name: /^Ravi/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /^Meera/ })).toBeHidden();
  await button(page, 'Add person').click();
  await expect(page.getByRole('dialog').getByLabel('Role').locator('option')).toHaveText([
    'Cashier',
    'Waiter',
    'Kitchen',
  ]);
  await accessible(page, 'manager-adds');
  await page.getByRole('button', { name: 'Close' }).click();

  // Features: switched off only after what is open is shown.
  await page.evaluate(
    (id) =>
      fetch('/api/docks/hello/notes', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-record-id': id },
        body: JSON.stringify({ id, title: 'Order more lemons' }),
      }),
    randomUUID(),
  );
  await settings(page, 'Features');
  await accessible(page, 'features');
  await page.getByRole('switch').click();
  await accessible(page, 'switch-off-ask');
  await page.getByRole('dialog').getByRole('button', { name: 'Switch off', exact: true }).click();
  await expect(page.getByRole('list', { name: 'Still open' })).toContainText('lemons');
  await accessible(page, 'switch-off-open-items');
  await button(page, 'Switch off anyway').click();
  await expect(page.getByRole('switch')).not.toBeChecked();
  await accessible(page, 'features-off');
  await page.getByRole('switch').click();
  await expect(page.getByRole('switch')).toBeChecked();

  // On, but without the feature it needs: it can still be switched off (T-033).
  await page.route('**/api/docks/switches', async (route) => {
    const response = await route.fetch();
    const found = (await response.json()) as { docks: { dockId: string }[] };
    const docks = found.docks.map((d) =>
      d.dockId === 'hello'
        ? { ...d, state: 'missing_dependency', enabled: true, missingDocks: [] }
        : d,
    );
    await route.fulfill({ response, json: { ...found, docks } });
  });
  await page.getByRole('switch').click();
  await page.getByRole('dialog').getByRole('button', { name: 'Switch off', exact: true }).click();
  await button(page, 'Switch off anyway').click();
  await expect(page.getByText('Turn on the feature it needs first')).toBeVisible();
  await expect(page.getByRole('switch')).toBeChecked();
  await expect(page.getByRole('switch')).toBeEnabled();
  await page.getByRole('switch').click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await button(page, 'Keep on').click();
  await page.unroute('**/api/docks/switches');
  // Switched on again, as it was.
  await page.evaluate(
    (id) =>
      fetch('/api/docks/hello/enable', {
        method: 'POST',
        headers: { 'x-record-id': id },
      }),
    randomUUID(),
  );

  // Kitchen and cashier: the same settings and refusals as a waiter.
  for (const name of ['Asha', 'Kiran'] as const) {
    await lockNow(page);
    await pinSignIn(page, name);
    await expect(page.getByRole('navigation')).toBeVisible();
    await settings(page);
    await expect(link(page, 'Staff and roles')).toBeHidden();
    await expect(link(page, 'Features')).toBeHidden();
    await accessible(page, `${name === 'Asha' ? 'kitchen' : 'cashier'}-settings`);
    for (const hash of ['staff', 'devices', 'features', 'security', 'device-setup']) {
      await page.goto(`/#/settings/${hash}`);
      await expect(link(page, 'Change my PIN')).toBeVisible();
    }
    const roleStatuses = await page.evaluate(async () => {
      const get = async (path: string) => (await fetch(path)).status;
      return Promise.all(['/api/staff', '/api/devices', '/api/settings', '/api/outlets'].map(get));
    });
    expect(roleStatuses, name).toEqual([403, 403, 403, 401]);
  }

  // Without the internet: a PIN known here still opens the till.
  await page.context().setOffline(true);
  await button(page, 'Lock screen').click();
  await expect(page.getByText('No connection. Only people')).toBeVisible();
  await accessible(page, 'offline-names');
  await pinSignIn(page, 'Devi');
  await signedInAs(page, 'Devi');
  await accessible(page, 'offline-home');
  // Back online the server still has the person before, so the PIN is asked once more.
  await page.context().setOffline(false);
  await expect(page.getByRole('list', { name: 'Staff' })).toBeVisible();
  await accessible(page, 'back-online');

  // The owner removes this till from their own phone, and it stops at once.
  await pinSignIn(page, 'Meera');
  await signedInAs(page, 'Meera');
  const other = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const phone = await ownPhone(other, r.email);
  await settings(phone, 'Devices');
  await expect(phone.getByRole('list', { name: 'Devices' })).toContainText('Counter');
  await accessible(phone, 'devices');
  await phone.getByRole('button', { name: /^Counter/ }).click();
  await accessible(phone, 'device');
  await phone.getByRole('button', { name: 'Remove device' }).click();
  await accessible(phone, 'remove-ask');
  await button(phone, 'Remove').click();
  await expect(heading(page, 'This device was removed')).toBeVisible({ timeout: 10_000 });
  await accessible(page, 'removed');
  await page.reload();
  await expect(heading(page, 'This device was removed')).toBeVisible();
  await other.close();
});

function totp(uri: string, stepsAhead = 0): string {
  const base32 = new URL(uri).searchParams.get('secret') ?? '';
  const bits = [...base32]
    .map((c) => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c).toString(2).padStart(5, '0'))
    .join('');
  const key = Buffer.from((bits.match(/.{8}/g) ?? []).map((b) => parseInt(b, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000) + stepsAhead));
  const mac = createHmac('sha1', key).update(counter).digest();
  const at = mac.readUInt8(19) & 15;
  return String((mac.readUInt32BE(at) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

test('two-step sign-in and recovery codes', async ({ page }) => {
  test.setTimeout(90_000);
  const r = await lookUp<Restaurant>('/restaurant');
  await fromAddress(page, 3);
  await page.goto('/');
  await emailCode(page, r.email);
  await settings(page, 'Security');
  await accessible(page, 'security');
  const setup = page.waitForResponse('**/api/auth/two-factor/setup');
  await button(page, 'Set up').click();
  const { totpURI } = (await (await setup).json()) as { totpURI: string };
  await accessible(page, 'two-step-setup');
  await page.getByLabel('6-digit code').fill(totp(totpURI));
  await button(page, 'Turn on').click();
  const list = page.getByRole('list', { name: 'Recovery codes' }).locator('li');
  await expect(list).toHaveCount(8);
  const codes = await list.all();
  const recovery = (await codes[0]?.innerText()) ?? '';
  await expect(button(page, 'Done')).toBeDisabled();
  await accessible(page, 'recovery-codes');
  await page.getByLabel('I have saved these codes').check();
  await button(page, 'Done').click();
  await expect(page.getByText('On', { exact: true })).toBeVisible();

  await settings(page);
  await button(page, 'Sign out').click();
  await emailCode(page, r.email);
  await expect(heading(page, 'Enter your code')).toBeVisible();
  await accessible(page, 'two-step-sign-in');
  // The code just used cannot be used again, so the next one.
  await page.getByLabel('6-digit code').fill(totp(totpURI, 1));
  await button(page, 'Sign in').click();
  await signedInAs(page, 'Owner');

  await settings(page);
  await button(page, 'Sign out').click();
  await emailCode(page, r.email);
  await button(page, 'Use a recovery code').click();
  await page.getByLabel('Recovery code').fill(recovery);
  await accessible(page, 'recovery-code');
  await button(page, 'Sign in').click();
  await signedInAs(page, 'Owner');
});

/** Signs an owner in and opens step 1 of two-step sign-in. */
async function setUpTwoStep(page: Page, email: string) {
  await page.goto('/');
  await emailCode(page, email);
  await settings(page, 'Security');
  const setup = page.waitForResponse('**/api/auth/two-factor/setup');
  await button(page, 'Set up').click();
  const { totpURI } = (await (await setup).json()) as { totpURI: string };
  return totpURI;
}
const recoveryCodes = (page: Page) =>
  page.getByRole('list', { name: 'Recovery codes' }).locator('li');
async function saved(page: Page) {
  await page.getByLabel('I have saved these codes').check();
  await button(page, 'Done').click();
}
/**
 * The server does it, and the answer never reaches the browser. Not with `route.fetch()`, which puts
 * the cookies of the answer into the browser all the same.
 */
async function loseAnswer(route: Route) {
  const request = route.request();
  const headers = await request.allHeaders();
  const sent = Object.entries(headers).filter(([name]) => !/^(:|content-length|host)/.test(name));
  const res = await fetch(request.url(), {
    method: request.method(),
    headers: Object.fromEntries(sent),
    body: request.postData(),
  });
  expect(res.status).toBe(200);
  await route.abort();
}
/** The app coming back to the front, twice, with time for its answers. */
async function comeBack(page: Page) {
  for (let i = 0; i < 2; i++) {
    await page.evaluate(() => {
      document.dispatchEvent(new Event('visibilitychange'));
      window.dispatchEvent(new Event('online'));
    });
    await page.waitForTimeout(700);
  }
}

test('recovery codes stay until saved, whatever happens meanwhile', async ({ page }) => {
  test.setTimeout(90_000);
  const r = await lookUp<Restaurant>('/restaurant');
  await fromAddress(page, 21);
  const uri = await setUpTwoStep(page, r.email);
  expect(new URL(uri).searchParams.get('issuer')).toBe('Public Name');

  // Every question about who is here goes out with the old sign-in and comes back too late.
  let refused = 0;
  await page.route('**/api/staff-session', async (route) => {
    refused += 1;
    await route.fulfill({
      status: 401,
      json: { error: { code: 'UNAUTHORIZED', message: 'Not signed in' } },
    });
  });
  // A slow answer: the server is done, and the app does not know yet.
  await page.route('**/api/auth/two-factor/confirm', async (route) => {
    const answer = await route.fetch();
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    await route.fulfill({ response: answer });
  });
  await page.getByLabel('6-digit code').fill(totp(uri));
  await button(page, 'Turn on').click();
  await expect(recoveryCodes(page)).toHaveCount(8);
  await comeBack(page);
  // The phone's back button.
  await page.evaluate(() => window.history.back());
  await page.waitForTimeout(500);
  await expect(recoveryCodes(page)).toHaveCount(8);
  await expect(page.getByRole('navigation')).toBeHidden();
  expect(refused).toBe(0);

  await page.unroute('**/api/staff-session');
  const live = page.waitForRequest('**/api/live');
  await saved(page);
  await live;
  await expect(page.getByText('On', { exact: true })).toBeVisible();
  await comeBack(page);
  await expect(page.getByText('On', { exact: true })).toBeVisible();
  // Still signed in to the restaurant, not only by name.
  await page.getByRole('navigation').getByRole('link', { name: 'Home' }).click();
  await signedInAs(page, 'Owner');
  expect(await page.evaluate(async () => (await fetch('/api/staff-session')).status)).toBe(200);
});

test('recovery codes are shown when the answer to turning it on is lost', async ({ page }) => {
  test.setTimeout(90_000);
  const r = await lookUp<Restaurant>('/restaurant');
  await fromAddress(page, 22);
  const uri = await setUpTwoStep(page, r.email);
  await page.route('**/api/auth/two-factor/confirm', loseAnswer);
  await page.getByLabel('6-digit code').fill(totp(uri));
  await button(page, 'Turn on').click();
  await expect(recoveryCodes(page)).toHaveCount(8);
  await comeBack(page);
  await saved(page);
  await expect(heading(page, 'Enter your code once more')).toBeVisible();
  await accessible(page, 'two-step-once-more');
  await comeBack(page);
  await page.getByLabel('6-digit code').fill(totp(uri, 1));
  await button(page, 'Stay signed in').click();
  await expect(page.getByText('On', { exact: true })).toBeVisible();
  await comeBack(page);
  await expect(page.getByText('On', { exact: true })).toBeVisible();
});

test('recovery codes never saved can be made again', async ({ page }) => {
  test.setTimeout(90_000);
  const r = await lookUp<Restaurant>('/restaurant');
  await fromAddress(page, 23);
  const uri = await setUpTwoStep(page, r.email);
  await page.getByLabel('6-digit code').fill(totp(uri));
  await button(page, 'Turn on').click();
  await expect(recoveryCodes(page)).toHaveCount(8);
  const old = await recoveryCodes(page).allInnerTexts();

  // Closed before saving them.
  await page.reload();
  await expect(page.getByText('On', { exact: true })).toBeVisible();
  await accessible(page, 'two-step-on');
  await button(page, 'Make new').click();
  await accessible(page, 'recovery-codes-renew');
  await page.getByLabel('6-digit code').fill('000000');
  await button(page, 'Make new codes').click();
  await expect(page.getByText('That code did not work.', { exact: false })).toBeVisible();
  await page.getByLabel('6-digit code').fill(totp(uri, 1));
  await button(page, 'Make new codes').click();
  await expect(recoveryCodes(page)).toHaveCount(8);
  await accessible(page, 'recovery-codes-new');
  const fresh = await recoveryCodes(page).allInnerTexts();
  expect(new Set([...old, ...fresh]).size).toBe(16);
  await saved(page);

  await settings(page);
  await button(page, 'Sign out').click();
  await emailCode(page, r.email);
  await button(page, 'Use a recovery code').click();
  await page.getByLabel('Recovery code').fill(old[0] ?? '');
  await button(page, 'Sign in').click();
  await expect(page.getByText('That code did not work.', { exact: false })).toBeVisible();
  await page.getByLabel('Recovery code').fill(fresh[0] ?? '');
  await button(page, 'Sign in').click();
  await signedInAs(page, 'Owner');
});

test('a forgotten owner PIN, and the idle lock', async ({ page }) => {
  test.setTimeout(60_000);
  const r = await lookUp<Restaurant>('/restaurant');
  await fromAddress(page, 4);
  await page.goto('/');
  await emailCode(page, r.email);
  await signedInAs(page, 'Owner');
  await settings(page, 'Staff and roles');
  await addPerson(page, 'Meera', 'Owner');
  await settings(page, /Use this browser for staff/);
  await button(page, 'Counter').click();
  await button(page, 'Set up device').click();
  await expect(heading(page, 'Counter')).toBeVisible();

  // A forgotten owner PIN: proved by email, chosen again, and the email sign-in ends.
  await button(page, 'Owner forgot PIN').click();
  await emailCode(page, r.email);
  await page.getByLabel('New PIN').fill('8642');
  await accessible(page, 'owner-new-pin');
  await button(page, 'Save PIN').click();
  await expect(page.getByRole('list', { name: 'Staff' })).toBeVisible();
  await pinSignIn(page, 'Meera', '8642');
  await signedInAs(page, 'Meera');

  // Idle for longer than the device allows.
  await page.clock.install();
  await page.reload();
  await pinSignIn(page, 'Meera', '8642');
  await signedInAs(page, 'Meera');
  await page.clock.fastForward('04:00');
  await signedInAs(page, 'Meera');
  await page.clock.fastForward('02:00');
  await expect(button(page, 'Unlock as Meera')).toBeVisible();
  await accessible(page, 'idle-locked');

  // A waking tap on a sleeping till locks without firing the control underneath.
  await button(page, 'Unlock as Meera').click();
  await typePin(page, '8642');
  await signedInAs(page, 'Meera');
  // The finger is on the control before the time jumps, so the tap comes first. Otherwise something
  // in the background can notice the time and lock the screen before it.
  await page.getByRole('navigation').getByRole('link', { name: 'Settings' }).hover();
  // A little ahead: the clock runs on until it is paused, and cannot be paused in the past.
  await page.clock.pauseAt(await page.evaluate(() => Date.now() + 2_000));
  await page.clock.setSystemTime(await page.evaluate(() => Date.now() + 6 * 60_000));
  await page.mouse.down();
  await page.mouse.up();
  await expect(button(page, 'Unlock as Meera')).toBeVisible();
  expect(page.url()).not.toContain('#/settings');
});

test('360px and 1366px widths, dark mode, touch targets, and role filter reset', async ({
  page,
}) => {
  test.setTimeout(90_000);
  const r = await lookUp<Restaurant>('/restaurant');
  await fromAddress(page, 5);
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
  await page.setViewportSize({ width: 360, height: 800 });
  await page.goto('/');
  await expect(heading(page, 'Sign in to your restaurant')).toBeVisible();
  await accessible(page, 'email-360-dark');

  await emailCode(page, r.email);
  await signedInAs(page, 'Owner');
  await settings(page, 'Devices');
  await expect(link(page, 'Use this browser for staff')).toBeVisible();
  await accessible(page, 'devices-away-360-dark');

  await settings(page, 'Staff and roles');
  await addPerson(page, 'Meera', 'Owner');
  await addPerson(page, 'Ravi', 'Waiter');
  await page.getByRole('group', { name: 'Role' }).getByRole('button', { name: 'Waiter' }).click();
  await page.getByRole('button', { name: /^Ravi/ }).click();
  const sheet = page.getByRole('dialog');
  await sheet.getByLabel('Role').selectOption({ label: 'Cashier' });
  await sheet.getByRole('button', { name: 'Save' }).click();
  await expect(sheet).toBeHidden();
  await expect(page.getByText('No one has this role.')).toBeVisible();
  await accessible(page, 'staff-empty-filter-360-dark');
  await button(page, 'Show all').click();
  await expect(page.getByRole('list', { name: 'Staff' })).toContainText('Ravi');

  // Set up as a shared device so the header carries SyncBadge + Switch button at 360px.
  await settings(page, /Use this browser for staff/);
  await button(page, 'Counter').click();
  await button(page, 'Set up device').click();
  await pinSignIn(page, 'Meera');
  await signedInAs(page, 'Meera');
  await accessible(page, 'staff-home-360-dark');
  const title360 = await page.getByRole('heading', { level: 1 }).boundingBox();
  expect(title360?.width ?? 0).toBeGreaterThanOrEqual(40);

  await page.setViewportSize({ width: 1366, height: 800 });
  await accessible(page, 'staff-home-1366-dark');
  await page.emulateMedia({ colorScheme: 'light' });
  await accessible(page, 'staff-home-1366-light');
  await page.setViewportSize({ width: 360, height: 800 });
  await accessible(page, 'staff-home-360-light');
  const title360Light = await page.getByRole('heading', { level: 1 }).boundingBox();
  expect(title360Light?.width ?? 0).toBeGreaterThanOrEqual(40);
});
