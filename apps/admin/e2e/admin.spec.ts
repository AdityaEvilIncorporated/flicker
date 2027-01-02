import { createHmac, randomUUID } from 'node:crypto';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Browser, type Page, type Route } from '@playwright/test';

const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];
const HELPER = 'http://127.0.0.1:3002';
/** Set to a folder to keep pictures of the pages. */
const SHOTS = process.env['SHOTS'];

async function helper<T>(path: string): Promise<T> {
  const res = await fetch(`${HELPER}/${path}`);
  if (!res.ok) throw new Error(`${path}: ${res.status}`);
  return (await res.json()) as T;
}
const signUp = (name: string, docks: string) =>
  helper<{ id: string }>(`request?name=${encodeURIComponent(name)}&docks=${docks}`);

/** What an authenticator app shows (RFC 6238). */
function totp(secret: string, stepsAhead = 0): string {
  const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const bits = [...secret].map((l) => letters.indexOf(l).toString(2).padStart(5, '0')).join('');
  const key = Buffer.from((bits.match(/.{8}/g) ?? []).map((byte) => parseInt(byte, 2)));
  const step = Buffer.alloc(8);
  step.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000) + stepsAhead));
  const hash = createHmac('sha1', key).update(step).digest();
  const at = (hash.at(-1) ?? 0) & 15;
  return String((hash.readUInt32BE(at) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

async function dismiss(page: Page) {
  const close = page.getByRole('button', { name: 'Dismiss' });
  while ((await close.count()) > 0) await close.first().click();
}

/** `selector`: what must be large enough to tap. A link inside a sentence need not be. */
async function check(page: Page, name: string, selector = 'button, input, select, a') {
  for (const width of [360, 1366]) {
    await page.setViewportSize({ width, height: 800 });
    // From the top: a field that is half under the bar at the bottom is only a scroll away.
    await page.evaluate(() => window.scrollTo(0, 0));
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
      const { violations } = await new AxeBuilder({ page }).withTags(TAGS).analyze();
      expect
        .soft(
          violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`),
          `${name}, ${width}px ${colorScheme}`,
        )
        .toEqual([]);
      if (SHOTS && colorScheme === 'light') {
        // Messages pile up only because a test is this quick.
        await dismiss(page);
        await page.evaluate(() => window.scrollTo(0, 0));
        await page.screenshot({ path: `${SHOTS}/${name}-${width}.png` });
      }
    }
    const sideways = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    );
    expect.soft(sideways, `${name}, ${width}px scrolls sideways`).toBeLessThanOrEqual(0);
    const small = await page.locator(selector).evaluateAll((all) =>
      all
        .map((el) => {
          // A tick box is tapped by its whole row, and a text input by the box drawn around it.
          const target =
            el.tagName === 'INPUT' ? (el.closest('label') ?? el.parentElement ?? el) : el;
          return { name: el.textContent || el.getAttribute('aria-label') || el.tagName, target };
        })
        .map(({ name: words, target }) => ({ words, box: target.getBoundingClientRect() }))
        .filter(({ box }) => box.width > 0 && (box.height < 47.5 || box.width < 47.5))
        .map(({ words, box }) => `${words} ${box.width}x${box.height}`),
    );
    expect.soft(small, `${name}, ${width}px small targets`).toEqual([]);
  }
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
}

/**
 * The server does it, and the answer never reaches the browser. Not with `route.fetch()`, which puts
 * the cookies of the answer into the browser all the same.
 */
async function loseAnswer(route: Route) {
  const request = route.request();
  const headers = await request.allHeaders();
  const sent = Object.entries(headers).filter(([name]) => !/^(:|content-length|host)/.test(name));
  const res = await fetch(request.url(), {
    method: request.method(),
    headers: Object.fromEntries(sent),
    body: request.postData(),
  });
  expect(res.status).toBe(200);
  await route.abort();
}

/** Signs in for the first time: email code, then a new authenticator. */
async function signIn(browser: Browser, email: string, shots = false, lost = false): Promise<Page> {
  const page = await (await browser.newContext(SHOTS ? { deviceScaleFactor: 2 } : {})).newPage();
  pages.push(page);
  page.on('pageerror', (error) => crashes.push(String(error)));
  await page.goto('/');
  if (shots) await check(page, 'sign-in');
  await page.getByLabel('Email').fill(email);
  await page.getByRole('button', { name: 'Send code' }).click();
  await expect(page.getByLabel('6-digit code')).toBeVisible();
  let otp: string | null = null;
  await expect(async () => {
    otp = await helper<string | null>(`otp?email=${email}`);
    expect(otp).not.toBeNull();
  }).toPass();
  await page.getByLabel('6-digit code').fill(otp ?? '');
  await page.getByRole('button', { name: 'Go on' }).click();
  await page.getByRole('button', { name: 'Show the QR code' }).click();
  await page.getByText('Type it in instead').click();
  const secret = await page.locator('details p').innerText();
  if (shots) await check(page, 'authenticator');
  await page.getByLabel('I have saved the recovery codes').check();
  await page.getByLabel('3. Code from the app').fill(totp(secret.replace(/\s/g, '')));
  if (lost) await page.route('**/api/auth/two-factor/confirm', loseAnswer);
  // The recovery codes are on the screen before it is on, and cannot be passed over.
  await page.getByLabel('I have saved the recovery codes').uncheck();
  await expect(page.getByRole('button', { name: 'Turn it on' })).toBeDisabled();
  await page.getByLabel('I have saved the recovery codes').check();
  await page.getByRole('button', { name: 'Turn it on' }).click();
  if (lost) {
    await expect(page.getByText('your authenticator is on', { exact: false })).toBeVisible();
    await page.getByLabel('6-digit code').fill(totp(secret.replace(/\s/g, ''), 1));
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  }
  await expect(page.getByRole('heading', { name: 'Home', level: 1 })).toBeVisible();
  return page;
}

const dialog = (page: Page) => page.getByRole('dialog');
async function setPrice(page: Page, feature: string, price: string, floor: string, how: string) {
  await page.getByRole('button', { name: `Change ${feature}`, exact: true }).click();
  await dialog(page).getByLabel('Price a month').fill(price);
  await dialog(page).getByLabel('Lowest price').fill(floor);
  await dialog(page).getByLabel('Release').selectOption(how);
  await dialog(page).getByRole('button', { name: 'Save', exact: true }).click();
  await expect(dialog(page)).toBeHidden();
}
async function why(page: Page, button: string, words: string, field = 'Reason') {
  await page.getByRole('button', { name: button }).click();
  await dialog(page).getByLabel(field).fill(words);
  await dialog(page).getByRole('button', { name: button }).click();
  await expect(dialog(page)).toBeHidden();
}

test.describe.configure({ mode: 'serial' });
test.setTimeout(120_000);

// The pages are made by hand, so the report has no picture of them by itself.
const pages: Page[] = [];
const crashes: string[] = [];
// eslint-disable-next-line no-empty-pattern -- Playwright wants the braces
test.afterEach(async ({}, info) => {
  expect.soft(crashes).toEqual([]);
  if (info.status === info.expectedStatus) return;
  for (const page of pages) {
    await info.attach('page', { body: await page.locator('body').ariaSnapshot() });
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/failed-${pages.indexOf(page)}.png` });
  }
});

