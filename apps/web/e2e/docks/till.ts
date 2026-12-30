import { randomUUID } from 'node:crypto';
import AxeBuilder from '@axe-core/playwright';
import { expect, type Browser, type Page } from '@playwright/test';
import { ownAddress } from '../address';

/** What the browser tests of the order screens share: a restaurant, its people and its menu. */

export const lookUp = async <T>(path: string) =>
  (await (await fetch(`http://127.0.0.1:3001${path}`)).json()) as T;

export const person = (name: string, role: string, pin: string) => ({
  id: randomUUID(),
  name,
  role,
  pin,
});
export const OWNER = person('Meera', 'owner', '2580');
export const MANAGER = person('Farah', 'manager', '8642');
export const WAITER = person('Ravi', 'waiter', '4826');
export const CASHIER = person('Kiran', 'cashier', '1593');
export const KITCHEN = person('Asha', 'kitchen', '7391');

export async function post(page: Page, path: string, body: Record<string, unknown>) {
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

export async function accessible(page: Page, name: string) {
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
  await page.screenshot({ path: `test-results/orders/${name}.png` });
}

export const comeBack = (page: Page) =>
  page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));

export async function signIn(page: Page, who: typeof OWNER) {
  await comeBack(page);
  const change = page.getByRole('button', { name: 'Switch', exact: true });
  const names = page.getByRole('list', { name: 'Staff' });
  await expect(change.or(names)).toBeVisible();
  if (await change.isVisible()) await change.click();
  await names.getByRole('button', { name: new RegExp(`^${who.name}`) }).click();
  for (const digit of who.pin) await page.getByRole('button', { name: digit, exact: true }).click();
  await page.getByRole('button', { name: 'Unlock', exact: true }).click();
  await expect(page.getByRole('navigation', { name: 'Main' })).toBeVisible();
}

export interface Restaurant {
  tenantId: string;
  outletId: string;
  email: string;
}

/** The owner signs in by email on this browser. */
export async function ownerSignsIn(page: Page, r: Restaurant) {
  // Its own address, so that the sign-in limit counts each test alone.
  await page.setExtraHTTPHeaders(ownAddress());
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  const before = await lookUp<string | null>(`/otp?email=${r.email}`);
  await post(page, '/api/auth/email-otp/send', { email: r.email });
  let otp: string | null = null;
  await expect
    .poll(async () => (otp = await lookUp<string | null>(`/otp?email=${r.email}`)) !== before)
    .toBe(true);
  await post(page, '/api/auth/email-otp/verify', { email: r.email, otp });
  await post(page, '/api/auth/select-tenant', { tenantId: r.tenantId });
}

/** One more device of a restaurant that `setUp` made. */
export async function setUpAnother(page: Page, r: Restaurant, name: string) {
  await ownerSignsIn(page, r);
  await post(page, '/api/devices', { id: randomUUID(), name, outletId: r.outletId });
}

/** `till: false` leaves the browser as the owner's own, which keeps no records. */
export async function setUp(page: Page, docks: string, { till = true } = {}) {
  const r = await lookUp<Restaurant>(`/restaurant?dock=${docks}`);
  await ownerSignsIn(page, r);
  for (const who of [OWNER, MANAGER, WAITER, CASHIER, KITCHEN]) {
    await post(page, '/api/staff', who);
  }
  if (!till) {
    await page.goto('/');
    await expect(page.getByRole('navigation', { name: 'Main' })).toBeVisible();
    return r;
  }
  await post(page, '/api/devices', { id: randomUUID(), name: 'Till', outletId: r.outletId });
  await signIn(page, OWNER);
  return r;
}

export const item = (categoryId: string, taxId: string, name: string, extra: object) => ({
  categoryId,
  taxId,
  photoId: null,
  name,
  description: null,
  diet: 'veg',
  soldBy: 'piece',
  channels: ['dine_in', 'parcel'],
  prices: { pricePaise: 5000, parcelPaise: null, deliveryPaise: null },
  variants: [],
  groups: [],
  parts: [],
  ...extra,
});

export const price = (pricePaise: number, parcelPaise: number | null = null) => ({
  prices: { pricePaise, parcelPaise, deliveryPaise: null },
});

