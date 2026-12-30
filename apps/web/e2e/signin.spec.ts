import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import {
  CASHIER,
  lookUp,
  OWNER,
  sales,
  setUpSecondDevice,
  setUpTill,
  type Restaurant,
  type WithClient,
} from './restaurant';

/** Ways a lock, a removal or an outage could let the wrong person in, or nobody at all. */

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const names = (page: Page) => page.getByRole('list', { name: 'Staff' });
const removedHeading = (page: Page) =>
  page.getByRole('heading', { name: 'This device was removed' });
const signedInAs = (page: Page, name: string) =>
  expect(page.getByRole('heading', { level: 1, name, exact: true })).toBeVisible({
    timeout: 20_000,
  });

async function pin(page: Page, name: string, digits: string) {
  await names(page)
    .getByRole('button', { name: new RegExp(`^${name}`) })
    .click();
  for (const digit of digits) await button(page, digit).click();
  await button(page, 'Unlock').click();
}
async function switchTo(page: Page, who: typeof CASHIER) {
  await button(page, 'Switch').click();
  await pin(page, who.name, who.pin);
}
async function lock(page: Page) {
  await page.getByRole('navigation').getByRole('link', { name: 'Settings' }).click();
  await button(page, 'Lock screen').click();
}
const save = (page: Page, item: string) =>
  page.evaluate(async (i) => {
    try {
      await (window as unknown as WithClient).flickerOffline.save('shop.sale.add', { item: i });
      return 'saved';
    } catch (error) {
      return String((error as { code?: string }).code);
    }
  }, item);
const soldBy = async (r: Restaurant, item: string) =>
  (await sales(r)).find((s) => s.item === item)?.staff_id;

/** A till with both people known to it, and the owner signed in. */
async function till(page: Page) {
  const r = await lookUp<Restaurant>('/restaurant');
  await page.goto('/');
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined));
  await setUpTill(page, r);
  await page.reload();
  await pin(page, CASHIER.name, CASHIER.pin);
  await signedInAs(page, CASHIER.name);
  await switchTo(page, OWNER);
  await signedInAs(page, OWNER.name);
  return r;
}

const removeThisDevice = (page: Page) =>
  page.evaluate(async () => {
    const { device } = (await (await fetch('/api/device')).json()) as { device: { id: string } };
    await fetch(`/api/devices/${device.id}/remove`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-record-id': crypto.randomUUID() },
      body: '{}',
    });
  });

test('a removed device keeps no names and takes no PIN', async ({ page, context, browser }) => {
  const r = await till(page);
  const other = await browser.newContext();
  const second = await other.newPage();
  await second.goto('/');
  await setUpSecondDevice(second, r);
  await removeThisDevice(page);
  await expect(removedHeading(page)).toBeVisible({ timeout: 15_000 });
  await expect
    .poll(() =>
      page.evaluate(async () => {
        try {
          return (await (window as unknown as WithClient).flickerOffline.people()).length;
        } catch {
          return 0;
        }
      }),
    )
    .toBe(0);
  await context.setOffline(true);
  await page.reload();
  await expect(page.getByRole('heading', { name: 'No connection' })).toBeVisible();
  await expect(names(page)).toBeHidden();
  await other.close();
});

test('a wrong PIN and a reload do not undo a lock the server never heard', async ({
  page,
  context,
}) => {
  await till(page);
  await context.setOffline(true);
  await lock(page);
  await expect(names(page)).toBeVisible();
  // The internet is slow to answer: the lock still does not arrive, nor does the PIN.
  await context.route('**/api/staff-session', () => undefined);
  await context.route('**/api/staff-session/lock', (route) => route.abort());
  await context.setOffline(false);
  await pin(page, OWNER.name, '9999');
  await context.unrouteAll({ behavior: 'ignoreErrors' });
  await page.reload();
  await expect(names(page)).toBeVisible({ timeout: 20_000 });
  await expect(page.getByRole('navigation')).toBeHidden();
});