let boss: Page;
let cafe: { id: string };

test('superadmin: prices, a request, the restaurant page and the team', async ({ browser }) => {
  cafe = await signUp('Test Cafe', 'menu,qr,bar');
  await signUp('Second Kitchen', 'menu');
  const { email } = await helper<{ email: string }>('superadmin?name=Test%20Superadmin');
  boss = await signIn(browser, email, true);
  // The last good backup of this server is 30 hours old.
  await expect(boss.getByText('No good backup for a day')).toBeVisible();
  await check(boss, 'home');

  await boss.goto('/#/prices');
  await setPrice(boss, 'Menu', '500', '300', 'live');
  await setPrice(boss, 'QR ordering', '400', '200', 'live');
  // Live without a price: each restaurant's own is typed in at its approval.
  await setPrice(boss, 'Printing', '', '', 'live');
  await boss.getByRole('button', { name: 'Change Setup', exact: true }).click();
  await dialog(boss).getByLabel('Price, once').fill('5000');
  await dialog(boss).getByLabel('Lowest price').fill('2000');
  await check(boss, 'price-setup');
  await dialog(boss).getByRole('button', { name: 'Save', exact: true }).click();
  await expect(boss.getByText('₹5,000 once, lowest ₹2,000')).toBeVisible();
  const waits = boss.getByText('Waits until a CA or a lawyer has looked at it', { exact: true });
  await expect(waits).toHaveCount(4);
  await check(boss, 'prices');
  await boss.getByRole('button', { name: 'Change Menu', exact: true }).click();
  await dialog(boss).getByLabel('Lowest price').fill('501');
  await expect(dialog(boss).getByRole('button', { name: 'Save', exact: true })).toBeDisabled();
  await check(boss, 'price');
  await boss.keyboard.press('Escape');

  await boss.goto('/#/requests');
  await expect(boss.getByText('Test Cafe', { exact: true })).toBeVisible();
  await check(boss, 'requests');
  await boss.getByRole('link', { name: 'Open Test Cafe' }).click();
  // What is not released yet cannot be given.
  await expect(boss.getByRole('checkbox', { name: 'Bar' })).toBeDisabled();
  await expect(boss.getByText('₹900', { exact: true })).toBeVisible();
  await expect(boss.getByLabel('Setup, once')).toHaveValue('5000');
  await why(boss, 'Ask a question', 'How many tables do you have?', 'Question');
  await expect(boss.getByText('You asked: How many tables do you have?')).toBeVisible();
  await boss.getByLabel('Menu: price a month').fill('450');
  await boss.getByLabel('QR ordering: how it is given').selectOption('trial');
  await boss.getByLabel('QR ordering: days of trial').fill('14');
  await expect(boss.getByText('₹850 a month')).toBeVisible();
  await check(boss, 'request');
  await boss.getByRole('button', { name: 'Approve' }).click();
  await check(boss, 'approve');
  await dialog(boss).getByRole('button', { name: 'Approve' }).click();
  await expect(boss.getByRole('heading', { name: 'Test Cafe', level: 2 })).toBeVisible();
  await check(boss, 'restaurant');

  // A new default price leaves the restaurant's own price alone.
  await boss.goto('/#/prices');
  await setPrice(boss, 'Menu', '700', '300', 'live');
  await boss.goto(`/#/restaurants/${cafe.id}/features`);
  await expect(boss.getByLabel('Menu: price a month')).toHaveValue('450');
  await expect(boss.getByRole('button', { name: 'Save changes' })).toBeDisabled();
  // Menu and QR ordering go together.
  await boss.getByRole('checkbox', { name: 'Menu', exact: true }).uncheck();
  await expect(boss.getByRole('checkbox', { name: 'QR ordering' })).not.toBeChecked();
  await boss.getByRole('checkbox', { name: 'QR ordering' }).check();
  await expect(boss.getByRole('checkbox', { name: 'Menu', exact: true })).toBeChecked();
  await expect(boss.getByLabel('Setup, once')).toHaveValue('5000');
  await boss.getByLabel('Setup, once').fill('4500');
  await boss.getByLabel('Menu: price a month').fill('480');
  await check(boss, 'features');
  await boss.getByRole('button', { name: 'Save changes' }).click();
  await dialog(boss).getByRole('button', { name: 'Save changes' }).click();
  await expect(dialog(boss)).toBeHidden();
  await expect(boss.getByRole('button', { name: 'Save changes' })).toBeDisabled();
  await expect(boss.getByLabel('Menu: price a month')).toHaveValue('480');
  await expect(boss.getByLabel('Setup, once')).toHaveValue('4500');

  await boss.getByRole('tab', { name: 'Overview' }).click();
  await boss.getByLabel('Most messages a month').fill('300');
  await why(boss, 'Change limit', 'Wants messages to go by themselves');
  await expect(boss.getByText('0 of 300 sent this month')).toBeVisible();
  await boss.getByLabel('Most messages a month').scrollIntoViewIfNeeded();
  await check(boss, 'messages-limit');
  await boss.getByRole('tab', { name: 'Private data' }).click();
  await expect(boss.getByText('Front till')).toBeHidden();
  await why(boss, 'View private data', 'Owner asked for help with a till');
  await expect(boss.getByText('Front till')).toBeVisible();
  await expect(boss.getByText('Test Waiter')).toBeVisible();
  await check(boss, 'private');
  await boss.getByRole('button', { name: 'Close private data' }).click();
  await expect(boss.getByText('Front till')).toBeHidden();
  await boss.getByRole('tab', { name: 'History' }).click();
  await expect(boss.getByText('Owner asked for help with a till')).toBeVisible();
  await expect(boss.getByText('₹450 to ₹480 a month. Setup ₹5,000 to ₹4,500')).toBeVisible();
  await check(boss, 'history');

  // A payment, recorded and then corrected. Nothing is changed or lost.
  await boss.getByRole('tab', { name: 'Billing' }).click();
  await expect(boss.getByText('Nothing paid yet')).toBeVisible();
  await check(boss, 'billing-empty');
  await boss.getByRole('button', { name: 'Record payment' }).click();
  await dialog(boss).getByLabel('Amount').fill('400');
  await dialog(boss).getByLabel('UPI reference').fill('4123 4567 8901');
  await check(boss, 'payment');
  await dialog(boss).getByRole('button', { name: 'Save payment' }).click();
  await expect(dialog(boss)).toBeHidden();
  await expect(boss.getByText('₹400, 412345678901')).toBeVisible();
  await boss.getByRole('button', { name: 'Correct 412345678901' }).click();
  await dialog(boss).getByLabel('Amount').fill('480');
  await dialog(boss).getByLabel('Why').fill('Typed the wrong amount');
  await dialog(boss).getByRole('button', { name: 'Save payment' }).click();
  await expect(dialog(boss)).toBeHidden();
  await expect(boss.getByText('Replaced', { exact: true })).toBeVisible();
  await expect(boss.getByText('₹480, 412345678901')).toBeVisible();
  await expect(boss.getByText('Nothing paid yet')).toBeHidden();
  await check(boss, 'billing');

  // Removing a feature shows its unfinished work before it can be saved.
  await boss.getByRole('tab', { name: 'Features and prices' }).click();
  await boss.getByRole('checkbox', { name: 'QR ordering' }).uncheck();
  await boss.getByRole('button', { name: 'Save changes' }).click();
  await expect(dialog(boss).getByRole('list', { name: 'Unfinished work' })).toBeVisible();
  await check(boss, 'remove');
  await dialog(boss).getByRole('button', { name: 'Cancel' }).click();

  await boss.goto('/#/restaurants');
  await boss.getByLabel('Search').fill('nothing like it');
  await expect(boss.getByText('No restaurant matches.')).toBeVisible();
  await boss.getByLabel('Search').fill('');
  await check(boss, 'restaurants');
  await boss.goto('/#/health');
  await expect(boss.getByText('Restaurant database')).toBeVisible();
  await expect(boss.getByText('It is more than a day old.')).toBeVisible();
  await check(boss, 'health');
});

