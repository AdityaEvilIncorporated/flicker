import { randomUUID } from 'node:crypto';
import { expect, test, type BrowserContext, type Page, type Route } from '@playwright/test';

const STAFF_URL = 'http://localhost:4183';
const ORDER_URL = 'http://localhost:4184/order-index.html';
const HELPER_URL = 'http://127.0.0.1:3011';

const helper = async <T>(path: string): Promise<T> =>
  (await (await fetch(`${HELPER_URL}${path}`)).json()) as T;

interface Restaurant {
  tenantId: string;
  outletId: string;
  email: string;
}

interface TapState {
  liveUrls: string[];
  rawChunks: string[];
  cartGets: number;
}

async function installSseTap(page: Page) {
  await page.addInitScript(() => {
    const state = { liveUrls: [] as string[], rawChunks: [] as string[], cartGets: 0 };
    (window as unknown as { __liveTap: typeof state }).__liveTap = state;
    const orig = window.fetch.bind(window);
    window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url.includes('/docks/live-orders/cart') && (!init?.method || init.method === 'GET')) {
        state.cartGets++;
      }
      const res = await orig(input, init);
      if (url.endsWith('/live') || url.includes('/live?')) {
        state.liveUrls.push(url);
        if (res.body) {
          const [tap, pass] = res.body.tee();
          void (async () => {
            const reader = tap.getReader();
            const decoder = new TextDecoder();
            for (;;) {
              const { done, value } = await reader.read();
              if (done) break;
              state.rawChunks.push(decoder.decode(value, { stream: true }));
            }
          })().catch(() => undefined);
          return new Response(pass, {
            status: res.status,
            statusText: res.statusText,
            headers: res.headers,
          });
        }
      }
      return res;
    };
  });
}

const getTap = (page: Page) =>
  page.evaluate(() => (window as unknown as { __liveTap: TapState }).__liveTap);

async function apiPost<T = Record<string, unknown>>(
  page: Page,
  path: string,
  body: Record<string, unknown>,
  id: string = randomUUID(),
): Promise<T> {
  const result = await page.evaluate(
    async ([to, json, recordId]) => {
      const res = await fetch(to, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-record-id': recordId },
        body: json,
      });
      return { status: res.status, data: await res.json().catch(() => ({})) };
    },
    [path, JSON.stringify(body), id] as const,
  );
  expect([200, 201], `${path} failed with ${result.status}`).toContain(result.status);
  return result.data as T;
}

async function signInOwner(page: Page, r: Restaurant) {
  await page.goto(STAFF_URL);
  // The first page waits for the development server to prepare everything.
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible({ timeout: 20_000 });
  await apiPost(page, '/api/auth/email-otp/send', { email: r.email });
  let otp: string | null = null;
  await expect
    .poll(async () => (otp = await helper<string | null>(`/otp?email=${r.email}`)))
    .toBeTruthy();
  await apiPost(page, '/api/auth/email-otp/verify', { email: r.email, otp });
  await apiPost(page, '/api/auth/select-tenant', { tenantId: r.tenantId });
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect(page.getByRole('navigation')).toBeVisible();
}

async function signInWaiterDevice(
  page: Page,
  r: Restaurant,
  waiter: { id: string; name: string; pin: string },
) {
  await signInOwner(page, r);
  const deviceId = randomUUID();
  await apiPost(
    page,
    '/api/devices',
    { id: deviceId, name: 'Till 2', outletId: r.outletId },
    deviceId,
  );
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect(page.getByRole('list', { name: 'Staff' })).toBeVisible();
  await page
    .getByRole('list', { name: 'Staff' })
    .getByRole('button', { name: new RegExp(`^${waiter.name}`) })
    .click();
  for (const digit of waiter.pin) {
    await page.getByRole('button', { name: digit, exact: true }).click();
  }
  await expect(page.getByRole('navigation')).toBeVisible();
}

async function openPhone(browserCtx: BrowserContext, code: string) {
  const page = await browserCtx.newPage();
  await installSseTap(page);
  await page.goto(ORDER_URL);
  const { visitId } = await apiPost<{ visitId: string }>(page, '/api/visits', { code });
  await page.goto(`${ORDER_URL}?visitId=${visitId}#/d/live-orders/cart`);
  await expect(page.getByTestId('diner-live-counts')).toBeVisible();
  return { page, visitId };
}