test('a PIN given offline is asked again before the server sign-in is used', async ({
  page,
  context,
}) => {
  await till(page);
  await context.setOffline(true);
  await lock(page);
  await pin(page, OWNER.name, OWNER.pin);
  await signedInAs(page, OWNER.name);
  await context.setOffline(false);
  await expect(names(page)).toBeVisible({ timeout: 20_000 });
});

test('with the server down but the network up, people still sign in', async ({ page, context }) => {
  await till(page);
  await context.route('**/api/**', (route) =>
    route.fulfill({ status: 502, contentType: 'text/html', body: '<html>Bad gateway</html>' }),
  );
  await lock(page);
  await expect(names(page)).toBeVisible();
  await page.reload();
  await pin(page, CASHIER.name, CASHIER.pin);
  await signedInAs(page, CASHIER.name);
});

test('with no answer at all, a PIN still opens the till in time', async ({ page, context }) => {
  test.setTimeout(60_000);
  await till(page);
  await context.route('**/api/**', () => undefined);
  await lock(page);
  await pin(page, CASHIER.name, CASHIER.pin);
  await signedInAs(page, CASHIER.name);
});

test('after a reload the PIN is asked, and then records save as that person', async ({ page }) => {
  const r = await till(page);
  await page.reload();
  await expect(names(page)).toBeVisible();
  await pin(page, OWNER.name, OWNER.pin);
  await signedInAs(page, OWNER.name);
  expect(await save(page, 'after reload')).toBe('saved');
  await expect.poll(() => soldBy(r, 'after reload')).toBe(OWNER.id);
});

test('a switch in another tab never files records under the wrong person', async ({
  page,
  context,
}) => {
  const r = await till(page);
  const two = await context.newPage();
  await two.goto('/');
  await pin(two, CASHIER.name, CASHIER.pin);
  await signedInAs(two, CASHIER.name);
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect(names(page)).toBeVisible();
  expect(await save(page, 'first tab')).toBe('PIN_REQUIRED');
  expect(await save(two, 'second tab')).toBe('saved');
  await expect.poll(() => soldBy(r, 'second tab')).toBe(CASHIER.id);
});

test('a late answer from before a sign-in does not lock out the person who came since', async ({
  page,
  context,
}) => {
  const r = await till(page);
  // Until the lock is answered, and the names after it, the app does not ask who is here.
  const locked = page.waitForResponse('**/api/staff-session/lock');
  const listed = page.waitForResponse('**/api/device');
  await lock(page);
  await Promise.all([locked, listed]);
  await expect(names(page)).toBeVisible();
  let answer: () => void = () => undefined;
  const released = new Promise<void>((resolve) => (answer = resolve));
  let asked = 0;
  await context.route('**/api/staff-session', async (route) => {
    if (route.request().method() !== 'GET' || asked++ > 0) return route.continue();
    // On a slow line: the server said "nobody" before the PIN, and it arrives after it.
    const response = await route.fetch();
    expect(response.status()).toBe(401);
    await released;
    return route.fulfill({ response });
  });
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect.poll(() => asked).toBe(1);
  await pin(page, CASHIER.name, CASHIER.pin);
  await signedInAs(page, CASHIER.name);
  const late = page.waitForResponse(
    (res) => res.url().endsWith('/api/staff-session') && res.status() === 401,
  );
  answer();
  await late;
  // It asks again, and now the server says who is here.
  await expect.poll(() => asked).toBeGreaterThan(2);
  expect(await save(page, 'after the late answer')).toBe('saved');
  await expect.poll(() => soldBy(r, 'after the late answer')).toBe(CASHIER.id);
});

test('a late answer to the lock itself does not sign out the person who came since', async ({
  page,
  context,
}) => {
  const r = await till(page);
  let answer: () => void = () => undefined;
  const released = new Promise<void>((resolve) => (answer = resolve));
  let asked = 0;
  await context.route('**/api/staff-session/lock', async (route) => {
    if (asked++ > 0) return route.continue();
    const response = await route.fetch();
    await released;
    return route.fulfill({ response });
  });
  await lock(page);
  await expect.poll(() => asked).toBe(1);
  await pin(page, CASHIER.name, CASHIER.pin);
  await signedInAs(page, CASHIER.name);
  const late = page.waitForResponse('**/api/staff-session/lock');
  const after = page.waitForResponse(
    (res) => res.url().endsWith('/api/staff-session') && res.request().method() === 'GET',
  );
  answer();
  await late;
  expect((await after).status()).toBe(200);
  await signedInAs(page, CASHIER.name);
  expect(await save(page, 'after the late lock')).toBe('saved');
  await expect.poll(() => soldBy(r, 'after the late lock')).toBe(CASHIER.id);
});