test('what a visitor writes on the public site lands in the panel', async ({ browser }) => {
  // The site sends no scripts, so its forms have to work without any.
  const visitor = await (await browser.newContext({ javaScriptEnabled: false })).newPage();
  const site = 'http://localhost:4176';
  await visitor.goto(`${site}/demo`);
  await visitor.getByLabel('Your name').fill('Asha Rao');
  await visitor.getByLabel('Phone number or email').fill('no');
  await visitor.getByRole('button', { name: 'Ask for a demo' }).click();
  await expect(visitor).toHaveURL(`${site}/demo`);
  await visitor.getByLabel('Phone number or email').fill('+91 98000 00000');
  await visitor.getByLabel('Restaurant and city').fill('Test Dosa, Pune');
  await visitor.getByLabel('When suits you?').fill('Any morning.\nBefore 11 is best.');
  await visitor.getByRole('button', { name: 'Ask for a demo' }).click();
  await expect(visitor.getByRole('heading', { name: 'We have your message' })).toBeVisible();

  const plain = await (await browser.newContext()).newPage();
  for (const page of ['contact', 'demo', 'pricing', 'help', 'message-sent', 'message-not-sent']) {
    await plain.goto(`${site}/${page}`);
    await check(plain, `site-${page}`, 'main :is(button, input:not([type=hidden]))');
  }

  await boss.goto('/#/');
  await expect(boss.getByText('1 new message')).toBeVisible();
  await boss.getByRole('link', { name: 'Open: messages' }).click();
  await expect(boss.getByText('Before 11 is best.')).toBeVisible();
  await expect(boss.getByRole('link', { name: '+91 98000 00000' })).toHaveAttribute(
    'href',
    'tel:+919800000000',
  );
  await check(boss, 'messages');
  await boss.getByRole('button', { name: 'Answered' }).click();
  await expect(boss.getByRole('button', { name: 'Answered' })).toBeHidden();
  await boss.getByRole('button', { name: 'Delete' }).click();
  await dialog(boss).getByRole('button', { name: 'Delete' }).click();
  await expect(boss.getByText('No messages')).toBeVisible();
});

