import { randomUUID } from 'node:crypto';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { ownAddress } from '../address';

/** The waitlist, reservations and table problems, as each role uses them. All names are made up. */

const lookUp = async <T>(path: string) =>
  (await (await fetch(`http://127.0.0.1:3001${path}`)).json()) as T;

const person = (name: string, role: string, pin: string) => ({ id: randomUUID(), name, role, pin });
const OWNER = person('Meera', 'owner', '2580');
const MANAGER = person('Dev', 'manager', '3691');
const WAITER = person('Ravi', 'waiter', '4826');
const KITCHEN = person('Asha', 'kitchen', '7391');
const CASHIER = person('Kiran', 'cashier', '1593');

/** A request as the signed-in browser makes it. Gives the status. */
async function send(page: Page, method: string, path: string, body: Record<string, unknown>) {
  return page.evaluate(
    async ([m, to, json, id]) => {
      const res = await fetch(to, {
        method: m,
        headers: { 'content-type': 'application/json', 'x-record-id': id },
        body: json,
      });
      return res.status;
    },
    [method, path, JSON.stringify(body), String(body['id'] ?? randomUUID())] as const,
  );
}
async function post(page: Page, path: string, body: Record<string, unknown>) {
  expect([200, 201], path).toContain(await send(page, 'POST', path, body));
}

const comeBack = (page: Page) =>
  page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));

async function accessible(page: Page, name: string) {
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
  await page.screenshot({ path: `test-results/waitlist/${name}.png` });
}

async function pin(page: Page, value: string) {
  for (const digit of value) await page.getByRole('button', { name: digit, exact: true }).click();
  await page.getByRole('button', { name: 'Unlock', exact: true }).click();
}

async function signIn(page: Page, who: typeof OWNER) {
  await comeBack(page);
  const change = page.getByRole('button', { name: 'Switch', exact: true });
  const names = page.getByRole('list', { name: 'Staff' });
  await expect(change.or(names)).toBeVisible();
  if (await change.isVisible()) await change.click();
  await names.getByRole('button', { name: new RegExp(`^${who.name}`) }).click();
  await pin(page, who.pin);
  await expect(page.getByRole('navigation', { name: 'Main' })).toBeVisible();
}

async function setUp(page: Page) {
  const r = await lookUp<{ tenantId: string; outletId: string; email: string }>(
    '/restaurant?dock=tables&kitchen=1',
  );
  await elsewhereOnTheInternet(page);
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  await post(page, '/api/auth/email-otp/send', { email: r.email });
  let otp: string | null = null;
  await expect.poll(async () => (otp = await lookUp(`/otp?email=${r.email}`))).toBeTruthy();
  await post(page, '/api/auth/email-otp/verify', { email: r.email, otp });
  await post(page, '/api/auth/select-tenant', { tenantId: r.tenantId });
  for (const who of [OWNER, MANAGER, WAITER, KITCHEN, CASHIER]) await post(page, '/api/staff', who);
  await post(page, '/api/devices', { id: randomUUID(), name: 'Till', outletId: r.outletId });
  await signIn(page, OWNER);
}

/** Each test is another place, or the limit on sign-in emails from one address would stop them. */
const elsewhereOnTheInternet = (page: Page) => page.setExtraHTTPHeaders(ownAddress());

const button = (page: Page, name: string | RegExp) =>
  page.getByRole('button', { name, exact: typeof name === 'string' });
const link = (page: Page, name: string | RegExp) =>
  page.getByRole('link', { name, exact: typeof name === 'string' });
const heading = (page: Page, name: string | RegExp) => page.getByRole('heading', { name });
const tile = (page: Page, name: string) =>
  page.locator('li > a, li > button').filter({ has: page.getByText(name, { exact: true }) });

const nextDay = () =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(Date.now() + 86_400_000);
const today = () =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(Date.now());

async function addWalkIn(page: Page, name: string, guests: number, phone = '') {
  await link(page, 'Add walk-in party').click();
  await page.getByLabel('Name').fill(name);
  if (phone !== '') await page.getByLabel('Phone (optional)').fill(phone);
  for (let n = 2; n < guests; n += 1) await button(page, 'More guests').click();
  await button(page, 'Add').click();
  await expect(heading(page, /^Waitlist/)).toBeVisible();
}

