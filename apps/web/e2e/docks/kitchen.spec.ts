import { randomUUID } from 'node:crypto';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { ownAddress } from '../address';

/** The Kitchen screens against the real server, as each role uses them. All names are made up. */

const lookUp = async <T>(path: string) =>
  (await (await fetch(`http://127.0.0.1:3001${path}`)).json()) as T;

const person = (name: string, role: string, pin: string) => ({ id: randomUUID(), name, role, pin });
const OWNER = person('Meera', 'owner', '2580');
const WAITER = person('Ravi', 'waiter', '4826');
const KITCHEN = person('Asha', 'kitchen', '7391');
const CASHIER = person('Kiran', 'cashier', '1593');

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
  await page.screenshot({ path: `test-results/kitchen/${name}.png` });
}

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const link = (page: Page, name: string) => page.getByRole('link', { name, exact: true });
const heading = (page: Page, name: string | RegExp) => page.getByRole('heading', { name });
const card = (page: Page, name: RegExp) =>
  page.getByRole('list', { name: 'Tickets' }).getByRole('listitem', { name });

async function signIn(page: Page, who: typeof OWNER) {
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  const change = page.getByRole('button', { name: 'Switch', exact: true });
  const names = page.getByRole('list', { name: 'Staff' });
  await expect(change.or(names)).toBeVisible();
  if (await change.isVisible()) await change.click();
  await names.getByRole('button', { name: new RegExp(`^${who.name}`) }).click();
  for (const digit of who.pin) await page.getByRole('button', { name: digit, exact: true }).click();
  await expect(page.getByRole('navigation', { name: 'Main' })).toBeVisible();
}

interface Restaurant {
  tenantId: string;
  outletId: string;
  email: string;
}

/** Signs the owner in by email and makes this browser one of the restaurant's devices. */
async function device(page: Page, r: Restaurant, name: string, people: (typeof OWNER)[] = []) {
  // An address of its own (from the range kept for examples), so that signing in here does not use up
  // the other tests' allowance of email codes.
  await page.context().setExtraHTTPHeaders(ownAddress());
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  await post(page, '/api/auth/email-otp/send', { email: r.email });
  let otp: string | null = null;
  await expect.poll(async () => (otp = await lookUp(`/otp?email=${r.email}`))).toBeTruthy();
  await post(page, '/api/auth/email-otp/verify', { email: r.email, otp });
  await post(page, '/api/auth/select-tenant', { tenantId: r.tenantId });
  for (const who of people) await post(page, '/api/staff', who);
  await post(page, '/api/devices', { id: randomUUID(), name, outletId: r.outletId });
}

async function typeTicket(page: Page, table: string, item: string, quantity = '1') {
  await link(page, 'New ticket').click();
  await page.getByLabel('Table or name').fill(table);
  await page.getByLabel('Item', { exact: true }).fill(item);
  await page.getByLabel('How many').fill(quantity);
}

