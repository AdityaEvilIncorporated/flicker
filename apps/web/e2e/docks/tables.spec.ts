import { randomUUID } from 'node:crypto';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { ownAddress } from '../address';

/** The floor screens against the real server, as each role uses them. All names are made up. */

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
  await page.screenshot({ path: `test-results/tables/${name}.png` });
}

async function pin(page: Page, value: string) {
  for (const digit of value) await page.getByRole('button', { name: digit, exact: true }).click();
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
    '/restaurant?dock=tables',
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
const nav = (page: Page, name: string) =>
  page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name, exact: true }).click();

interface Floor {
  tables: { id: string; name: string; sittingId: string | null; version: number; seats: number }[];
}
const floorOf = (page: Page) =>
  page.evaluate(
    async () => (await fetch('/api/docks/tables')).json() as Promise<unknown>,
  ) as Promise<Floor>;
const tableId = async (page: Page, name: string) =>
  (await floorOf(page)).tables.find((t) => t.name === name)?.id ?? '';

/** A typed order for the party at a table, as the order pad will send it. */
async function order(page: Page, table: string, name: string, rupees: number) {
  const found = (await floorOf(page)).tables.find((t) => t.name === table);
  const orderId = randomUUID();
  await post(page, '/api/docks/orders/orders', {
    id: orderId,
    channel: 'dine_in',
    note: null,
    table: { tableId: found?.id, sittingId: found?.sittingId ?? randomUUID() },
    lines: [
      {
        lineId: randomUUID(),
        typed: { name, unitPaise: rupees * 100, taxClass: null },
        amount: { unit: 'piece', count: 1 },
        note: null,
      },
    ],
    totalPaise: rupees * 100,
  });
  return orderId;
}
const stage = (page: Page, orderId: string, to: string) =>
  post(page, `/api/docks/orders/orders/${orderId}/stage`, { stage: to });

async function seat(page: Page, table: string, guests: string) {
  await tile(page, table).click();
  await button(page, guests).click();
  await button(page, `Seat ${guests}`).click();
  await expect(heading(page, `Table ${table}`)).toBeVisible();
}

