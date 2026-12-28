import { randomUUID } from 'node:crypto';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

const lookUp = async <T>(path: string) =>
  (await (await fetch(`http://127.0.0.1:3001${path}`)).json()) as T;

interface Restaurant {
  tenantId: string;
  outletId: string;
  email: string;
}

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

async function apiCall(
  page: Page,
  method: string,
  path: string,
  body?: Record<string, unknown>,
  expectedStatuses: readonly number[] = [200, 201],
): Promise<{ status: number; json: unknown }> {
  const result = await page.evaluate(
    async ([m, url, payload, id]) => {
      const headers: Record<string, string> = {};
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
  await apiCall(page, 'POST', '/api/auth/email-otp/send', { email: r.email });
  let otp: string | null = null;
  await expect.poll(async () => (otp = await lookUp(`/otp?email=${r.email}`))).toBeTruthy();
  await apiCall(page, 'POST', '/api/auth/email-otp/verify', { email: r.email, otp });
  await apiCall(page, 'POST', '/api/auth/select-tenant', { tenantId: r.tenantId });
}

async function setupDeviceAndStaff(page: Page, members: readonly StaffMember[]) {
  const r = await lookUp<Restaurant>('/restaurant');
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Not signed in' })).toBeVisible();
  await signInByEmail(page, r);
  for (const member of members) {
    await apiCall(page, 'POST', '/api/staff', { ...member });
  }
  const deviceId = randomUUID();
  await apiCall(page, 'POST', '/api/devices', {
    id: deviceId,
    name: 'Front Till',
    outletId: r.outletId,
  });
  return r;
}

async function signInStaff(page: Page, member: StaffMember) {
  await apiCall(page, 'POST', '/api/staff-session', { staffId: member.id, pin: member.pin });
  // Reload app state via visibility change or Try again button when signed out.
  const tryAgain = page.getByRole('button', { name: 'Try again' });
  if (await tryAgain.isVisible()) {
    await tryAgain.click();
  } else {
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  }
  await expect(page.getByRole('heading', { name: member.name })).toBeVisible();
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
          const target = el.tagName === 'INPUT' ? el.parentElement : el;
          const box = (target ?? el).getBoundingClientRect();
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
  const owner = makeStaff('Meera Owner', 'owner', '2580');
  const manager = makeStaff('Dev Manager', 'manager', '3691');
  const cashier = makeStaff('Asha Cashier', 'cashier', '4826');
  const waiter = makeStaff('Ravi Waiter', 'waiter', '5914');
  const kitchen = makeStaff('Kala Kitchen', 'kitchen', '7391');

  const restaurant = await setupDeviceAndStaff(page, [owner, manager, cashier, waiter, kitchen]);
  const phone1 = nextPhone();
  const phone2 = nextPhone();
  const formattedPhone1 = `+91 ${phone1.slice(0, 5)} ${phone1.slice(5)}`;
  const formattedPhone2 = `+91 ${phone2.slice(0, 5)} ${phone2.slice(5)}`;

  const seenUrls: string[] = [];
  let searchMethodCount = 0;
  page.on('request', (req) => {
    seenUrls.push(req.url());
    if (req.url().includes('/api/customers/search')) {
      expect(req.method()).toBe('POST');
      searchMethodCount++;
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
  await page.getByRole('link', { name: 'Back to customers' }).click();
  await expect(page.getByText('2 customers')).toBeVisible();

  const searchInput = page.getByLabel('Search customers');
  await searchInput.fill('Kiran');
  await page.getByRole('button', { name: 'Search' }).click();
  await expect(page.getByText('1 customer found')).toBeVisible();
  await expect(page.getByRole('link', { name: /Kiran Test/ })).toBeVisible();
  await expect(page.getByRole('link', { name: /Meena NameOnly/ })).toBeHidden();

  await searchInput.fill(phone1.slice(0, 5));
  await page.getByRole('button', { name: 'Search' }).click();
  await expect(page.getByRole('heading', { name: 'No matching customers' })).toBeVisible();

  await searchInput.fill(`${phone1.slice(0, 5)} ${phone1.slice(5)}`);
  await page.getByRole('button', { name: 'Search' }).click();
  await expect(page.getByText('1 customer found')).toBeVisible();
  await expect(page.getByRole('link', { name: /Kiran Test/ })).toBeVisible();
  expect(page.url()).not.toContain(phone1);
  expect(page.url()).not.toContain(phone1.slice(0, 5));

  // Tap to reveal & hide on list
  await page.getByRole('button', { name: /Show number for Kiran Test/ }).click();
  await expect(page.getByText(formattedPhone1)).toBeVisible();
  await page.getByRole('button', { name: /Hide number for Kiran Test/ }).click();
  await expect(page.getByText(formattedPhone1)).toBeHidden();

  // Open details: consent off by default, toggle on (with date + place), reload, toggle off
  await page.getByRole('link', { name: /Kiran Test/ }).click();
  await expect(page.getByRole('heading', { name: 'Kiran Test' })).toBeVisible();
  const switchBtn = page.getByRole('switch', { name: 'Allow messages' });
  await expect(switchBtn).toHaveAttribute('aria-checked', 'false');
  await expect(page.getByText('Never asked')).toBeVisible();

  await switchBtn.click();
  await expect(switchBtn).toHaveAttribute('aria-checked', 'true');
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

  // Reload persists consent and hides phone again
  await page.reload();
  await expect(page.getByRole('switch', { name: 'Allow messages' })).toHaveAttribute(
    'aria-checked',
    'true',
  );
  await expect(page.getByText(formattedPhone1)).toBeHidden();

  // Edit phone number -> consent automatically turned off
  await page.getByRole('button', { name: 'Edit details' }).click();
  const editDialog = page.getByRole('dialog', { name: 'Edit customer' });
  await expect(editDialog.getByText(/turns off message consent/i)).toBeVisible();
  await editDialog.getByLabel('Phone number').fill(phone2);
  await editDialog.getByRole('button', { name: 'Save changes' }).click();
  await expect(editDialog).toBeHidden();
  await expect(page.getByRole('switch', { name: 'Allow messages' })).toHaveAttribute(
    'aria-checked',
    'false',
  );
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
  await expect(waiterSwitch).toHaveAttribute('aria-checked', 'true');
  await waiterSwitch.click();
  await expect(waiterSwitch).toHaveAttribute('aria-checked', 'false');

  // Cashier role: CAN reveal phone & edit, CANNOT delete
  await signInStaff(page, cashier);
  await page.getByRole('navigation').getByRole('link', { name: 'Customers' }).click();
  await page.getByRole('link', { name: /Kiran Test/ }).click();
  await page.getByRole('button', { name: 'Show number' }).click();
  await expect(page.getByText(formattedPhone2)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Edit details' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Delete customer' })).toBeHidden();
  expect(
    (await apiCall(page, 'POST', `/api/customers/${customerId}/delete`, {}, [403])).status,
  ).toBe(403);

  // Kitchen role: NO nav item, direct hash denied, server refuses search
  await signInStaff(page, kitchen);
  await expect(page.getByRole('navigation').getByRole('link', { name: 'Customers' })).toBeHidden();
  await page.goto('/#/customers');
  await expect(page.getByRole('heading', { name: 'Access denied' })).toBeVisible();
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
  expect(
    (await apiCall(page, 'GET', `/api/customers/${customerId}`, undefined, [404])).status,
  ).toBe(404);

  // Never put phone numbers in any request URL (L-151)
  expect(searchMethodCount).toBeGreaterThanOrEqual(3);
  for (const url of seenUrls) {
    expect(url).not.toContain(phone1);
    expect(url).not.toContain(phone2);
    expect(url).not.toContain(phone1.slice(0, 5));
  }
});

test('email owner cannot turn on messages without a device outlet, and offline state renders', async ({
  page,
  context,
}) => {
  const r = await lookUp<Restaurant>('/restaurant');
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Not signed in' })).toBeVisible();
  await signInByEmail(page, r);
  const phone = nextPhone();
  await apiCall(page, 'POST', '/api/customers', {
    id: randomUUID(),
    name: 'Email Owner Check',
    phone,
  });

  await page.getByRole('button', { name: 'Try again' }).click();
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
});

for (const width of [360, 1366]) {
  for (const colorScheme of ['light', 'dark'] as const) {
    test.describe(`customers ${width}px ${colorScheme}`, () => {
      test.use({ viewport: { width, height: 800 }, colorScheme, reducedMotion: 'reduce' });

      test('list, details, sheets, and dialogs pass a11y, overflow, and 48px target checks', async ({
        page,
      }) => {
        const owner = makeStaff('Meera Owner', 'owner', '2580');
        await setupDeviceAndStaff(page, [owner]);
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
      });
    });
  }
}