test('if the device cannot be made ready, nothing is saved as the person before', async ({
  page,
  context,
}) => {
  const r = await till(page);
  await context.route('**/api/offline/start', (route) =>
    route.fulfill({ status: 403, json: { error: { code: 'FORBIDDEN', message: 'No' } } }),
  );
  // And the device no longer knows them, so it cannot check the PIN by itself either.
  await page.evaluate(async () => {
    for (const { name } of await indexedDB.databases()) {
      await new Promise<void>((done) => {
        const opening = indexedDB.open(name ?? '');
        opening.onsuccess = () => {
          const db = opening.result;
          if (!db.objectStoreNames.contains('people')) return done();
          const change = db.transaction('people', 'readwrite');
          change.objectStore('people').clear();
          change.oncomplete = () => done();
        };
      });
    }
  });
  await switchTo(page, CASHIER);
  await signedInAs(page, CASHIER.name);
  expect(await save(page, 'mixed')).toBe('PIN_REQUIRED');
  expect(await soldBy(r, 'mixed')).toBeUndefined();
});

test('a device removed while locked says so at the next PIN', async ({ page, context }) => {
  await till(page);
  await lock(page);
  await expect(names(page)).toBeVisible();
  // What the server answers once the device is removed: told once, then an unknown browser.
  await context.route('**/api/staff-session', (route) => {
    const code = route.request().method() === 'POST' ? 'DEVICE_REMOVED' : 'UNAUTHORIZED';
    return route.fulfill({ status: 401, json: { error: { code, message: 'No' } } });
  });
  await pin(page, CASHIER.name, CASHIER.pin);
  await expect(removedHeading(page)).toBeVisible();
});

test('a person the owner stopped does not get back in when the internet drops', async ({
  page,
  context,
  browser,
}) => {
  const r = await till(page);
  await switchTo(page, CASHIER);
  await signedInAs(page, CASHIER.name);
  const other = await browser.newContext();
  const second = await other.newPage();
  await second.goto('/');
  await setUpSecondDevice(second, r);
  await second.reload();
  await pin(second, OWNER.name, OWNER.pin);
  await signedInAs(second, OWNER.name);
  await second.evaluate(async (id) => {
    await fetch(`/api/staff/${id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', 'x-record-id': id },
      body: '{"active":false}',
    });
  }, CASHIER.id);
  await expect(names(page)).toBeVisible({ timeout: 15_000 });

  await context.setOffline(true);
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  // Long enough for the app to have answered, had it been going to let them in.
  await page.waitForTimeout(2_000);
  await expect(names(page)).toBeVisible();
  await expect(page.getByRole('navigation')).toBeHidden();
  await other.close();
});

test('without the internet a person has their own menu, not the last one’s', async ({
  page,
  context,
}) => {
  await till(page);
  const cook = { id: randomUUID(), name: 'Kito', role: 'kitchen', pin: '1593' };
  await page.evaluate(async (person) => {
    await fetch('/api/staff', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-record-id': person.id },
      body: JSON.stringify(person),
    });
  }, cook);
  const customers = page.getByRole('navigation').getByRole('link', { name: 'Customers' });
  await page.reload();
  await pin(page, cook.name, cook.pin);
  await signedInAs(page, cook.name);
  await expect(customers).toBeHidden();
  await switchTo(page, OWNER);
  await signedInAs(page, OWNER.name);
  await expect(customers).toBeVisible();

  await context.setOffline(true);
  await switchTo(page, cook);
  await signedInAs(page, cook.name);
  await expect(customers).toBeHidden();
  await switchTo(page, OWNER);
  await signedInAs(page, OWNER.name);
  await expect(customers).toBeVisible();
});