test('a floor is set up, and each role does with it what it may', async ({ page }) => {
  test.setTimeout(240_000);
  await setUp(page);
  await nav(page, 'Tables');
  await expect(heading(page, 'No tables yet')).toBeVisible();
  await accessible(page, '01-empty');

  await link(page, 'Set up tables').click();
  await button(page, 'Add a section').click();
  await page.getByLabel('Section').nth(1).fill('Patio');
  await page.getByLabel('Letter').nth(1).fill('P');
  await accessible(page, '02-setup');
  await button(page, 'Save 12 tables').click();
  await expect(heading(page, 'Floor plan')).toBeVisible();
  await expect(page.getByText('12 tables, 48 seats')).toBeVisible();
  await accessible(page, '03-plan-phone');

  // The plan on a computer: change a table, reorder, save.
  await page.setViewportSize({ width: 1440, height: 900 });
  await button(page, /^Edit T1/).click();
  await page.getByLabel('Seats').fill('2');
  await page.getByLabel('Shape').selectOption('round');
  await accessible(page, '04-edit-table-desktop');
  await button(page, 'Save table').click();
  await expect(button(page, /^Edit T1/)).toContainText('2 seats');
  await button(page, 'Move T1 later').click();
  await page
    .locator('li[draggable]')
    .filter({ hasText: 'T8' })
    .dragTo(page.locator('li[draggable]').filter({ hasText: 'T3' }));
  await button(page, 'Save layout').click();
  await expect(page.getByText('Layout saved')).toBeVisible();
  await expect
    .poll(async () => (await floorOf(page)).tables.slice(0, 4).map((t) => t.name))
    .toEqual(['T2', 'T1', 'T8', 'T3']);
  await accessible(page, '05-plan-desktop');
  await button(page, 'Add table').click();
  await button(page, 'Add table').last().click();
  await expect(button(page, /^Edit T9/)).toBeVisible();
  await button(page, /^Edit T9/).click();
  await button(page, 'Archive table').click();
  await page.getByRole('dialog').getByRole('button', { name: 'Archive', exact: true }).click();
  await expect(button(page, /^Edit T9/)).toBeHidden();

  // A change made elsewhere is not undone by an open editor.
  await button(page, /^Edit T2/).click();
  await page.getByLabel('Seats').fill('6');
  const t2 = (await floorOf(page)).tables.find((t) => t.name === 'T2');
  const sectionId = await page.evaluate(async () => {
    const floor = (await (await fetch('/api/docks/tables')).json()) as {
      sections: { id: string }[];
    };
    return floor.sections[0]?.id;
  });
  expect(
    await send(page, 'PUT', `/api/docks/tables/tables/${t2?.id}`, {
      version: t2?.version,
      name: 'T2',
      seats: 8,
      shape: 'square',
      sectionId,
    }),
  ).toBe(200);
  await expect(page.getByRole('alert')).toContainText('Someone else changed this table');
  await expect(button(page, 'Save table')).toBeDisabled();
  await button(page, 'Show the new values').click();
  await expect(page.getByLabel('Seats')).toHaveValue('8');
  await button(page, 'Close').click();
  await page.setViewportSize({ width: 390, height: 844 });

  // The waiter starts on the floor.
  await signIn(page, WAITER);
  await expect(button(page, 'All (12)')).toBeVisible();
  await expect(link(page, 'Tables')).toHaveAttribute('aria-current', 'page');
  await tile(page, 'T4').click();
  await button(page, '3').click();
  await accessible(page, '10-seat');
  await button(page, 'Seat 3').click();
  await expect(heading(page, 'Table T4')).toBeVisible();
  await expect(page.getByRole('region', { name: 'Table T4' })).toContainText('3 guests');
  await accessible(page, '11-card');
  await link(page, 'Back').click();

  // Real orders: ready, waiting for money, and a mark by hand.
  await seat(page, 'T1', '2');
  await link(page, 'Back').click();
  await seat(page, 'T2', '4');
  await link(page, 'Back').click();
  const ready = await order(page, 'T4', 'Ghee roast', 180);
  await stage(page, ready, 'preparing');
  await stage(page, ready, 'ready');
  const served = await order(page, 'T1', 'Filter coffee', 90);
  await stage(page, served, 'preparing');
  await stage(page, served, 'ready');
  await stage(page, served, 'served');
  // No reload and no tap: the floor hears of it.
  await expect(tile(page, 'T4')).toContainText('Ready');
  await expect(tile(page, 'T4')).toContainText('₹180');
  await expect(tile(page, 'T1')).toContainText('Bill due');
  await expect(tile(page, 'T2')).toContainText('Seated');
  await accessible(page, '12-floor');
  await button(page, 'Needs me (2)').click();
  await expect(tile(page, 'T2')).toBeHidden();
  await accessible(page, '13-needs-me');
  await button(page, /^All/).click();

  // Move, add a table, give it back, join two parties.
  await tile(page, 'T2').click();
  await page.getByText('More for this table').click();
  await link(page, 'Move').click();
  await page.getByRole('radio', { name: /^T5/ }).check();
  await accessible(page, '14-move');
  await button(page, 'Move to T5').click();
  await expect(heading(page, 'Table T5')).toBeVisible();
  await page.getByText('More for this table').click();
  await link(page, 'Join tables').click();
  await page.getByRole('radio', { name: /^T6/ }).check();
  await button(page, 'Join T6').click();
  await expect(heading(page, 'Table T5 + T6')).toBeVisible();
  await button(page, 'Give back T6').click();
  await expect(heading(page, 'Table T5')).toBeVisible();
  await page.getByText('More for this table').click();
  await link(page, 'Join tables').click();
  await page.getByRole('radio', { name: /^T1/ }).check();
  await expect(page.getByText('Together, before any added tax')).toBeVisible();
  await accessible(page, '15-join');
  await button(page, 'Join T1').click();
  await expect(heading(page, 'Table T5 + T1')).toBeVisible();
  await expect(page.getByRole('region', { name: 'Table T5 + T1' })).toContainText('₹90');

  // Unpaid: the waiter cannot close it, a manager does with a PIN and a reason.
  await link(page, 'Free table').click();
  await button(page, 'Mark free').click();
  await expect(page.getByRole('alert')).toContainText('₹90 is not paid');
  await accessible(page, '16-unpaid');
  await button(page, 'Close unpaid (manager)').click();
  await page.getByLabel('Reason').selectOption('left_without_paying');
  await page.getByLabel('Manager').selectOption({ label: MANAGER.name });
  await accessible(page, '17-manager-close');
  await pin(page, '0000');
  await expect(page.getByRole('alert').filter({ hasText: /PIN/ })).toBeVisible();
  // The message is on the pad. Nothing lies over the key that sends the next try.
  await expect(button(page, 'Dismiss')).toBeHidden();
  await pin(page, MANAGER.pin);
  await expect(button(page, /^All/)).toBeVisible();
  await expect(tile(page, 'T5')).toContainText('Free');

  // Served but not paid at T4 after paying: paid tables free at once.
  await tile(page, 'T4').click();
  await post(page, `/api/docks/orders/orders/${ready}/paid`, { totalPaise: 18000 });
  await link(page, 'Free table').click();
  await button(page, 'Mark free').click();
  await expect(page.getByRole('alert')).toContainText('has not been served');
  await accessible(page, '18-not-served');
  await button(page, 'Free anyway').click();
  await expect(tile(page, 'T4')).toContainText('Free');

  // A table taken by someone else between the look and the tap.
  await tile(page, 'T7').click();
  const seventh = await tableId(page, 'T7');
  await page.route('**/api/docks/tables', (route) => route.abort());
  await post(page, '/api/docks/tables/sittings', {
    id: randomUUID(),
    tableIds: [seventh],
    guests: 2,
  });
  await page.getByRole('button', { name: /^Seat/ }).click();
  await expect(page.getByText('Someone else has just taken that table.')).toBeVisible();
  await page.unroute('**/api/docks/tables');
  await button(page, 'Dismiss').click();

  // Tablet: the floor with the table beside or above it.
  await page.setViewportSize({ width: 1024, height: 768 });
  // The screen asks again by itself once the server can be reached.
  await expect(tile(page, 'T7')).toContainText('Seated', { timeout: 20_000 });
  await tile(page, 'T7').click();
  await expect(page.getByRole('region', { name: 'Table T7' })).toBeVisible();
  await expect(tile(page, 'T8')).toBeVisible();
  await accessible(page, '19-split-tablet');
  await page.setViewportSize({ width: 390, height: 844 });
  await link(page, 'Back').click();

  // Offline: the last floor stays, and this device keeps what is done. offline-tables.spec.ts
  // goes on from here.
  await page.context().setOffline(true);
  await expect(page.getByText('others may have changed tables too')).toBeVisible();
  await expect(tile(page, 'T3')).toBeEnabled();
  await accessible(page, '20-offline');
  await tile(page, 'T7').click();
  await expect(link(page, 'Free table')).toBeVisible();
  await expect(button(page, 'Mark bill due')).toBeDisabled();
  await page.context().setOffline(false);
  await expect(button(page, 'Mark bill due')).toBeEnabled();

  await signIn(page, CASHIER);
  await nav(page, 'Tables');
  await expect(tile(page, 'T3')).toBeDisabled();
  await tile(page, 'T7').click();
  await expect(heading(page, 'Table T7')).toBeVisible();
  await expect(link(page, 'Free table')).toBeHidden();
  await accessible(page, '21-cashier');

  await signIn(page, KITCHEN);
  await expect(
    page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Tables' }),
  ).toBeHidden();

  await signIn(page, MANAGER);
  await nav(page, 'Tables');
  await expect(tile(page, 'T3')).toBeEnabled();

  // Forty tables on a slow phone.
  const sectionIds = [randomUUID()];
  await post(page, '/api/docks/tables/tables', {
    id: randomUUID(),
    sections: [{ id: sectionIds[0], name: 'Terrace' }],
    tables: Array.from({ length: 28 }, (_, i) => ({
      id: randomUUID(),
      name: `R${i + 1}`,
      sectionId: sectionIds[0],
      seats: 4,
    })),
  });
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 6 });
  await expect(button(page, 'All (40)')).toBeVisible();
  const taps = await page.evaluate(async () => {
    const times: number[] = [];
    const press = (start: string) =>
      [...document.querySelectorAll('button')]
        .find((b) => b.textContent?.startsWith(start))
        ?.click();
    for (let i = 0; i < 10; i += 1) {
      const from = performance.now();
      press(i % 2 === 0 ? 'Needs me' : 'All (');
      await new Promise((done) => requestAnimationFrame(() => setTimeout(done)));
      times.push(performance.now() - from);
    }
    return times.sort((a, b) => a - b);
  });
  // eslint-disable-next-line no-console
  console.log(`40 tables, CPU 6x slower: filter taps ${taps.map(Math.round).join(', ')} ms`);
  expect(taps[5]).toBeLessThan(200);
  await accessible(page, '22-forty');
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });

  // Switched off: the floor can be read and nothing changed.
  await signIn(page, OWNER);
  await nav(page, 'Tables');
  await post(page, '/api/docks/tables/disable', { confirm: true });
  await expect(page.getByRole('status').filter({ hasText: 'switched off' })).toBeVisible();
  await expect(tile(page, 'T3')).toBeDisabled();
  await accessible(page, '23-switched-off');
});