export async function addMenu(page: Page) {
  const [dosa, drinks, taxId] = [randomUUID(), randomUUID(), randomUUID()];
  await post(page, '/api/docks/menu/categories', { id: dosa, record: { name: 'Tiffin' } });
  await post(page, '/api/docks/menu/categories', { id: drinks, record: { name: 'Drinks' } });
  await post(page, '/api/docks/menu/taxes', {
    id: taxId,
    record: { name: 'GST 5%', taxClass: 'gst_5' },
  });
  const items = [
    item(dosa, taxId, 'Masala dosa', price(14000)),
    item(dosa, taxId, 'Medu vada', price(7500)),
    item(dosa, taxId, 'Kaju sweet', { ...price(90000), soldBy: 'weight' }),
    item(dosa, taxId, 'Burfi', {
      soldBy: 'weight',
      prices: null,
      variants: [
        { id: randomUUID(), name: 'Plain', ...price(50000).prices },
        { id: randomUUID(), name: 'Pista', ...price(120000).prices },
      ],
    }),
    item(drinks, taxId, 'Filter coffee', price(4500, 5000)),
    item(drinks, taxId, 'Lassi', {
      prices: null,
      variants: [
        { id: randomUUID(), name: 'Small', ...price(6000).prices },
        { id: randomUUID(), name: 'Large', ...price(9000).prices },
      ],
      groups: [
        {
          id: randomUUID(),
          name: 'Flavour',
          min: 1,
          max: 1,
          choices: ['Sweet', 'Salted'].map((name) => ({ id: randomUUID(), name, pricePaise: 0 })),
        },
      ],
    }),
  ];
  for (const record of items) {
    await post(page, '/api/docks/menu/items', { id: randomUUID(), record });
  }
}

export const nav = (page: Page, name: string) =>
  page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name, exact: true }).click();
export const button = (page: Page, name: string | RegExp) =>
  page.getByRole('button', { name, exact: typeof name === 'string' });
export const link = (page: Page, name: string | RegExp) =>
  page.getByRole('link', { name, exact: typeof name === 'string' });
export const heading = (page: Page, name: string | RegExp) => page.getByRole('heading', { name });
export const add = (page: Page, name: string) => button(page, `Add ${name}`).click();

export async function call(page: Page, path: string, body?: object) {
  return page.evaluate(
    async ([to, json, id]) => {
      const res = await fetch(to, {
        method: json ? 'POST' : 'GET',
        headers: { 'content-type': 'application/json', 'x-record-id': id },
        ...(json ? { body: json } : {}),
      });
      return (await res.json()) as unknown;
    },
    [
      path,
      body ? JSON.stringify(body) : '',
      String((body as { id?: string })?.id ?? randomUUID()),
    ] as const,
  );
}

export function must<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error('missing');
  return value;
}

export interface Listed {
  orderId: string;
  token: string | null;
  staffId: string | null;
  madeOffline: boolean;
  stage: string;
  markedPaid: boolean;
  totalPaise: number;
  place: { name: string; sittingId: string } | null;
  lines: { name: string; variantName: string | null }[];
}
export const listed = async (page: Page) =>
  ((await call(page, '/api/docks/orders/orders?open=true&limit=200')) as { orders: Listed[] })
    .orders;

/** The diner app. */
export const DINER = 'http://127.0.0.1:4174';
export const go = (page: Page, hash: string) =>
  page.evaluate((to) => (window.location.hash = to), hash);

/** A diner's phone on a page of a restaurant with the menu of `addMenu`. */
export async function phoneAt(browser: Browser, address: string) {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
  });
  const phone = await context.newPage();
  await phone.goto(address);
  await expect(phone.getByRole('heading', { name: 'Tiffin' })).toBeVisible();
  return phone;
}

export async function saveNumber(page: Page, number: string) {
  await go(page, '#/d/menu/public');
  await page.getByLabel("Restaurant's WhatsApp number").fill(number);
  await button(page, 'Save number').click();
  await expect(page.getByText(/Number saved|WhatsApp ordering is off/).first()).toBeVisible();
}