test('a waiter types an order, the cook sees it at once and works it to the end', async ({
  page,
  browser,
}) => {
  test.setTimeout(180_000);
  const r = await lookUp<Restaurant>('/restaurant?dock=kitchen');
  // Counts the notes played, which a test cannot hear.
  await page.addInitScript(() => {
    const create = AudioContext.prototype.createOscillator;
    AudioContext.prototype.createOscillator = function (this: AudioContext) {
      document.documentElement.dataset['tones'] = String(
        Number(document.documentElement.dataset['tones'] ?? 0) + 1,
      );
      return create.call(this);
    };
  });
  await device(page, r, 'Kitchen tablet', [OWNER, WAITER, KITCHEN, CASHIER]);
  await page.setViewportSize({ width: 1024, height: 768 });
  await signIn(page, KITCHEN);
  // The cook starts on the board.
  await expect(heading(page, 'Kitchen (0)')).toBeVisible();
  await expect(heading(page, 'Nothing to cook')).toBeVisible();
  await accessible(page, '01-empty');

  const phone = await (
    await browser.newContext({ viewport: { width: 390, height: 844 } })
  ).newPage();
  await device(phone, r, 'Phone');
  await signIn(phone, WAITER);
  await phone.goto('/#/d/kitchen/board');

  await typeTicket(phone, 'T4', 'Masala dosa', '2');
  await phone.getByLabel('Note', { exact: true }).fill('Less oil');
  await button(phone, 'Add another item').click();
  await phone.getByLabel('Item', { exact: true }).nth(1).fill('Kesari bath');
  await phone.getByLabel('Course').nth(1).selectOption('2');
  await phone.getByLabel('Hold until asked').check();
  await accessible(phone, '02-new-ticket-phone');
  const sent = Date.now();
  await button(phone, 'Send to kitchen').click();
  await expect(card(page, /^T4/)).toBeVisible();
  expect(Date.now() - sent, 'shown on the other device').toBeLessThan(2_000);
  await expect(page.locator('html')).toHaveAttribute('data-tones', '2');

  // The waiter may say "served", not how far the cooking is.
  await expect(card(phone, /^T4/)).toBeVisible();
  await expect(card(phone, /^T4/).getByRole('button', { name: /^Start:/ })).toBeHidden();
  await expect(card(phone, /^T4/).getByRole('button', { name: /^Served:/ })).toBeHidden();
  await accessible(phone, '03-waiter-board-phone');

  await typeTicket(phone, 'Parcel 18', 'Idli vada', '3');
  await button(phone, 'Send to kitchen').click();
  await expect(card(page, /^Parcel 18/)).toBeVisible();
  await expect(card(page, /^T4/)).toContainText('Held, course 2');
  await accessible(page, '04-board');

  await card(page, /^T4/)
    .getByRole('button', { name: /^Start: / })
    .click();
  await expect(card(page, /^T4/)).toContainText('Cooking');

  // One item: more time, a problem.
  await card(page, /^T4/)
    .getByRole('button', { name: /Masala dosa/ })
    .click();
  await accessible(page, '05-item');
  await button(page, '+5 min').click();
  await expect(page.getByRole('dialog')).toBeHidden();
  await card(page, /^T4/)
    .getByRole('button', { name: /Masala dosa/ })
    .click();
  await button(page, 'Tell the waiter there is a problem').click();
  await page.getByLabel('What is wrong (optional)').fill('Batter is over');
  await button(page, 'Tell the waiter').click();
  await expect(card(page, /^T4/)).toContainText('Batter is over');
  await expect(card(phone, /^T4/)).toContainText('Batter is over');

  await card(page, /^T4/)
    .getByRole('button', { name: /^Ready: / })
    .click();
  await expect(card(page, /^T4/)).toContainText('Ready');
  await accessible(page, '06-ready');

  // Course hold.
  await card(page, /^T4/).getByRole('link', { name: 'Courses of this order' }).click();
  await expect(page.getByRole('listitem', { name: 'Course 2' })).toContainText('On hold');
  await accessible(page, '07-courses');
  await button(page, 'Start course 2').click();
  await expect(page.getByRole('listitem', { name: 'Course 2' })).toContainText('Waiting');
  await button(page, 'Hold course 2').click();
  await expect(page.getByRole('listitem', { name: 'Course 2' })).toContainText('On hold');
  await link(page, 'Back').click();
  await button(page, 'Start course 2').click();
  await expect(card(page, /^T4/)).not.toContainText('Held');

  // A typed item is cancelled by the waiter, and the cook says that it was seen.
  await card(phone, /^Parcel 18/)
    .getByRole('button', { name: /Idli vada/ })
    .click();
  await button(phone, 'Cancel this item').click();
  await phone.getByLabel('Why is it cancelled').fill('Guest left');
  await button(phone, 'Cancel item').click();
  const cancelled = card(page, /^Parcel 18/).filter({ hasText: 'Stop making these' });
  await expect(cancelled).toContainText('Guest left');
  await accessible(page, '08-cancelled');
  await cancelled.getByRole('button', { name: 'Seen' }).click();
  await expect(cancelled).toBeHidden();

  // Served, found under Done, and put back.
  await card(page, /^T4/)
    .getByRole('button', { name: /^Start: / })
    .click();
  await card(page, /^T4/)
    .getByRole('button', { name: /^Ready: / })
    .click();
  await card(page, /^T4/)
    .getByRole('button', { name: /^Served: / })
    .click();
  await expect(heading(page, 'Nothing to cook')).toBeVisible();
  await link(page, 'Done').click();
  await expect(page.getByRole('list', { name: 'Finished tickets' })).toContainText('Masala dosa');
  await accessible(page, '09-done');
  await page.getByRole('button', { name: /^Put back on the board: T4/ }).click();
  await link(page, 'Back').click();
  await expect(card(page, /^T4/)).toContainText('Ready');

  // Sound can be turned off, and stays off.
  await button(page, 'Sound on').click();
  await link(page, 'Done').click();
  await link(page, 'Back').click();
  await expect(button(page, 'Sound off')).toBeVisible();

  // No internet: the board stays, says so, and what is tapped waits on this device.
  await page.context().setOffline(true);
  await expect(page.getByRole('alert').filter({ hasText: 'No internet' })).toBeVisible();
  await card(page, /^T4/)
    .getByRole('button', { name: /Kesari bath/ })
    .click();
  await expect(page.getByText('You can say how far it is.')).toBeVisible();
  await expect(button(page, 'Tell the waiter there is a problem')).toBeDisabled();
  await button(page, 'Undo one step').click();
  await expect(card(page, /^T4/)).toContainText('Not sent yet');
  await accessible(page, '10-offline');
  await typeTicket(phone, 'T9', 'Vada', '1');
  await button(phone, 'Send to kitchen').click();
  await expect(card(phone, /^T9/)).toBeVisible();
  await page.context().setOffline(false);
  await expect(card(page, /^T9/)).toBeVisible();
  await expect(card(page, /^T4/)).not.toContainText('Not sent yet');
  await expect(card(phone, /^T4/)).toContainText('Cooking');

  await phone.context().close();
});