async function addMember(browser: Browser, name: string, set: (page: Page) => Promise<void>) {
  await boss.goto('/#/team');
  await boss.getByRole('button', { name: 'Add member' }).click();
  const email = `${name.toLowerCase().replace(/\W/g, '-')}@example.com`;
  await dialog(boss).getByLabel('Name').fill(name);
  await dialog(boss).getByLabel('Email').fill(email);
  await dialog(boss).getByRole('button', { name: 'Add member' }).click();
  await expect(boss.getByRole('heading', { name, level: 2 })).toBeVisible();
  await boss.getByRole('checkbox', { name: 'Test Cafe' }).check();
  await set(boss);
  await boss.getByRole('button', { name: 'Save member' }).click();
  await expect(boss.getByRole('button', { name: 'Add member' })).toBeVisible();
  return signIn(browser, email);
}

test('an admin with rights approves at set prices and no more', async ({ browser }) => {
  const clerk = await addMember(browser, 'Test Admin', async (page) => {
    await page.getByRole('switch', { name: 'Approve signups at set prices' }).check();
    await page.getByLabel('Longest trial in days').fill('7');
    await page.getByRole('switch', { name: 'Record payments' }).check();
    await check(page, 'member');
  });
  await check(boss, 'team');
  await clerk.goto(`/#/restaurants/${cafe.id}/billing`);
  await clerk.getByRole('button', { name: 'Record payment' }).click();
  await dialog(clerk).getByLabel('Amount').fill('480');
  await dialog(clerk).getByLabel('UPI reference').fill('MADEUP0002');
  await dialog(clerk).getByRole('button', { name: 'Save payment' }).click();
  await expect(dialog(clerk)).toBeHidden();
  await expect(clerk.getByText('₹480, MADEUP0002')).toBeVisible();
  await expect(clerk.getByRole('link', { name: 'Team' })).toBeHidden();
  await expect(clerk.getByText('Legal pages and business details')).toBeHidden();
  await clerk.goto('/#/site/privacy');
  await expect(clerk.getByRole('heading', { name: 'Not found', level: 1 })).toBeVisible();
  await clerk.goto('/#/team');
  await expect(clerk.getByRole('heading', { name: 'Not found', level: 1 })).toBeVisible();
  await clerk.goto('/#/prices');
  await expect(clerk.getByText('₹700 a month, lowest ₹300')).toBeVisible();
  await expect(clerk.getByRole('button', { name: /^Change/ })).toHaveCount(0);

  await clerk.goto('/#/requests');
  await clerk.getByRole('link', { name: 'Open Second Kitchen' }).click();
  await expect(clerk.getByLabel('Menu: price a month')).not.toBeEditable();
  await expect(clerk.getByLabel('Setup, once')).not.toBeEditable();
  await clerk.getByLabel('Menu: how it is given').selectOption('trial');
  await clerk.getByLabel('Menu: days of trial').fill('8');
  await expect(clerk.getByText('Enter 1 to 7 days')).toBeVisible();
  await expect(clerk.getByRole('button', { name: 'Approve' })).toBeDisabled();
  await clerk.getByLabel('Menu: days of trial').fill('7');
  await clerk.getByRole('button', { name: 'Approve' }).click();
  await dialog(clerk).getByRole('button', { name: 'Approve' }).click();
  await expect(clerk.getByRole('heading', { name: 'Second Kitchen', level: 2 })).toBeVisible();
  await check(clerk, 'admin-restaurant');
});

