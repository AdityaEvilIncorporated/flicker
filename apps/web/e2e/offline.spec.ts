import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { OfflineClient } from '@flicker/station/offline';
import { chromium, expect, test, type BrowserContext, type Page } from '@playwright/test';

/** The real app in a real browser profile, with the real server (apps/api/e2e/offline-server.ts). */
type WithClient = Window & { flickerOffline: OfflineClient };

interface Restaurant {
  tenantId: string;
  outletId: string;
  email: string;
}
const lookUp = async <T>(path: string) =>
  (await (await fetch(`http://127.0.0.1:3001${path}`)).json()) as T;
const sales = (r: Restaurant) =>
  lookUp<{ id: string; item: string; staff_id: string }[]>(`/sales?tenant=${r.tenantId}`);

const OWNER = { id: randomUUID(), name: 'Owner', role: 'owner', pin: '2580' };
const CASHIER = { id: randomUUID(), name: 'Asha', role: 'cashier', pin: '4826' };

async function post(page: Page, path: string, body: Record<string, unknown>) {
  const status = await page.evaluate(
    async ([to, json, id]) => {
      const res = await fetch(to, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-record-id': id },
        body: json,
      });
      return res.status;
    },
    [path, JSON.stringify(body), String(body['id'] ?? randomUUID())] as const,
  );
  expect([200, 201], path).toContain(status);
}

/** The owner's real sign-in, two staff, and this browser as the till. */
async function setUpTill(page: Page, r: Restaurant) {
  await post(page, '/api/auth/email-otp/send', { email: r.email });
  let otp: string | null = null;
  await expect.poll(async () => (otp = await lookUp(`/otp?email=${r.email}`))).toBeTruthy();
  await post(page, '/api/auth/email-otp/verify', { email: r.email, otp });
  await post(page, '/api/auth/select-tenant', { tenantId: r.tenantId });
  await post(page, '/api/staff', OWNER);
  await post(page, '/api/staff', CASHIER);
  const id = randomUUID();
  await post(page, '/api/devices', { id, name: `Till ${id}`, outletId: r.outletId });
}
async function signIn(page: Page, person: typeof CASHIER) {
  const input = { staffId: person.id, pin: person.pin };
  await post(page, '/api/staff-session', input);
  await page.evaluate((i) => (window as unknown as WithClient).flickerOffline.signedIn(i), input);
}
const save = (page: Page, item: string) =>
  page.evaluate(
    (i) => (window as unknown as WithClient).flickerOffline.save('shop.sale.add', { item: i }),
    item,
  );
const badge = (page: Page) => page.getByRole('status', { name: 'Sync' });

let profile: string;
let context: BrowserContext;

async function openBrowser(offline = false): Promise<Page> {
  context = await chromium.launchPersistentContext(profile, {
    baseURL: 'http://localhost:4173',
    offline,
  });
  const page = context.pages()[0] ?? (await context.newPage());
  await page.goto('/');
  return page;
}

test.beforeEach(async () => {
  profile = await mkdtemp(join(tmpdir(), 'flicker-profile-'));
});
test.afterEach(async () => {
  await context.close();
  await rm(profile, { recursive: true, force: true });
});

test('go offline, save, close the browser, reopen, reconnect: exactly one of each', async () => {
  const r = await lookUp<Restaurant>('/restaurant');
  let page = await openBrowser();
  await expect(badge(page)).toBeEmpty();
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined));
  await setUpTill(page, r);
  await signIn(page, CASHIER);
  await expect(badge(page)).toHaveText('Synced');
  await save(page, 'online');
  await expect.poll(async () => (await sales(r)).length).toBe(1);

  await context.setOffline(true);
  await save(page, 'offline 1');
  await save(page, 'offline 2');
  await expect(badge(page)).toHaveText('Offline, 2 waiting');
  await context.close();

  // The app itself opens from the device, still without internet.
  page = await openBrowser(true);
  await expect(page.getByRole('heading', { name: 'Staff' })).toBeVisible();
  await expect(badge(page)).toHaveText('Offline, 2 waiting');
  await page.evaluate((i) => (window as unknown as WithClient).flickerOffline.signInOffline(i), {
    staffId: CASHIER.id,
    pin: CASHIER.pin,
  });
  await save(page, 'offline 3');
  expect(await sales(r)).toHaveLength(1);

  // Two tabs come back online at the same moment.
  const second = await context.newPage();
  await second.goto('/');
  await context.setOffline(false);
  await expect(badge(page)).toHaveText('Synced');
  await expect(badge(second)).toHaveText('Synced');
  const rows = await sales(r);
  expect(rows.map((s) => s.item)).toEqual(['offline 1', 'offline 2', 'offline 3', 'online']);
  expect(new Set(rows.map((s) => s.staff_id))).toEqual(new Set([CASHIER.id]));
});

test('after another restaurant signs in, the first one’s records stay closed and safe', async () => {
  const [a, b] = [await lookUp<Restaurant>('/restaurant'), await lookUp<Restaurant>('/restaurant')];
  const page = await openBrowser();
  await setUpTill(page, a);
  await signIn(page, CASHIER);
  await context.setOffline(true);
  await save(page, 'of the first');
  // The internet is back, but sending keeps failing until the device has changed hands.
  await context.route('**/api/sync', (route) => route.abort());
  await context.setOffline(false);

  await context.clearCookies();
  await setUpTill(page, b);
  await signIn(page, OWNER);
  await context.unroute('**/api/sync');
  await save(page, 'of the second');
  await expect.poll(async () => (await sales(b)).map((s) => s.item)).toEqual(['of the second']);
  const seen = await page.evaluate(() =>
    (window as unknown as WithClient).flickerOffline.records(),
  );
  expect(seen.map((s) => s.body)).toEqual([{ item: 'of the second' }]);
  await expect(page.getByRole('status', { name: 'Warnings' })).toContainText('1 unsent record');

  await context.clearCookies();
  await setUpTill(page, a);
  await signIn(page, CASHIER);
  await expect.poll(async () => (await sales(a)).map((s) => s.item)).toEqual(['of the first']);
  expect((await sales(b)).map((s) => s.item)).toEqual(['of the second']);
});

test('the saved app never holds answers of the server', async () => {
  const page = await openBrowser();
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined));
  await page.reload();
  await page.evaluate(() => fetch('/api/health').then((res) => res.status));
  const cached = await page.evaluate(async () => {
    const paths: string[] = [];
    for (const name of await caches.keys()) {
      for (const { url } of await (await caches.open(name)).keys())
        paths.push(new URL(url).pathname);
    }
    return paths;
  });
  expect(cached).toContain('/');
  expect(cached.filter((path) => path.startsWith('/api') || path.includes('worker'))).toEqual([]);
});
