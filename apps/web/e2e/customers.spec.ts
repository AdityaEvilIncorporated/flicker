import { randomUUID } from 'node:crypto';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { lookUp, type Restaurant, type WithClient } from './restaurant';

const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

interface StaffMember {
  id: string;
  name: string;
  role: 'owner' | 'manager' | 'cashier' | 'waiter' | 'kitchen';
  pin: string;
}

const makeStaff = (name: string, role: StaffMember['role'], pin: string): StaffMember => ({
  id: randomUUID(),
  name,
  role,
  pin,
});

function trackErrors(page: Page) {
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  const expectedHttp = new Map<number, number>();

  page.on('pageerror', (err) => pageErrors.push(err.message));
  page.on('console', (msg) => {
    if (msg.type() !== 'error') return;
    const text = msg.text();
    const match = /Failed to load resource: the server responded with a status of (\d{3})/.exec(
      text,
    );
    if (match) {
      const status = Number(match[1]);
      const left = expectedHttp.get(status) ?? 0;
      if (left > 0) {
        expectedHttp.set(status, left - 1);
        return;
      }
    }
    consoleErrors.push(text);
  });

  return {
    expectHttpFailure(status: number, count = 1) {
      expectedHttp.set(status, (expectedHttp.get(status) ?? 0) + count);
    },
    assertNone() {
      expect(pageErrors, 'uncaught page errors').toEqual([]);
      expect(consoleErrors, 'unexpected console errors').toEqual([]);
    },
  };
}

async function apiCall(
  page: Page,
  method: string,
  path: string,
  body?: Record<string, unknown>,
  expectedStatuses: readonly number[] = [200, 201],
): Promise<{ status: number; json: unknown }> {
  const result = await page.evaluate(
    async ([m, url, payload, id]) => {
      const headers: Record<string, string> = {
        'cf-connecting-ip': `192.0.2.${Math.ceil(Math.random() * 250)}`,
      };
      if (m !== 'GET') headers['x-record-id'] = id;
      if (payload !== null) headers['content-type'] = 'application/json';
      const res = await fetch(url, {
        method: m,
        headers,
        ...(payload !== null ? { body: payload } : {}),
      });
      const json: unknown = await res.json().catch(() => null);
      return { status: res.status, json };
    },
    [
      method,
      path,
      body !== undefined ? JSON.stringify(body) : null,
      String(body?.['id'] ?? randomUUID()),
    ] as const,
  );
  if (expectedStatuses.length > 0) {
    expect(expectedStatuses, `${method} ${path}`).toContain(result.status);
  }
  return result;
}

async function signInByEmail(page: Page, r: Restaurant) {
  const newest = () => lookUp<string | null>(`/otp?email=${r.email}`);
  const before = await newest();
  await apiCall(page, 'POST', '/api/auth/email-otp/send', { email: r.email });
  let otp: string | null = null;
  await expect.poll(async () => (otp = await newest()) !== null && otp !== before).toBe(true);
  await apiCall(page, 'POST', '/api/auth/email-otp/verify', { email: r.email, otp });
  await apiCall(page, 'POST', '/api/auth/select-tenant', { tenantId: r.tenantId });
}

async function waitForAppReady(page: Page, errors: ReturnType<typeof trackErrors>) {
  // Initial /api/staff-session returns 401 before anyone signs in.
  errors.expectHttpFailure(401, 1);
  await page.goto('/');
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined));
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible({ timeout: 20_000 });
}

async function setupDeviceAndStaff(
  page: Page,
  errors: ReturnType<typeof trackErrors>,
  members: readonly StaffMember[],
) {
  const r = await lookUp<Restaurant>('/restaurant');
  await waitForAppReady(page, errors);
  await signInByEmail(page, r);
  for (const member of members) {
    await apiCall(page, 'POST', '/api/staff', { ...member });
  }
  await apiCall(page, 'POST', '/api/devices', {
    id: randomUUID(),
    name: 'Front Till',
    outletId: r.outletId,
  });
  return r;
}