test('a floor that cannot load says so and can be tried again', async ({ page }) => {
  await setUp(page);
  await page.route('**/api/docks/tables', (route) => route.abort());
  await nav(page, 'Tables');
  await expect(heading(page, 'No connection')).toBeVisible();
  await accessible(page, '30-error');
  await page.unroute('**/api/docks/tables');
  await button(page, 'Try again').click();
  await expect(heading(page, 'No tables yet')).toBeVisible();
});

test('an owner on their own phone closes an unpaid table without a PIN', async ({ page }) => {
  const r = await lookUp<{ tenantId: string; email: string }>('/restaurant?dock=tables');
  await elsewhereOnTheInternet(page);
  await page.goto('/');
  await post(page, '/api/auth/email-otp/send', { email: r.email });
  let otp: string | null = null;
  await expect.poll(async () => (otp = await lookUp(`/otp?email=${r.email}`))).toBeTruthy();
  await post(page, '/api/auth/email-otp/verify', { email: r.email, otp });
  await post(page, '/api/auth/select-tenant', { tenantId: r.tenantId });
  await post(page, '/api/docks/tables/tables', {
    id: randomUUID(),
    tables: [{ id: randomUUID(), name: 'T1', sectionId: null, seats: 4 }],
  });
  await page.goto('/#/d/tables/floor');
  await page.reload();
  await seat(page, 'T1', '2');
  await button(page, 'Mark bill due').click();
  await expect(page.getByRole('region', { name: 'Table T1' })).toContainText('Bill due');
  await link(page, 'Free table').click();
  await button(page, 'Mark free').click();
  await button(page, 'Close unpaid (manager)').click();
  await page.getByLabel('Reason').selectOption('complimentary');
  await button(page, 'Close unpaid').click();
  await expect(tile(page, 'T1')).toContainText('Free');
});