test('live updates work across two staff devices and three diner phones with strict isolation', async ({
  browser,
}) => {
  const r = await helper<Restaurant>('/restaurant');
  const waiter = { id: randomUUID(), name: 'Ravi', role: 'waiter', pin: '4826' };
  // A device can be set up only once an owner has a PIN.
  const owner = { id: randomUUID(), name: 'Owner', role: 'owner', pin: '2580' };
  const table1 = randomUUID();
  const table2 = randomUUID();

  const staffCtx1 = await browser.newContext();
  const staffCtx2 = await browser.newContext();
  const phoneCtx1 = await browser.newContext();
  const phoneCtx2 = await browser.newContext();
  const phoneCtx3 = await browser.newContext();

  try {
    const staff1 = await staffCtx1.newPage();
    const staff2 = await staffCtx2.newPage();
    await installSseTap(staff1);
    await installSseTap(staff2);

    await signInOwner(staff1, r);
    for (const who of [owner, waiter]) await apiPost(staff1, '/api/staff', who, who.id);
    const code1 = await apiPost<{ code: string }>(
      staff1,
      `/api/docks/live-orders/places/${table1}/code`,
      {},
    );
    const code2 = await apiPost<{ code: string }>(
      staff1,
      `/api/docks/live-orders/places/${table2}/code`,
      {},
    );

    await signInWaiterDevice(staff2, r, waiter);

    // Open Live Orders on both staff devices.
    await staff1.getByRole('navigation').getByRole('link', { name: 'Live Orders' }).click();
    await staff2.getByRole('navigation').getByRole('link', { name: 'Live Orders' }).click();
    await expect(staff1.getByTestId('staff-live-counts')).toBeVisible();
    await expect(staff2.getByTestId('staff-live-counts')).toBeVisible();

    // Open 3 diner phones: p1 & p2 share table 1, p3 is at table 2.
    const p1 = await openPhone(phoneCtx1, code1.code);
    const p2 = await openPhone(phoneCtx2, code1.code);
    const p3 = await openPhone(phoneCtx3, code2.code);

    // Wait for initial SSE reload signal on all 5 screens.
    await expect.poll(async () => (await getTap(staff1)).liveUrls.length).toBeGreaterThanOrEqual(1);
    await expect.poll(async () => (await getTap(staff2)).liveUrls.length).toBeGreaterThanOrEqual(1);
    await expect.poll(async () => (await getTap(p1.page)).liveUrls.length).toBe(1);
    await expect.poll(async () => (await getTap(p2.page)).liveUrls.length).toBe(1);
    await expect.poll(async () => (await getTap(p3.page)).liveUrls.length).toBe(1);

    // 1. Staff 1 creates an item with personal/sensitive fields; Staff 2 updates within 2s without reload.
    await apiPost(staff1, '/api/docks/live-orders/items', {
      id: randomUUID(),
      title: 'Paneer Tikka',
      price: 29900,
      note: 'Asha 9000012345',
    });
    await expect(staff2.getByTestId('staff-items')).toContainText('Paneer Tikka', {
      timeout: 2_500,
    });

    // 2. Updates to another dock (live-other) do NOT trigger live-orders record event.
    const beforeOtherEvents = await staff2.getByTestId('staff-live-counts').textContent();
    await apiPost(staff1, '/api/docks/live-other/ping', {});
    await staff2.waitForTimeout(350);
    await expect(staff2.getByTestId('staff-live-counts')).toHaveText(beforeOtherEvents ?? '');

    // 3. Switch update reaches Staff 2 automatically.
    await expect(
      staff2.getByRole('navigation').getByRole('link', { name: 'Live Other' }),
    ).toBeVisible();
    await apiPost(staff1, '/api/docks/live-other/disable', { confirm: true });
    await expect(
      staff2.getByRole('navigation').getByRole('link', { name: 'Live Other' }),
    ).toBeHidden({
      timeout: 2_500,
    });

    // 4. Diner phone 1 adds to table 1 cart -> phones 1 & 2 update live; phone 3 does NOT.
    const p3GetsBefore = (await getTap(p3.page)).cartGets;
    await apiPost(p1.page, `/api/visits/${p1.visitId}/docks/live-orders/cart/add`, {
      id: randomUUID(),
      name: 'Masala Dosa',
      price: 18000,
      note: 'extra crisp',
    });
    await expect(p1.page.getByTestId('diner-items')).toContainText('Masala Dosa', {
      timeout: 2_500,
    });
    await expect(p2.page.getByTestId('diner-items')).toContainText('Masala Dosa', {
      timeout: 2_500,
    });
    await p3.page.waitForTimeout(350);
    await expect(p3.page.getByTestId('diner-items')).not.toContainText('Masala Dosa');
    expect((await getTap(p3.page)).cartGets).toBe(p3GetsBefore);

    // 5. Diner phone 3 adds to table 2 cart -> phone 3 updates; phones 1 & 2 do NOT.
    await apiPost(p3.page, `/api/visits/${p3.visitId}/docks/live-orders/cart/add`, {
      id: randomUUID(),
      name: 'Filter Coffee',
      price: 6000,
      note: 'less sugar',
    });
    await expect(p3.page.getByTestId('diner-items')).toContainText('Filter Coffee', {
      timeout: 2_500,
    });
    await p1.page.waitForTimeout(300);
    await expect(p1.page.getByTestId('diner-items')).not.toContainText('Filter Coffee');
    await expect(p2.page.getByTestId('diner-items')).not.toContainText('Filter Coffee');

    // Many changes at once: every phone ends up right, without asking once for each change.
    const p2GetsBefore = (await getTap(p2.page)).cartGets;
    await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        apiPost(p1.page, `/api/visits/${p1.visitId}/docks/live-orders/cart/add`, {
          id: randomUUID(),
          name: `Burst ${i}.`,
        }),
      ),
    );
    for (const p of [p1, p2]) {
      await expect(p.page.getByTestId('diner-items').getByText(/^Burst/)).toHaveCount(20, {
        timeout: 2_500,
      });
    }
    expect((await getTap(p2.page)).cartGets - p2GetsBefore).toBeLessThan(10);

    // A phone that lost its network hears what it missed as soon as it is back.
    await phoneCtx2.setOffline(true);
    await apiPost(p1.page, `/api/visits/${p1.visitId}/docks/live-orders/cart/add`, {
      id: randomUUID(),
      name: 'Missed Lassi',
    });
    await expect(p1.page.getByTestId('diner-items')).toContainText('Missed Lassi');
    await phoneCtx2.setOffline(false);
    await expect(p2.page.getByTestId('diner-items')).toContainText('Missed Lassi', {
      timeout: 2_500,
    });

    // The notice arrives but the load it asks for fails: the phone tries again by itself.
    const cart = '**/docks/live-orders/cart';
    for (const [name, fail] of [
      ['No network', (route: Route) => route.abort()],
      ['Cut off half way', (route: Route) => route.fulfill({ status: 200, body: '{"items":[' })],
    ] as const) {
      let failed = 0;
      await p2.page.route(cart, (route) => {
        failed++;
        return fail(route);
      });
      await apiPost(p1.page, `/api/visits/${p1.visitId}/docks/live-orders/cart/add`, {
        id: randomUUID(),
        name,
      });
      await expect.poll(() => failed).toBeGreaterThan(0);
      await expect(p2.page.getByTestId('diner-items')).toContainText('Missed Lassi');
      await expect(p2.page.getByTestId('diner-items')).not.toContainText(name);
      await p2.page.unroute(cart);
      await expect(p2.page.getByTestId('diner-items')).toContainText(name, { timeout: 6_000 });
    }

    // 6. Server restart gap: new records seeded during downtime load automatically when server returns.
    await helper(`/seed-item?tenantId=${r.tenantId}&title=GapSamosa`);
    await helper(`/seed-cart?tenantId=${r.tenantId}&placeId=${table1}&name=GapIdli`);
    await helper('/restart');
    await expect(staff2.getByTestId('staff-items')).toContainText('GapSamosa', { timeout: 10_000 });
    await expect(p1.page.getByTestId('diner-items')).toContainText('GapIdli', { timeout: 10_000 });
    await expect(p2.page.getByTestId('diner-items')).toContainText('GapIdli', { timeout: 10_000 });

    // 7. Freeing table 1 ends phones 1 & 2 immediately with no further live reconnects; phone 3 stays live.
    const p1LiveBeforeEnd = (await getTap(p1.page)).liveUrls.length;
    const p2LiveBeforeEnd = (await getTap(p2.page)).liveUrls.length;
    await apiPost(staff1, `/api/docks/live-orders/places/${table1}/free`, {});
    await expect(p1.page.getByRole('heading', { name: 'This visit has ended' })).toBeVisible({
      timeout: 2_500,
    });
    await expect(p2.page.getByRole('heading', { name: 'This visit has ended' })).toBeVisible({
      timeout: 2_500,
    });
    await p1.page.waitForTimeout(500);
    expect((await getTap(p1.page)).liveUrls.length).toBe(p1LiveBeforeEnd);
    expect((await getTap(p2.page)).liveUrls.length).toBe(p2LiveBeforeEnd);

    // Phone 3 still gets live updates after table 1 ended.
    await apiPost(p3.page, `/api/visits/${p3.visitId}/docks/live-orders/cart/add`, {
      id: randomUUID(),
      name: 'Vada',
      price: 5000,
      note: 'hot sambar',
    });
    await expect(p3.page.getByTestId('diner-items')).toContainText('Vada', { timeout: 2_500 });

    // 8. Verify zero names, prices, phones, or notes appeared in any SSE wire payload.
    const forbidden =
      /Paneer|Tikka|29900|Asha|9000012345|Masala|Dosa|18000|extra crisp|Filter Coffee|6000|less sugar|GapSamosa|GapIdli|Vada|hot sambar/i;
    for (const p of [staff1, staff2, p1.page, p2.page, p3.page]) {
      // Without the random ids: one of them can hold the digits of a price by chance.
      const raw = (await getTap(p)).rawChunks
        .join('')
        .replaceAll(/[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}/g, 'id');
      expect(raw).not.toMatch(forbidden);
    }
    // Diner streams never received staff-only switch or settings notices.
    for (const p of [p1.page, p2.page, p3.page]) {
      const raw = (await getTap(p)).rawChunks.join('');
      expect(raw).not.toMatch(/switches|settings/);
    }
  } finally {
    await Promise.all([
      staffCtx1.close(),
      staffCtx2.close(),
      phoneCtx1.close(),
      phoneCtx2.close(),
      phoneCtx3.close(),
    ]);
  }
});