test('each role keeps the waitlist, the reservations and the problems', async ({ page }) => {
  test.setTimeout(240_000);
  await setUp(page);
  for (const name of ['T1', 'T2']) {
    await post(page, '/api/docks/tables/tables', {
      id: randomUUID(),
      tables: [{ id: randomUUID(), name, sectionId: null, seats: name === 'T1' ? 2 : 4 }],
    });
  }

  // The waiter takes a walk-in and seats them.
  await signIn(page, WAITER);
  await link(page, 'Waitlist').click();
  await expect(heading(page, 'Nobody is waiting')).toBeVisible();
  await accessible(page, '01-waitlist-empty');
  await link(page, 'Add walk-in party').click();
  await page.getByLabel('Name').fill('Arjun');
  await accessible(page, '02-add-walk-in');
  await link(page, 'Back').click();
  await addWalkIn(page, 'Arjun', 4, '9000012345');
  await addWalkIn(page, 'Meera', 2);
  await addWalkIn(page, 'Vikram', 6);
  await expect(page.getByText('Table ready')).toHaveCount(2);
  await accessible(page, '03-waitlist');
  await expect(button(page, 'Call')).toHaveCount(0);
  await button(page, 'Seat at T2').click();
  await expect(heading(page, 'Waitlist (2)')).toBeVisible();

  // Reservations are not for waiters. Today's is checked in, tomorrow's is only listed.
  await expect(link(page, 'Bookings')).toHaveCount(0);
  await signIn(page, MANAGER);
  await page.goto('/#/d/tables/waitlist');
  await link(page, 'Bookings').click();
  await expect(heading(page, 'No reservations')).toBeVisible();
  await link(page, 'New').click();
  await page.getByLabel('Name').fill('Kavita');
  await page.getByLabel('Phone (optional)').fill('9000054321');
  await page.getByLabel('Time').fill('23:30');
  await button(page, 'Change').click();
  await page.getByRole('dialog').getByRole('button', { name: /^T1/ }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Keep T1' }).click();
  await page.getByLabel('Note (optional)').fill('Window side');
  await accessible(page, '04-new-reservation');
  await button(page, 'Save reservation').click();
  await expect(heading(page, 'Reservations · Today')).toBeVisible();
  await expect(page.getByText('Table T1 · Window side')).toBeVisible();
  await accessible(page, '05-reservations');
  await button(page, 'Check in & seat').click();
  await accessible(page, '06-seat-picker');
  await page.getByRole('dialog').getByRole('button', { name: 'Seat at T1' }).click();
  await expect(page.getByRole('list', { name: 'Reservations' })).toContainText('Seated');
  await page.getByLabel('Day').fill(nextDay());
  await expect(heading(page, 'No reservations')).toBeVisible();
  await page.getByLabel('Day').fill(today());

  // A problem at the table the walk-in sits at.
  await signIn(page, WAITER);
  await page.goto('/#/d/tables/floor');
  await tile(page, 'T2').click();
  await page.getByText('More for this table').click();
  await link(page, 'Report a problem').click();
  await page.getByLabel('Wrong or missing dish').check();
  await page.getByLabel('Note (optional)').fill('No chutney came');
  await accessible(page, '07-report-problem');
  await button(page, 'Report problem').click();
  await expect(page.getByText('Problem: No chutney came')).toBeVisible();
  await accessible(page, '08-card-with-problem');

  // The cashier keeps the list and may ring, but does not seat.
  await signIn(page, CASHIER);
  await page.goto('/#/d/tables/waitlist');
  await button(page, /^Meera/).click();
  await expect(button(page, 'They left')).toBeVisible();
  await expect(button(page, /^Seat/)).toHaveCount(0);
  await button(page, 'They left').click();
  await expect(heading(page, 'Waitlist (1)')).toBeVisible();
  await page.goto('/#/d/tables/bookings');
  await button(page, /Kavita/).click();
  await button(page, 'Call').click();
  await expect(link(page, '+919000054321')).toBeVisible();

  // The cook sees it on the kitchen's screen.
  await signIn(page, KITCHEN);
  const problems = page.getByRole('list', { name: 'Table problems' });
  await expect(problems).toContainText('No chutney came');
  await accessible(page, '09-kitchen');

  // The manager too, and marks it sorted.
  await signIn(page, MANAGER);
  await page.goto('/#/');
  await link(page, '1 table problem is open').click();
  await expect(problems).toContainText('No chutney came');
  await accessible(page, '10-problems-manager');
  await button(page, /^Sorted/).click();
  await expect(heading(page, 'No open problems')).toBeVisible();

  // Without the internet the lists stay, and nothing can be changed.
  await page.goto('/#/d/tables/waitlist');
  await expect(heading(page, 'Waitlist (1)')).toBeVisible();
  await page.context().setOffline(true);
  await expect(page.getByText('No internet.', { exact: false })).toBeVisible();
  await expect(link(page, 'Add walk-in party')).toBeHidden();
  await accessible(page, '11-offline');
  await page.context().setOffline(false);

  // A list that cannot be loaded says so.
  await page.route('**/api/docks/tables/guests*', (route) => route.abort());
  await page.goto('/#/d/tables/bookings');
  await expect(button(page, 'Try again')).toBeVisible();
  await accessible(page, '12-error');
  await page.unroute('**/api/docks/tables/guests*');
  await button(page, 'Try again').click();
  await expect(heading(page, 'Reservations · Today')).toBeVisible();

  // Switched off: the past can be read and nothing changed.
  await signIn(page, OWNER);
  expect(await send(page, 'POST', '/api/docks/tables/disable', { confirm: true })).toBe(200);
  await page.reload();
  await signIn(page, OWNER);
  await page.goto('/#/d/tables/waitlist');
  await expect(page.getByRole('status').filter({ hasText: 'switched off' })).toBeVisible();
  await expect(link(page, 'Add walk-in party')).toBeHidden();
  await accessible(page, '13-switched-off');
});