/** A restaurant with four tables in one of two sections, on the floor. */
async function fourTables(page: Page) {
  await setUp(page);
  const hall = randomUUID();
  await post(page, '/api/docks/tables/tables', {
    id: randomUUID(),
    sections: [{ id: hall, name: 'Hall' }],
    tables: ['T1', 'T2'].map((name) => ({ id: randomUUID(), name, sectionId: hall, seats: 4 })),
  });
  await nav(page, 'Tables');
}

test('three sections with one letter get names that go on', async ({ page }) => {
  await setUp(page);
  await page.goto('/#/d/tables/plan');
  await button(page, 'Add a section').click();
  await button(page, 'Add a section').click();
  await page.getByLabel('Letter').nth(1).fill('T');
  await page.getByLabel('Letter').nth(2).fill('T');
  await button(page, 'Save 16 tables').click();
  await expect(page.getByText('16 tables, 64 seats')).toBeVisible();
});

test('paid while a manager closes it, with food not served, asks about the food', async ({
  page,
}) => {
  await fourTables(page);
  await seat(page, 'T1', '2');
  const dosa = await order(page, 'T1', 'Dosa', 90);
  await expect(page.getByRole('region', { name: 'Table T1' })).toContainText('₹90');
  await link(page, 'Free table').click();
  await button(page, 'Mark free').click();
  await button(page, 'Close unpaid (manager)').click();
  await page.getByLabel('Reason').selectOption('mistake');
  await page.getByLabel('Note (optional)').fill('Typed twice');

  // A blip of the connection keeps what was typed.
  await page.context().setOffline(true);
  await expect(button(page, 'Keep it open')).toBeVisible();
  await page.context().setOffline(false);
  await expect(page.getByLabel('Note (optional)')).toHaveValue('Typed twice');

  await post(page, `/api/docks/orders/orders/${dosa}/paid`, { totalPaise: 9000 });
  await page.getByLabel('Manager').selectOption({ label: MANAGER.name });
  await pin(page, MANAGER.pin);
  await expect(page.getByRole('alert')).toContainText('has not been served');
  await button(page, 'Free anyway').click();
  await expect(tile(page, 'T1')).toContainText('Free');
});