test('an admin without rights only looks and recommends; a superadmin decides', async ({
  browser,
}) => {
  const looker = await addMember(browser, 'Test Helper', async () => {});
  await expect(looker.getByRole('link', { name: 'Requests' })).toBeHidden();
  await looker.goto('/#/restaurants');
  // Only the restaurant given to them.
  await expect(looker.getByRole('link', { name: 'Test Cafe' })).toBeVisible();
  await expect(looker.getByText('Second Kitchen')).toBeHidden();
  await looker.getByRole('link', { name: 'Test Cafe' }).click();
  await expect(looker.getByRole('tab', { name: 'Features and prices' })).toBeHidden();
  await expect(looker.getByRole('button', { name: 'Suspend restaurant' })).toBeHidden();
  await why(looker, 'Recommend to suspend', 'No answer to three calls');
  // They see what was paid, and cannot add to it.
  await looker.getByRole('tab', { name: 'Billing' }).click();
  await expect(looker.getByText('₹480, MADEUP0002')).toBeVisible();
  await expect(looker.getByRole('button', { name: 'Record payment' })).toHaveCount(0);
  await expect(looker.getByRole('button', { name: /^Correct/ })).toHaveCount(0);
  await check(looker, 'billing-looker');

  await boss.goto('/#/');
  await boss.reload();
  await expect(boss.getByText(/recommends to suspend it: No answer/)).toBeVisible();
  await check(boss, 'home-busy');
  await boss.goto(`/#/restaurants/${cafe.id}`);
  await why(boss, 'Suspend restaurant', 'Asked for by its owner');
  await expect(boss.getByText('Suspended', { exact: true }).first()).toBeVisible();
  await why(boss, 'Open again', 'The owner called back');
  await expect(boss.getByRole('button', { name: 'Suspend restaurant' })).toBeVisible();

  // Ordering in the app, for one restaurant and for all. Someone who may not decide only sees it.
  await boss.getByRole('button', { name: 'Turn off ordering in the app' }).click();
  await dialog(boss).getByLabel('Reason').fill('Orders arrive twice');
  await check(boss, 'ordering-why');
  await dialog(boss).getByRole('button', { name: 'Turn off' }).click();
  await expect(boss.getByText('Orders arrive twice. By Test Superadmin')).toBeVisible();
  await check(boss, 'ordering-off');
  await boss.goto('/#/');
  await boss.reload();
  await expect(boss.getByText('Ordering in the app is off for Test Cafe')).toBeVisible();
  await boss.getByRole('button', { name: 'Turn off for everyone' }).click();
  await dialog(boss).getByLabel('Reason').fill('A fault everywhere');
  await dialog(boss).getByRole('button', { name: 'Turn off' }).click();
  await expect(boss.getByText('Ordering in the app is off', { exact: true }).first()).toBeVisible();
  await check(boss, 'home-ordering-off');
  await looker.goto('/#/');
  await looker.reload();
  await expect(looker.getByText('Ordering in the app is off for everyone')).toBeVisible();
  await expect(looker.getByRole('button', { name: /^Turn o/ })).toHaveCount(0);
  await looker.getByRole('link', { name: 'Open: Test Cafe' }).click();
  await expect(looker.getByText(/^Off for every restaurant since/)).toBeVisible();
  await expect(looker.getByText(/^Off here since/)).toBeVisible();
  await expect(looker.getByRole('button', { name: /^Turn o/ })).toHaveCount(0);
  await check(looker, 'ordering-off-looker');
  await boss.getByRole('button', { name: 'Turn on for everyone' }).click();
  await dialog(boss).getByLabel('Reason').fill('The fault is mended');
  await dialog(boss).getByRole('button', { name: 'Turn on' }).click();
  await expect(boss.getByText('Ordering in the app is on', { exact: true }).first()).toBeVisible();
  await expect(boss.getByText('Ordering in the app is off for Test Cafe')).toBeVisible();
  await boss.goto(`/#/restaurants/${cafe.id}`);
  await boss.getByRole('button', { name: 'Turn on again' }).click();
  await dialog(boss).getByLabel('Reason').fill('The fault is mended');
  await dialog(boss).getByRole('button', { name: 'Turn on' }).click();
  await expect(boss.getByRole('button', { name: 'Turn off ordering in the app' })).toBeVisible();
  await boss.getByRole('tab', { name: 'History' }).click();
  await expect(boss.getByText('Turned off ordering in the app')).toBeVisible();
  await expect(boss.getByText('Turned on ordering in the app again')).toBeVisible();

  // Someone taken off the team is out at the next tap.
  await boss.goto('/#/team');
  await boss.getByRole('link', { name: 'Open Test Helper' }).click();
  await boss.getByRole('switch', { name: 'On the team' }).uncheck();
  await boss.getByRole('button', { name: 'Save member' }).click();
  await expect(boss.getByText('Left the team')).toBeVisible();
  await looker.reload();
  await expect(looker.getByRole('heading', { name: 'Test Cafe', level: 2 })).toBeHidden();
  await expect(
    looker.getByText('You are not allowed to do this.').or(looker.getByLabel('Email')).first(),
  ).toBeVisible();
});

