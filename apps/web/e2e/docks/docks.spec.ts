import { randomUUID } from 'node:crypto';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

const lookUp = async <T>(path: string) =>
  (await (await fetch(`http://127.0.0.1:3001${path}`)).json()) as T;

const person = (name: string, role: string, pin: string) => ({ id: randomUUID(), name, role, pin });
const OWNER = person('Meera', 'owner', '2580');
const WAITER = person('Ravi', 'waiter', '4826');
const KITCHEN = person('Asha', 'kitchen', '7391');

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

/** What the app does when it comes back to the front. */
const comeBack = (page: Page) =>
  page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));

async function accessible(page: Page, name: string) {
  const { violations } = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze();
  expect(violations.map((v) => v.id)).toEqual([]);
  await page.screenshot({ path: `test-results/docks/${name}.png` });
}

interface Restaurant {
  tenantId: string;
  outletId: string;
  email: string;
}

/** The owner's real sign-in by email, into one of their restaurants. */
async function signInByEmail(page: Page, r: Restaurant) {
  await post(page, '/api/auth/email-otp/send', { email: r.email });
  let otp: string | null = null;
  await expect.poll(async () => (otp = await lookUp(`/otp?email=${r.email}`))).toBeTruthy();
  await post(page, '/api/auth/email-otp/verify', { email: r.email, otp });
  await post(page, '/api/auth/select-tenant', { tenantId: r.tenantId });
}

/** At the PIN screen, as a person does: the app lets nobody in whose PIN this tab has not seen. */
async function signIn(page: Page, who: typeof OWNER) {
  await comeBack(page);
  const change = page.getByRole('button', { name: 'Switch', exact: true });
  const names = page.getByRole('list', { name: 'Staff' });
  await expect(change.or(names)).toBeVisible();
  if (await change.isVisible()) await change.click();
  await page
    .getByRole('list', { name: 'Staff' })
    .getByRole('button', { name: new RegExp(`^${who.name}`) })
    .click();
  for (const digit of who.pin) await page.getByRole('button', { name: digit, exact: true }).click();
  await page.getByRole('button', { name: 'Unlock', exact: true }).click();
  await expect(page.getByRole('navigation')).toBeVisible();
}
async function lock(page: Page) {
  await post(page, '/api/staff-session/lock', {});
  await comeBack(page);
  await expect(page.getByRole('list', { name: 'Staff' })).toBeVisible();
}

test('each role gets its own screens, and a switched-off dock keeps its records', async ({
  page,
}) => {
  const r = await lookUp<Restaurant>('/restaurant');
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();

  await signInByEmail(page, r);
  for (const who of [OWNER, WAITER, KITCHEN]) await post(page, '/api/staff', who);
  const id = randomUUID();
  await post(page, '/api/devices', { id, name: 'Till', outletId: r.outletId });

  // Signing in shows the data without a refresh (L-108).
  await signIn(page, OWNER);
  await post(page, '/api/docks/hello/notes', { id: randomUUID(), title: 'Order more lemons' });
  // Home loads its figures when it opens.
  await page.getByRole('navigation').getByRole('link', { name: 'Notes' }).click();
  await page.getByRole('navigation').getByRole('link', { name: 'Home' }).click();
  await expect(page.getByRole('list', { name: 'Figures' })).toContainText('Notes1');
  await expect(page.getByRole('link', { name: /Short notes/ })).toBeVisible();
  await accessible(page, 'owner-home');

  // The kitchen starts on its own work, and Home still goes home.
  await lock(page);
  await signIn(page, KITCHEN);
  await comeBack(page);
  await expect(page.getByRole('cell', { name: 'Order more lemons' })).toBeVisible();
  await accessible(page, 'kitchen-lands');
  await page.getByRole('link', { name: 'Home' }).click();
  await expect(page.getByRole('link', { name: /Short notes/ })).toBeVisible();
  await expect(page.getByRole('list', { name: 'Figures' })).toBeHidden();

  // Locked on a dock screen: the next person starts at their own place.
  await page.getByRole('navigation').getByRole('link', { name: 'Notes' }).click();
  await lock(page);
  await signIn(page, WAITER);
  await comeBack(page);
  await expect(page.getByRole('heading', { name: WAITER.name })).toBeVisible();
  await expect(page.getByRole('link', { name: /Short notes/ })).toBeVisible();
  await accessible(page, 'waiter-home');

  // The same when someone takes over without a lock.
  await page.getByRole('link', { name: /Short notes/ }).click();
  await expect(page.getByRole('cell', { name: 'Order more lemons' })).toBeVisible();
  await signIn(page, OWNER);
  await comeBack(page);
  await expect(page.getByRole('heading', { name: OWNER.name })).toBeVisible();
  expect(new URL(page.url()).hash).toBe('');

  await lock(page);
  await signIn(page, OWNER);
  await comeBack(page);
  await lookUp('/stop?on=true');
  await comeBack(page);
  await expect(page.getByText('Stopped', { exact: true })).toBeVisible();
  await page.getByRole('link', { name: /Short notes/ }).click();
  await expect(page.getByRole('status').filter({ hasText: 'is stopped' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Close note' })).toBeHidden();
  await accessible(page, 'stopped');
  await lookUp('/stop?on=false');

  // Switched off from elsewhere: the screen hears of it by itself.
  await post(page, '/api/docks/hello/disable', { confirm: true });
  await expect(page.getByRole('status').filter({ hasText: 'switched off' })).toBeVisible();
  await expect(page.getByRole('cell', { name: 'Order more lemons' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Close note' })).toBeHidden();
  await expect(page.getByRole('navigation').getByRole('link', { name: 'Notes' })).toBeHidden();
  await accessible(page, 'switched-off-records');
  await page.getByRole('link', { name: 'Home' }).click();
  await expect(page.getByRole('heading', { name: 'Switched off' })).toBeVisible();
  await accessible(page, 'switched-off-home');
});

test('an owner of two restaurants never keeps the other one’s records', async ({ page }) => {
  const first = await lookUp<Restaurant>('/restaurant');
  const second = await lookUp<{ tenantId: string }>(`/link?email=${first.email}`);
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  await signInByEmail(page, first);
  await post(page, '/api/docks/hello/notes', { id: randomUUID(), title: 'First place only' });
  await comeBack(page);
  await page.getByRole('link', { name: /Short notes/ }).click();
  await expect(page.getByRole('cell', { name: 'First place only' })).toBeVisible();

  await post(page, '/api/auth/select-tenant', { tenantId: second.tenantId });
  await comeBack(page);
  await expect(page.getByRole('list', { name: 'Figures' })).toContainText('Notes0');
  await expect(page.getByText('First place only')).toBeHidden();
});