test('the same mark again after a lost answer is saved again', async ({ page }) => {
  await fourTables(page);
  await seat(page, 'T1', '2');
  await page.route('**/bill', async (route) => {
    await route.fetch();
    await route.abort();
  });
  await button(page, 'Mark bill due').click();
  await expect(button(page, 'Clear bill mark')).toBeVisible();
  await page.unroute('**/bill');
  // Said on the page, over no button.
  await expect(page.getByRole('alert')).toContainText('No answer from the server');
  await expect(button(page, 'Dismiss')).toBeHidden();

  // Someone else clears it, and it is marked once more.
  const sittingId = (await floorOf(page)).tables.find((t) => t.name === 'T1')?.sittingId;
  expect(
    await send(page, 'PUT', `/api/docks/tables/sittings/${sittingId}/bill`, { bill: 'none' }),
  ).toBe(200);
  await button(page, 'Mark bill due').click();
  await expect(button(page, 'Clear bill mark')).toBeVisible();
  // It has worked now, so nothing says that it failed.
  await expect(page.getByRole('alert')).toBeHidden();
  await link(page, 'Back').click();
  await expect(tile(page, 'T1')).toContainText('Bill due');
});

test('a table with two orders is settled in one step, and a lost answer counts once', async ({
  page,
}) => {
  await fourTables(page);
  await seat(page, 'T1', '2');
  await link(page, 'Back').click();
  const first = await order(page, 'T1', 'Ghee roast', 180);
  const second = await order(page, 'T1', 'Filter coffee', 90);
  await tile(page, 'T1').click();
  const card = page.getByRole('region', { name: 'Table T1' });
  await expect(card).toContainText('₹270');
  await expect(card.getByText('To pay, before any added tax')).toBeVisible();
  // The orders are what is paid, so nothing is offered that would be refused.
  await expect(button(page, 'Mark paid')).toBeHidden();
  await accessible(page, '20-owed');
  await button(page, 'Mark ₹270 as paid').click();
  const sheet = page.getByRole('dialog', { name: 'Take ₹270?' });
  await expect(sheet.getByRole('list', { name: 'Not paid' }).getByRole('listitem')).toHaveCount(2);
  await expect(sheet.getByRole('button', { name: 'Choose how it was paid' })).toBeDisabled();
  await sheet.getByRole('button', { name: 'UPI' }).click();
  await accessible(page, '21-settle');

  // The server marks them, and the answer is lost on the way.
  await page.route('**/orders/paid', async (route) => {
    await route.fetch();
    await route.abort();
  });
  await sheet.getByRole('button', { name: 'Mark as paid' }).click();
  await expect(sheet).toBeHidden();
  await page.unroute('**/orders/paid');
  await expect(button(page, /^Mark ₹/)).toBeHidden();
  await expect(card).toContainText('Nothing', { timeout: 15_000 });

  const read = (id: string) =>
    page.evaluate(
      async (path) =>
        ((await (await fetch(path)).json()) as { order: { markedPaidPaise: number } }).order,
      `/api/docks/orders/orders/${id}`,
    );
  await expect.poll(async () => (await read(first)).markedPaidPaise).toBe(18_000);
  expect((await read(second)).markedPaidPaise).toBe(9_000);
  await page.goto(`/#/d/orders/open/${first}`);
  await expect(page.getByText('Marked as paid, UPI')).toBeVisible();
});

test('a price that changed meanwhile is not taken, and the page says so', async ({ page }) => {
  await fourTables(page);
  await seat(page, 'T1', '2');
  await link(page, 'Back').click();
  const only = await order(page, 'T1', 'Ghee roast', 180);
  await tile(page, 'T1').click();
  await button(page, 'Mark ₹180 as paid').click();
  const sheet = page.getByRole('dialog', { name: 'Take ₹180?' });
  await sheet.getByRole('button', { name: 'Cash' }).click();
  await post(page, `/api/docks/orders/orders/${only}/lines`, {
    lines: [
      {
        lineId: randomUUID(),
        typed: { name: 'Vada', unitPaise: 4_000, taxClass: null },
        amount: { unit: 'piece', count: 1 },
        note: null,
      },
    ],
    totalPaise: 4_000,
  });
  await sheet.getByRole('button', { name: 'Mark as paid' }).click();
  await expect(sheet).toBeHidden();
  await expect(page.getByRole('alert')).toContainText('The price changed');
  await button(page, 'Mark ₹220 as paid').click();
  await expect(page.getByRole('alert')).toBeHidden();
  await page.getByRole('dialog').getByRole('button', { name: 'Cash' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Mark as paid' }).click();
  await expect(page.getByRole('region', { name: 'Table T1' })).toContainText('Nothing');
});