test('superadmin: writes a site page, publishes it and brings an old version back', async () => {
  await boss.goto('/#/');
  await boss.getByRole('link', { name: 'Edit: legal pages' }).click();
  await expect(boss.getByRole('heading', { name: 'Site pages', level: 1 })).toBeVisible();
  await boss.goto('/#/site/privacy');
  const publish = boss.getByRole('button', { name: 'Publish', exact: true });
  await expect(publish).toBeDisabled();
  const write = async (text: string, again = false) => {
    for (const width of [1366, 360]) {
      await boss.setViewportSize({ width, height: 800 });
      if (width === 360) await boss.getByRole('tab', { name: 'Edit' }).click();
      await boss.getByRole('textbox').fill(text);
    }
    await boss.setViewportSize({ width: 1366, height: 800 });
    await publish.click();
    if (again) await dialog(boss).getByLabel('What kind of change is it?').selectOption('no');
    await dialog(boss).getByRole('button', { name: 'Publish now' }).click();
    await expect(dialog(boss)).toBeHidden();
    await expect(publish).toBeDisabled();
  };
  await write('## Where data is kept\nMade-up words for a test.\n\n- see it\n- delete it');
  await write('## Where data is kept\nOther made-up words. <script>alert(1)</script>', true);
  await boss.getByRole('textbox').fill('## Not published yet\nWrite to help@example.test');
  await expect(boss.getByText('Unpublished changes')).toBeVisible();
  // Another page and back: what was typed is still there.
  await boss.goto('/#/site/refunds');
  await expect(boss.getByText('Nothing has been published yet.')).toBeVisible();
  await boss.goto('/#/site/privacy');
  await expect(boss.getByRole('textbox')).toHaveValue(/Not published yet/);
  await check(boss, 'site');
  await boss.setViewportSize({ width: 360, height: 800 });
  await boss.getByRole('tab', { name: 'Preview' }).click();
  await check(boss, 'site-preview');
  await boss.setViewportSize({ width: 360, height: 800 });
  await boss.getByRole('tab', { name: 'History' }).click();
  await check(boss, 'site-history');
  await dismiss(boss);
  await boss.getByRole('button', { name: /^Publish again/ }).click();
  await check(boss, 'site-confirm');
  await dialog(boss).getByLabel('What kind of change is it?').selectOption('no');
  await dialog(boss).getByRole('button', { name: 'Publish now' }).click();
  await expect(dialog(boss)).toBeHidden();
  await expect(boss.getByRole('button', { name: /^View version/ })).toHaveCount(3);
  const shown = await (await boss.request.get('/api/site/privacy')).text();
  expect(shown).toContain('delete it');
  expect(shown).not.toContain('Not published yet');
  await boss.setViewportSize({ width: 1366, height: 800 });
});