test('stations, telling the kitchen by voice, and switching off', async ({ page }) => {
  test.setTimeout(150_000);
  const r = await lookUp<Restaurant>('/restaurant?dock=kitchen');
  await device(page, r, 'Till', [OWNER, WAITER, KITCHEN, CASHIER]);
  await signIn(page, OWNER);
  await page.goto('/#/d/kitchen/stations');
  await expect(heading(page, 'Kitchen stations')).toBeVisible();
  await button(page, 'Add station').click();
  await page.getByLabel('Name', { exact: true }).fill('Drinks');
  await page.getByRole('switch', { name: 'Screen' }).uncheck();
  await expect(page.getByText('Turn on at least one.')).toBeVisible();
  await expect(button(page, 'Save station')).toBeDisabled();
  await page.getByRole('switch', { name: 'Printed slip' }).check();
  await accessible(page, '20-new-station');
  await button(page, 'Save station').click();
  await expect(page.getByText('Drinks only has printed slips on')).toBeVisible();
  await accessible(page, '21-slip-warning');
  await page.getByRole('button', { name: /^Drinks/ }).click();
  await page.getByRole('switch', { name: 'Told by waiter' }).check();
  await button(page, 'Save station').click();
  await expect(page.getByText('only has printed slips on')).toBeHidden();
  await accessible(page, '22-stations');

  await page.goto('/#/d/kitchen/board');
  await typeTicket(page, 'T7', 'Filter coffee', '4');
  await page.getByLabel('Station').selectOption({ label: 'Drinks' });
  await button(page, 'Send to kitchen').click();
  await expect(heading(page, /^Kitchen \(/)).toBeVisible();

  // Waiter: the home screen points at it.
  await signIn(page, WAITER);
  await page.goto('/#/');
  await page.getByRole('link', { name: '1 to tell the kitchen' }).click();
  await expect(page.getByRole('list', { name: 'Not told yet' })).toContainText('Filter coffee');
  await accessible(page, '23-tell');
  await button(page, 'Told kitchen: T7').click();
  await expect(heading(page, 'The kitchen knows everything')).toBeVisible();
  await accessible(page, '24-all-told');

  // The station without a screen is finished from its own tab.
  await page.goto('/#/d/kitchen/board');
  await button(page, 'Drinks (1)').click();
  await card(page, /^T7/)
    .getByRole('button', { name: /^Served: / })
    .click();
  await expect(heading(page, 'Nothing to cook')).toBeVisible();

  // A ticket past its time stands out. The time is moved back in the answer, not waited for.
  await page.route('**/api/docks/kitchen/board*', async (route) => {
    const answer = await route.fetch();
    const body = (await answer.json()) as { tickets: { items: { dueAt: string | null }[] }[] };
    for (const item of body.tickets.flatMap((t) => t.items))
      item.dueAt = new Date(Date.now() - 4 * 60_000).toISOString();
    await route.fulfill({ response: answer, json: body });
  });
  await typeTicket(page, 'T8', 'Pongal', '1');
  await button(page, 'Send to kitchen').click();
  await button(page, 'All screens').click();
  await expect(card(page, /^T8/)).toContainText(/Late \d min/);
  await button(page, 'Late (1)').click();
  await accessible(page, '27-late');
  await page.unroute('**/api/docks/kitchen/board*');

  await signIn(page, CASHIER);
  await page.goto('/#/d/kitchen/board');
  await expect(link(page, 'New ticket')).toBeVisible();
  await expect(link(page, 'Stations')).toBeHidden();

  // A server that does not answer: the last board stays, and says so.
  await page.route('**/api/docks/kitchen/board*', (route) => route.abort());
  await page.goto('/#/');
  await page.goto('/#/d/kitchen/board');
  await expect(
    page.getByRole('alert').filter({ hasText: /This is what the server had at \d\d:\d\d/ }),
  ).toBeVisible();
  await expect(heading(page, /^Kitchen \(/)).toBeVisible();
  await accessible(page, '25-error');
  await page.unroute('**/api/docks/kitchen/board*');
  await expect(page.getByText('This is what the server had')).toBeHidden({ timeout: 20_000 });

  // Switched off: old tickets can be read and nothing changes.
  await signIn(page, OWNER);
  await page.goto('/#/d/kitchen/board');
  // This device is still on the Drinks tab.
  await button(page, 'All screens').click();
  await typeTicket(page, 'T2', 'Upma', '1');
  await button(page, 'Send to kitchen').click();
  await expect(card(page, /^T2/)).toBeVisible();
  await post(page, '/api/docks/kitchen/disable', { confirm: true });
  await expect(page.getByRole('status').filter({ hasText: 'switched off' })).toBeVisible();
  await expect(card(page, /^T2/)).toBeVisible();
  await expect(card(page, /^T2/).getByRole('button')).toHaveCount(0);
  await expect(link(page, 'New ticket')).toBeHidden();
  await accessible(page, '26-switched-off');
});

test('what a review found: held items, no screen, a wrong Served, double taps', async ({
  page,
}) => {
  test.setTimeout(150_000);
  const r = await lookUp<Restaurant>('/restaurant?dock=kitchen');
  await device(page, r, 'Till', [OWNER, KITCHEN]);
  await signIn(page, KITCHEN);

  await typeTicket(page, 'T1', 'Dosa');
  await button(page, 'Add another item').click();
  await page.getByLabel('Item', { exact: true }).nth(1).fill('Vada');
  await button(page, 'Send to kitchen').click();

  // Two taps make one step.
  const t1 = card(page, /^T1/);
  await t1.getByRole('button', { name: /^Start: / }).click();
  const ready = t1.getByRole('button', { name: /^Ready: / });
  await expect(ready).toBeDisabled();
  await ready.click({ force: true });
  await expect(ready).toBeEnabled();
  await expect(t1).toContainText('Cooking');

  // A wrong "Served" on one item is put back.
  await t1.getByRole('button', { name: /Dosa/ }).click();
  await button(page, 'Mark served').click();
  await expect(t1.getByRole('button', { name: /Dosa/ })).toContainText('Served');
  await t1.getByRole('button', { name: /Dosa/ }).click();
  await button(page, 'Not served yet: put it back').click();
  await expect(t1.getByRole('button', { name: /Dosa/ })).toContainText('Ready');

  // The only station has no screen: its tickets are still reached.
  await signIn(page, OWNER);
  await page.goto('/#/d/kitchen/stations');
  await page.getByRole('button', { name: /^Kitchen/ }).click();
  await page.getByRole('switch', { name: 'Told by waiter' }).check();
  await page.getByRole('switch', { name: 'Screen' }).uncheck();
  await button(page, 'Save station').click();
  await expect(page.getByRole('dialog')).toBeHidden();
  await page.goto('/#/d/kitchen/board');
  await typeTicket(page, 'T2', 'Halwa');
  await page.getByLabel('Course').selectOption('2');
  await page.getByLabel('Hold until asked').check();
  await button(page, 'Send to kitchen').click();
  await expect(heading(page, 'Nothing to cook')).toBeHidden();
  await button(page, 'Kitchen has no screen: 2 open').click();
  await expect(card(page, /^T2/)).toBeVisible();

  // The waiter is told not to have it cooked.
  await page.goto('/#/d/kitchen/tell');
  await expect(page.getByRole('list', { name: 'Not told yet' })).toContainText(
    'Hold, course 2. Do not cook yet.',
  );
  await accessible(page, '30-tell-held');
});

test('says when paper cannot tell the kitchen', async ({ page }) => {
  test.setTimeout(120_000);
  const r = await lookUp<Restaurant>('/restaurant?dock=kitchen');
  await device(page, r, 'Till', [OWNER, WAITER]);
  await signIn(page, OWNER);
  // Printing is not part of this server yet, so its word is put into the answers.
  await page.route(/api\/docks\/kitchen\/(stations|board|to-tell)/, async (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    const answer = await route.fetch();
    const body = (await answer.json()) as {
      slips?: string;
      tickets?: { label: string; slipProblem?: string | null; toTell: boolean }[];
    };
    if (body.slips !== undefined) body.slips = 'no_printer';
    for (const ticket of body.tickets ?? []) {
      ticket.slipProblem = ticket.label === 'T1' ? 'names' : 'no_slip';
    }
    await route.fulfill({ response: answer, json: body });
  });
  await page.goto('/#/d/kitchen/stations');
  await button(page, 'Add station').click();
  await page.getByLabel('Name', { exact: true }).fill('Drinks');
  await page.getByRole('switch', { name: 'Screen' }).uncheck();
  await page.getByRole('switch', { name: 'Printed slip' }).check();
  await expect(page.getByText('Needs a printer for the kitchen')).toBeVisible();
  await accessible(page, '30-slip-needs-printer');
  await button(page, 'Save station').click();
  await expect(page.getByText('no printer is set up for the kitchen')).toBeVisible();
  await accessible(page, '31-no-printer');
  await page.getByRole('button', { name: /^Drinks/ }).click();
  await page.getByRole('switch', { name: 'Told by waiter' }).check();
  await button(page, 'Save station').click();

  for (const [table, dish] of [
    ['T1', 'मसाला डोसा'],
    ['T2', 'Filter coffee'],
  ] as const) {
    await page.goto('/#/d/kitchen/board');
    await typeTicket(page, table, dish, '1');
    await page.getByLabel('Station').selectOption({ label: 'Drinks' });
    await button(page, 'Send to kitchen').click();
    await expect(heading(page, /^Kitchen \(/)).toBeVisible();
  }
  await page.goto('/#/d/kitchen/tell');
  const list = page.getByRole('list', { name: 'Not told yet' });
  await expect(list).toContainText('The printer cannot write this name. Tell the kitchen.');
  await expect(list).toContainText('No slip could be made. Tell the kitchen.');
  await accessible(page, '32-tell-why');
});

test('many changes in a row: a screen loads now and then, and ends with the last one', async ({
  page,
}) => {
  const r = await lookUp<Restaurant>('/restaurant?dock=kitchen');
  await device(page, r, 'Kitchen tablet', [OWNER]);
  await signIn(page, OWNER);
  await page.goto('/#/d/kitchen/board');
  await expect(heading(page, 'Kitchen (0)')).toBeVisible();
  const home = await page.context().newPage();
  await home.goto('/');
  await signIn(home, OWNER);

  const asked = { board: 0, toTell: 0 };
  page.on('request', (q) => void (q.url().includes('/kitchen/board?') && asked.board++));
  let lastToTell = 0;
  home.on('request', (q) => {
    if (!q.url().includes('/kitchen/to-tell?')) return;
    asked.toTell++;
    lastToTell = Date.now();
  });
  let lastChange = 0;
  const from = Date.now();
  for (let n = 1; n <= 20; n += 1) {
    // Before it is saved: a load between the save and its answer has it too.
    lastChange = Date.now();
    await post(page, '/api/docks/kitchen/tickets', {
      id: randomUUID(),
      to: { label: `Table ${n}` },
      note: null,
      lines: [
        {
          lineId: randomUUID(),
          name: 'Idli',
          amount: { unit: 'piece', count: 1 },
          note: null,
          stationId: null,
          course: null,
          hold: false,
        },
      ],
    });
    await page.waitForTimeout(200);
  }
  await expect(heading(page, 'Kitchen (20)')).toBeVisible();
  // Home asks again for the last change too.
  await expect.poll(() => lastToTell - lastChange).toBeGreaterThan(0);
  // The first at once, then one a second on the board, and one every two seconds elsewhere.
  const seconds = (Date.now() - from) / 1_000;
  expect(asked.board).toBeLessThanOrEqual(Math.ceil(seconds) + 1);
  expect(asked.toTell).toBeLessThanOrEqual(Math.ceil(seconds / 2) + 1);
});