async function signInStaff(page: Page, member: StaffMember) {
  const input = { staffId: member.id, pin: member.pin };
  await apiCall(page, 'POST', '/api/staff-session', input);
  await page.evaluate((i) => (window as unknown as WithClient).flickerOffline.signedIn(i), input);
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect(page.getByRole('heading', { level: 1, name: member.name })).toBeVisible({
    timeout: 20_000,
  });
}

async function unlockWithPin(page: Page, member: StaffMember) {
  const list = page.getByRole('list', { name: 'Staff' });
  await expect(list).toBeVisible({ timeout: 20_000 });
  await list.getByRole('button', { name: new RegExp(`^${member.name}`) }).click();
  for (const digit of member.pin) {
    await page.getByRole('button', { name: digit, exact: true }).click();
  }
  await page.getByRole('button', { name: 'Unlock', exact: true }).click();
}

async function checkA11yAndOverflow(page: Page) {
  const { violations } = await new AxeBuilder({ page }).withTags(TAGS).analyze();
  expect(
    violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`),
  ).toEqual([]);
  const sideways = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  expect(sideways).toBeLessThanOrEqual(0);
}

async function checkTouchTargets(page: Page) {
  const small = await page
    .locator(
      'button:visible, input:visible, nav a:visible, [role="switch"]:visible, main a:visible',
    )
    .evaluateAll((all) =>
      all
        .map((el) => {
          const target =
            el.tagName === 'INPUT' ? (el.closest('label') ?? el.parentElement ?? el) : el;
          const box = target.getBoundingClientRect();
          return {
            name: el.textContent?.trim() || el.getAttribute('aria-label') || el.tagName,
            box,
          };
        })
        .filter(
          ({ box }) => box.width > 0 && box.height > 0 && (box.height < 47.5 || box.width < 47.5),
        )
        .map(({ name, box }) => `${name} ${Math.round(box.width)}x${Math.round(box.height)}`),
    );
  expect(small).toEqual([]);
}

let phoneSeq = 9_100_020_000;
const nextPhone = () => String(phoneSeq++);

test('customers end-to-end: POST search, hidden phone, role checks, consent, edit, delete', async ({
  page,
}) => {
  const errors = trackErrors(page);
  const owner = makeStaff('Meera Owner', 'owner', '2580');
  const manager = makeStaff('Dev Manager', 'manager', '3691');
  const cashier = makeStaff('Asha Cashier', 'cashier', '4826');
  const waiter = makeStaff('Ravi Waiter', 'waiter', '5914');
  const kitchen = makeStaff('Kala Kitchen', 'kitchen', '7391');

  const restaurant = await setupDeviceAndStaff(page, errors, [
    owner,
    manager,
    cashier,
    waiter,
    kitchen,
  ]);
  const phone1 = nextPhone();
  const phone2 = nextPhone();
  const formattedPhone1 = `+91 ${phone1.slice(0, 5)} ${phone1.slice(5)}`;
  const formattedPhone2 = `+91 ${phone2.slice(0, 5)} ${phone2.slice(5)}`;

  const seenUrls: string[] = [];
  const searchMethods: string[] = [];
  page.on('request', (req) => {
    seenUrls.push(req.url());
    if (req.url().includes('/api/customers/search')) {
      searchMethods.push(req.method());
    }
  });

  // Owner workflow
  await signInStaff(page, owner);
  await page.getByRole('navigation').getByRole('link', { name: 'Customers' }).click();
  await expect(page.getByRole('heading', { name: 'Customers' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'No customers yet' })).toBeVisible();

  // Add first customer (name + phone)
  await page.getByRole('button', { name: 'Add customer' }).first().click();
  const addDialog = page.getByRole('dialog', { name: 'Add customer' });
  await addDialog.getByLabel('Name').fill('Kiran Test');
  await addDialog.getByLabel('Phone number').fill(phone1);
  await addDialog.getByRole('button', { name: 'Save customer' }).click();
  await expect(addDialog).toBeHidden();
  await expect(page.getByRole('link', { name: /Kiran Test/ })).toBeVisible();

  // Phone is hidden by default, and placeholder metrics are absent.
  const mainText = await page.locator('main').innerText();
  expect(mainText).not.toContain(phone1);
  expect(mainText).not.toContain(formattedPhone1);
  expect(mainText.toLowerCase()).not.toContain('repeat this month');
  expect(mainText.toLowerCase()).not.toContain('last visit');
  expect(mainText.toLowerCase()).not.toContain('visits');
  expect(mainText.toLowerCase()).not.toContain('spend');
  expect(mainText.toLowerCase()).not.toContain('credit');

  // Add second customer (name only)
  await page.getByRole('button', { name: 'Add customer' }).first().click();
  await page.getByRole('dialog').getByLabel('Name').fill('Meena NameOnly');
  await page.getByRole('dialog').getByRole('button', { name: 'Save customer' }).click();
  await expect(page.getByRole('link', { name: /Meena NameOnly/ })).toBeVisible();

  // Duplicate phone opens existing customer instead of duplicating
  await page.getByRole('button', { name: 'Add customer' }).first().click();
  await page.getByRole('dialog').getByLabel('Name').fill('Duplicate Attempt');
  await page.getByRole('dialog').getByLabel('Phone number').fill(`+91 ${phone1}`);
  await page.getByRole('dialog').getByRole('button', { name: 'Save customer' }).click();
  await expect(page.getByRole('heading', { name: 'Customer details' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Kiran Test' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Show number' })).toBeVisible();

  // Back to list and test POST search by partial name, partial phone (no match), full phone (match)
  await page.getByRole('link', { name: 'Back' }).click();
  await expect(page.getByText('2 customers')).toBeVisible();

  const searchInput = page.getByLabel('Search customers');
  await searchInput.fill('Kiran');
  await page.getByRole('button', { name: 'Search', exact: true }).click();
  await expect(page.getByText('1 customer found')).toBeVisible();
  await expect(page.getByRole('link', { name: /Kiran Test/ })).toBeVisible();
  await expect(page.getByRole('link', { name: /Meena NameOnly/ })).toBeHidden();

  await searchInput.fill(phone1.slice(0, 5));
  await page.getByRole('button', { name: 'Search', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'No matching customers' })).toBeVisible();

  await searchInput.fill(`${phone1.slice(0, 5)} ${phone1.slice(5)}`);
  await page.getByRole('button', { name: 'Search', exact: true }).click();
  await expect(page.getByText('1 customer found')).toBeVisible();
  await expect(page.getByRole('link', { name: /Kiran Test/ })).toBeVisible();
  expect(page.url()).not.toContain(phone1);
  expect(page.url()).not.toContain(phone1.slice(0, 5));

  // Tap to reveal & hide on list
  await page.getByRole('button', { name: /Show number for Kiran Test/ }).click();
  await expect(page.getByText(formattedPhone1)).toBeVisible();
  await page.getByRole('button', { name: /Hide number for Kiran Test/ }).click();
  await expect(page.getByText(formattedPhone1)).toBeHidden();

  // Open details: consent off by default, toggle on (with date + place), reload asks PIN, re-open persists
  await page.getByRole('link', { name: /Kiran Test/ }).click();
  await expect(page.getByRole('heading', { name: 'Kiran Test' })).toBeVisible();
  const switchBtn = page.getByRole('switch', { name: 'Allow messages' });
  await expect(switchBtn).not.toBeChecked();
  await expect(page.getByText('Never asked')).toBeVisible();

  await switchBtn.click();
  await expect(switchBtn).toBeChecked();
  await expect(page.getByText('Messages on')).toHaveCount(1);
  await expect(
    page.getByText(`Outlet ${restaurant.outletId.slice(0, 8).toUpperCase()}`),
  ).toBeVisible();
  const detailsUrl = page.url();
  const customerId = detailsUrl.split('/customers/')[1] ?? '';
  expect(customerId).toMatch(/^[0-9a-f-]{36}$/i);

  // Reveal phone on details
  await page.getByRole('button', { name: 'Show number' }).click();
  await expect(page.getByText(formattedPhone1)).toBeVisible();

  // Reload on a shared device asks for PIN again (T-033); re-opening details persists consent and hides phone.
  await page.reload();
  await unlockWithPin(page, owner);
  await expect(page.getByRole('heading', { level: 1, name: owner.name })).toBeVisible({
    timeout: 20_000,
  });
  await page.evaluate((id) => {
    window.location.hash = `#/customers/${id}`;
  }, customerId);
  await expect(page.getByRole('switch', { name: 'Allow messages' })).toBeChecked();
  await expect(page.getByText(formattedPhone1)).toBeHidden();

  // Edit phone number -> consent automatically turned off
  await page.getByRole('button', { name: 'Edit details' }).click();
  const editDialog = page.getByRole('dialog', { name: 'Edit customer' });
  await expect(editDialog.getByText(/turns off message consent/i)).toBeVisible();
  await editDialog.getByLabel('Phone number', { exact: true }).fill(phone2);
  await editDialog.getByRole('button', { name: 'Save changes' }).click();
  await expect(editDialog).toBeHidden();
  await expect(page.getByRole('switch', { name: 'Allow messages' })).not.toBeChecked();
  await expect(page.getByText(formattedPhone2)).toBeHidden();

  // Verify activity log recorded phone_shown without leaking any phone digits
  const activity = await apiCall(page, 'GET', '/api/activity');
  const activityStr = JSON.stringify(activity.json);
  expect(activityStr).toContain('customer.phone_shown');
  expect(activityStr).not.toContain(phone1);
  expect(activityStr).not.toContain(phone2);

  // Waiter role: can view list/details and toggle consent, CANNOT see phone, edit, or delete
  await signInStaff(page, waiter);
  await page.getByRole('navigation').getByRole('link', { name: 'Customers' }).click();
  await expect(page.getByRole('link', { name: /Kiran Test/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /Show number/ })).toBeHidden();
  await expect(page.getByText('Phone saved · restricted')).toBeVisible();

  await page.getByRole('link', { name: /Kiran Test/ }).click();
  await expect(page.getByRole('heading', { name: 'Kiran Test' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Show number' })).toBeHidden();
  await expect(page.getByRole('button', { name: 'Edit details' })).toBeHidden();
  await expect(page.getByRole('button', { name: 'Delete customer' })).toBeHidden();

  // Server refuses waiter for phone, edit, and delete
  errors.expectHttpFailure(403, 3);
  expect(
    (await apiCall(page, 'POST', `/api/customers/${customerId}/phone`, {}, [403])).status,
  ).toBe(403);
  expect(
    (await apiCall(page, 'PATCH', `/api/customers/${customerId}`, { name: 'Blocked' }, [403]))
      .status,
  ).toBe(403);
  expect(
    (await apiCall(page, 'POST', `/api/customers/${customerId}/delete`, {}, [403])).status,
  ).toBe(403);

  // Waiter CAN turn consent on and withdraw it
  const waiterSwitch = page.getByRole('switch', { name: 'Allow messages' });
  await waiterSwitch.click();
  await expect(waiterSwitch).toBeChecked();
  await waiterSwitch.click();
  await expect(waiterSwitch).not.toBeChecked();

  // Cashier role: CAN reveal phone & edit, CANNOT delete
  await signInStaff(page, cashier);
  await page.getByRole('navigation').getByRole('link', { name: 'Customers' }).click();
  await page.getByRole('link', { name: /Kiran Test/ }).click();
  await page.getByRole('button', { name: 'Show number' }).click();
  await expect(page.getByText(formattedPhone2)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Edit details' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Delete customer' })).toBeHidden();
  errors.expectHttpFailure(403, 1);
  expect(
    (await apiCall(page, 'POST', `/api/customers/${customerId}/delete`, {}, [403])).status,
  ).toBe(403);

  // Kitchen role: NO nav item, direct hash denied, server refuses search
  await signInStaff(page, kitchen);
  await expect(page.getByRole('navigation').getByRole('link', { name: 'Customers' })).toBeHidden();
  await page.evaluate(() => {
    window.location.hash = '#/customers';
  });
  await expect(page.getByRole('heading', { name: 'Access denied' })).toBeVisible();
  errors.expectHttpFailure(403, 1);
  expect((await apiCall(page, 'POST', '/api/customers/search', {}, [403])).status).toBe(403);

  // Manager deletes customer with confirmation dialog
  await signInStaff(page, manager);
  await page.getByRole('navigation').getByRole('link', { name: 'Customers' }).click();
  await page.getByRole('link', { name: /Kiran Test/ }).click();
  await page.getByRole('button', { name: 'Delete customer' }).click();
  const deleteDialog = page.getByRole('dialog', { name: 'Delete customer?' });
  await expect(deleteDialog).toBeVisible();
  await expect(deleteDialog).toContainText('cannot be undone');
  await expect(deleteDialog).toContainText('Past bills');
  await expect(deleteDialog).toContainText('five weeks');
  await deleteDialog.getByRole('button', { name: 'Keep customer' }).click();
  await expect(deleteDialog).toBeHidden();
  await expect(page.getByRole('heading', { name: 'Kiran Test' })).toBeVisible();

  await page.getByRole('button', { name: 'Delete customer' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Delete permanently' }).click();
  await expect(page.getByRole('heading', { name: 'Customers' })).toBeVisible();
  await expect(page.getByRole('link', { name: /Kiran Test/ })).toBeHidden();
  await expect(page.getByRole('link', { name: /Meena NameOnly/ })).toBeVisible();
  errors.expectHttpFailure(404, 1);
  expect(
    (await apiCall(page, 'GET', `/api/customers/${customerId}`, undefined, [404])).status,
  ).toBe(404);

  // Never put phone numbers in any request URL (L-151)
  expect(searchMethods.length).toBeGreaterThanOrEqual(3);
  expect(searchMethods.every((method) => method === 'POST')).toBe(true);
  for (const url of seenUrls) {
    expect(url).not.toContain(phone1);
    expect(url).not.toContain(phone2);
    expect(url).not.toContain(phone1.slice(0, 5));
  }
  errors.assertNone();
});

test('email owner cannot turn on messages without a device outlet, and offline state renders', async ({
  page,
  context,
}) => {
  const errors = trackErrors(page);
  // This server has no payment service, and the owner's app asks whether there is one.
  errors.expectHttpFailure(404, 5);
  const r = await lookUp<Restaurant>('/restaurant');
  await waitForAppReady(page, errors);
  await signInByEmail(page, r);
  const phone = nextPhone();
  await apiCall(page, 'POST', '/api/customers', {
    id: randomUUID(),
    name: 'Email Owner Check',
    phone,
  });

  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await page.getByRole('navigation').getByRole('link', { name: 'Customers' }).click();
  await page.getByRole('link', { name: /Email Owner Check/ }).click();
  await expect(page.getByText(/sign in on a restaurant device with your PIN/i)).toBeVisible();
  await expect(page.getByRole('switch', { name: 'Allow messages' })).toBeDisabled();

  // Offline state renders banner and disables mutating actions
  await context.setOffline(true);
  await page.evaluate(() => window.dispatchEvent(new Event('offline')));
  await expect(page.getByRole('alert').filter({ hasText: 'Offline' }).first()).toBeVisible();
  await expect(page.getByRole('button', { name: 'Edit details' })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Delete customer' })).toBeDisabled();
  await context.setOffline(false);
  errors.assertNone();
});

test('a number that arrives late leaves an open edit form alone', async ({ page }) => {
  const errors = trackErrors(page);
  const owner = makeStaff('Meera Owner', 'owner', '2580');
  await setupDeviceAndStaff(page, errors, [owner]);
  await signInStaff(page, owner);
  const id = randomUUID();
  const phone = nextPhone();
  await apiCall(page, 'POST', '/api/customers', { id, name: 'Late Number', phone });

  let send: () => void = () => undefined;
  const wait = new Promise<void>((resolve) => (send = resolve));
  await page.route('**/api/customers/*/phone', async (route) => {
    await wait;
    await route.continue();
  });
  await page.evaluate((hash) => {
    window.location.hash = hash;
  }, `#/customers/${id}`);
  await page.getByRole('button', { name: 'Show number' }).click();
  await page.getByRole('button', { name: 'Edit details' }).click();
  const dialog = page.getByRole('dialog', { name: 'Edit customer' });
  await dialog.getByLabel('Name', { exact: true }).fill('Typed Name');
  send();
  // The page behind the form shows it now.
  await expect(page.getByText(`+91 ${phone.slice(0, 5)} ${phone.slice(5)}`)).toHaveCount(1);
  await expect(dialog.getByLabel('Name', { exact: true })).toHaveValue('Typed Name');
  await expect(dialog.getByText(/Leave blank to keep it/)).toBeVisible();

  // The empty phone field still means "keep the number".
  await dialog.getByRole('button', { name: 'Save changes' }).click();
  await expect(page.getByRole('heading', { name: 'Typed Name' })).toBeVisible();
  const saved = await apiCall(page, 'POST', `/api/customers/${id}/phone`, {});
  expect(saved.json).toEqual({ phone: `+91${phone}` });

  // Opened with the number showing, the form has it.
  await page.getByRole('button', { name: 'Edit details' }).click();
  await expect(dialog.getByLabel('Phone number', { exact: true })).toHaveValue(`+91${phone}`);
  errors.assertNone();
});

for (const width of [360, 390, 1366]) {
  for (const colorScheme of ['light', 'dark'] as const) {
    if (width === 360 && colorScheme === 'dark') continue;
    test.describe(`customers ${width}px ${colorScheme}`, () => {
      test.use({ viewport: { width, height: 800 }, colorScheme, reducedMotion: 'reduce' });

      test('list, details, sheets, and dialogs pass a11y, overflow, and 48px target checks', async ({
        page,
      }) => {
        const errors = trackErrors(page);
        const owner = makeStaff('Meera Owner', 'owner', '2580');
        await setupDeviceAndStaff(page, errors, [owner]);
        await signInStaff(page, owner);
        await apiCall(page, 'POST', '/api/customers', {
          id: randomUUID(),
          name: 'Priya Sample',
          phone: nextPhone(),
        });

        await page.getByRole('navigation').getByRole('link', { name: 'Customers' }).click();
        await expect(page.getByRole('link', { name: /Priya Sample/ })).toBeVisible();
        await checkA11yAndOverflow(page);
        await checkTouchTargets(page);

        // Reveal phone & check again
        await page.getByRole('button', { name: /Show number for Priya Sample/ }).click();
        await expect(
          page.getByRole('button', { name: /Hide number for Priya Sample/ }),
        ).toBeVisible();
        await checkA11yAndOverflow(page);
        await checkTouchTargets(page);

        // Add customer sheet
        await page.getByRole('button', { name: 'Add customer' }).first().click();
        await expect(page.getByRole('dialog', { name: 'Add customer' })).toBeVisible();
        await checkA11yAndOverflow(page);
        await checkTouchTargets(page);
        await page.keyboard.press('Escape');
        await expect(page.getByRole('dialog')).toBeHidden();

        // Details screen
        await page.getByRole('link', { name: /Priya Sample/ }).click();
        await expect(page.getByRole('heading', { name: 'Priya Sample' })).toBeVisible();
        await checkA11yAndOverflow(page);
        await checkTouchTargets(page);

        // Edit sheet
        await page.getByRole('button', { name: 'Edit details' }).click();
        await expect(page.getByRole('dialog', { name: 'Edit customer' })).toBeVisible();
        await checkA11yAndOverflow(page);
        await checkTouchTargets(page);
        await page.keyboard.press('Escape');

        // Delete dialog
        await page.getByRole('button', { name: 'Delete customer' }).click();
        await expect(page.getByRole('dialog', { name: 'Delete customer?' })).toBeVisible();
        await checkA11yAndOverflow(page);
        await checkTouchTargets(page);
        errors.assertNone();
      });
    });
  }
}