test('a draft never replaces a version its writer was not told about', async () => {
  await boss.goto('/#/site/terms');
  await boss.getByRole('textbox').fill('Made-up words of the first writer');
  await boss.goto('/#/site/refunds');
  // Someone else publishes while the draft waits.
  const other = await boss.request.post('/api/admin/site/terms', {
    headers: { origin: new URL(boss.url()).origin, 'x-record-id': randomUUID() },
    data: { body: 'Made-up words of the second writer', seen: 0 },
  });
  expect(other.status()).toBe(200);
  await boss.goto('/#/site/terms');
  const warning = boss.getByRole('alert').filter({ hasText: 'after you started writing' });
  await expect(warning).toBeVisible();
  await check(boss, 'site-overtaken');
  await boss.getByRole('button', { name: 'Publish', exact: true }).click();
  await expect(dialog(boss).getByText(/after you started writing/)).toBeVisible();
  await dialog(boss).getByRole('button', { name: 'Keep editing' }).click();
  await boss.getByRole('button', { name: 'Discard mine' }).click();
  await expect(warning).toBeHidden();
  await expect(boss.getByRole('textbox')).toHaveValue('Made-up words of the second writer');
});

test('a lost answer while the authenticator is turned on keeps nobody out', async ({ browser }) => {
  const { email } = await helper<{ email: string }>('superadmin?name=Second%20Superadmin');
  const page = await signIn(browser, email, false, true);
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Home', level: 1 })).toBeVisible();
});

test('stopping a feature shows on the home page, and signing out ends it', async () => {
  await boss.goto('/#/prices');
  await boss.getByRole('button', { name: 'Change QR ordering' }).click();
  await boss.getByRole('button', { name: 'Stop for everyone' }).click();
  const inner = boss.getByRole('dialog', { name: 'Stop for everyone' });
  await inner.getByLabel('Reason').fill('Orders arrive twice');
  await inner.getByRole('button', { name: 'Stop for everyone' }).click();
  await expect(boss.getByText('Stopped', { exact: true })).toBeVisible();
  await boss.goto('/#/');
  await expect(boss.getByText('QR ordering is stopped for everyone')).toBeVisible();
  await boss.getByRole('button', { name: 'Sign out' }).click();
  await expect(boss.getByLabel('Email')).toBeVisible();
  await boss.reload();
  await expect(boss.getByLabel('Email')).toBeVisible();
});
