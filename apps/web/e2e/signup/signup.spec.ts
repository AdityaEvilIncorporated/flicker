import { createHmac } from 'node:crypto';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Browser, type Page } from '@playwright/test';

const HELPER = 'http://127.0.0.1:3002';
const WEB = 'http://localhost:4173';
const ADMIN = 'http://localhost:4175';
const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];
/** Set to a folder to keep pictures of the pages. */
const SHOTS = process.env['SHOTS'];

async function helper<T>(path: string): Promise<T> {
  const res = await fetch(`${HELPER}/${path}`);
  if (!res.ok) throw new Error(`${path}: ${res.status}`);
  return (await res.json()) as T;
}

/** What an authenticator app shows (RFC 6238). */
function totp(secret: string): string {
  const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const bits = [...secret].map((l) => letters.indexOf(l).toString(2).padStart(5, '0')).join('');
  const key = Buffer.from((bits.match(/.{8}/g) ?? []).map((byte) => parseInt(byte, 2)));
  const step = Buffer.alloc(8);
  step.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000)));
  const hash = createHmac('sha1', key).update(step).digest();
  const at = (hash.at(-1) ?? 0) & 15;
  return String((hash.readUInt32BE(at) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

const crashes: string[] = [];

async function open(browser: Browser, base: string): Promise<Page> {
  const context = await browser.newContext({
    baseURL: base,
    viewport: { width: 390, height: 844 },
    ...(SHOTS ? { deviceScaleFactor: 2 } : {}),
  });
  const page = await context.newPage();
  page.on('pageerror', (error) => crashes.push(String(error)));
  return page;
}

async function code(page: Page, email: string) {
  let otp: string | null = null;
  await expect(async () => {
    otp = await helper<string | null>(`otp?email=${email}`);
    expect(otp).not.toBeNull();
  }).toPass();
  await page.getByLabel('6-digit code').fill(otp ?? '');
}

/** No accessibility faults and nothing sideways, on a small phone, light and dark. */
async function check(page: Page, name: string) {
  for (const colorScheme of ['dark', 'light'] as const) {
    await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
    const { violations } = await new AxeBuilder({ page }).withTags(TAGS).analyze();
    expect
      .soft(
        violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`),
        `${name} ${colorScheme}`,
      )
      .toEqual([]);
  }
  await page.setViewportSize({ width: 360, height: 800 });
  const sideways = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  expect.soft(sideways, `${name} scrolls sideways`).toBeLessThanOrEqual(0);
  await page.setViewportSize({ width: 390, height: 844 });
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
}

async function adminSignIn(browser: Browser): Promise<Page> {
  const { email } = await helper<{ email: string }>('superadmin?name=Test%20Admin');
  const page = await open(browser, ADMIN);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/');
  await page.getByLabel('Email').fill(email);
  await page.getByRole('button', { name: 'Send code' }).click();
  await code(page, email);
  await page.getByRole('button', { name: 'Go on' }).click();
  await page.getByRole('button', { name: 'Show the QR code' }).click();
  await page.getByText('Type it in instead').click();
  const secret = await page.locator('details p').innerText();
  await page.getByLabel('I have saved the recovery codes').check();
  await page.getByLabel('3. Code from the app').fill(totp(secret.replace(/\s/g, '')));
  await page.getByRole('button', { name: 'Turn it on' }).click();
  await expect(page.getByRole('heading', { name: 'Home', level: 1 })).toBeVisible();
  return page;
}

test('an owner asks, an admin asks back and approves, and the owner sets up', async ({
  browser,
}) => {
  test.setTimeout(120_000);
  await helper('legal');
  const email = `owner-${Date.now()}@example.com`;
  const owner = await open(browser, WEB);
  await owner.goto('/#signup');
  await owner.getByLabel('Email address').fill(email);
  await check(owner, '1-account');
  await owner.getByRole('button', { name: 'Send code' }).click();
  await code(owner, email);
  await check(owner, '2-code');
  // The code is accepted and the load after it is lost: say so, and offer another try.
  await owner.route('**/api/signup', (route) => route.abort());
  await owner.getByRole('button', { name: 'Continue' }).click();
  await expect(owner.getByText('Could not load')).toBeVisible();
  await owner.unroute('**/api/signup');
  await owner.getByRole('button', { name: 'Try again' }).click();

  // The first step again: signed in already, so no code is sent, and on from there.
  await owner.getByRole('button', { name: 'Back' }).click();
  await expect(owner.getByText(`You are signed in as ${email}.`)).toBeVisible();
  await owner.getByRole('button', { name: 'Continue' }).click();
  await owner.getByRole('radio', { name: /QR orders at reception/ }).check();
  await check(owner, '3-kind');
  await owner.getByRole('button', { name: 'Continue' }).click();
  // Menu goes with QR ordering, and comes back with it.
  await owner.getByRole('checkbox', { name: 'Menu', exact: true }).uncheck();
  await expect(owner.getByRole('checkbox', { name: 'QR ordering' })).not.toBeChecked();
  await owner.getByRole('checkbox', { name: 'QR ordering' }).check();
  await expect(owner.getByRole('checkbox', { name: 'Menu', exact: true })).toBeChecked();
  // No price is promised: it is set for this restaurant at the approval.
  await expect(owner.getByText(/We set a price for your restaurant/)).toBeVisible();
  await expect(owner.getByText('₹')).toHaveCount(0);
  await check(owner, '4-features');
  await owner.getByRole('checkbox', { name: 'Tables', exact: true }).check();
  await owner.getByRole('button', { name: 'Continue' }).click();

  await owner.getByLabel('Restaurant name').fill('Sample Kitchen');
  await owner.getByLabel('City').fill('Pune');
  await owner.getByLabel('Your name').fill('Test Owner');
  await check(owner, '5-details');
  // Back by the arrow and by the browser, forward again, and a reload: all of it stays.
  await owner.getByRole('button', { name: 'Back' }).click();
  await expect(owner.getByRole('checkbox', { name: 'Tables', exact: true })).toBeChecked();
  await owner.goBack();
  await expect(owner.getByRole('radio', { name: /QR orders at reception/ })).toBeChecked();
  await owner.goForward();
  await owner.goForward();
  await expect(owner.getByLabel('City')).toHaveValue('Pune');
  await owner.reload();
  await expect(owner.getByLabel('Restaurant name')).toHaveValue('Sample Kitchen');
  await owner.getByRole('button', { name: 'Continue' }).click();

  await owner.getByLabel('Legal name').fill('Sample Foods');
  await owner.getByLabel('Address of the restaurant').fill('1 Sample Road\nPune 411001');
  // Both numbers may stay empty. One that is too short is said beside it, and nothing is sent.
  await owner.getByLabel('GSTIN').fill('27ABCDE1234F1Z');
  await owner.getByLabel('FSSAI number').fill('1000000000001');
  await owner.getByRole('checkbox', { name: /I agree/ }).check();
  await owner.getByRole('button', { name: 'Send request' }).click();
  await expect(owner.getByText('A GSTIN has 15 letters and numbers.')).toBeVisible();
  await expect(owner.getByText('An FSSAI number has 14 digits.')).toBeVisible();
  await check(owner, '5b-legal-wrong');
  await owner.getByLabel('GSTIN').fill('27 abcde 1234 f1z0');
  await owner.getByLabel('FSSAI number').fill('1000 0000 000001');
  await check(owner, '5b-legal');
  let sent = 0;
  owner.on('request', (r) => {
    if (r.url().endsWith('/api/signup/request')) sent += 1;
  });
  await owner.getByRole('button', { name: 'Send request' }).click();
  await expect(owner.getByRole('heading', { name: 'We have your request' })).toBeVisible();
  // Going back does not open the form again, or send it.
  await owner.goBack();
  await expect(owner.getByRole('heading', { name: 'We have your request' })).toBeVisible();
  expect(sent).toBe(1);
  await expect(owner.getByText('1 Sample Road, Pune 411001')).toBeVisible();
  await expect(owner.getByText('27ABCDE1234F1Z0')).toBeVisible();
  await check(owner, '6-waiting');
  // Put right while the request waits.
  await owner.getByRole('button', { name: 'Change' }).click();
  await owner.getByLabel('GSTIN').fill('');
  await owner.getByRole('button', { name: 'Save' }).click();
  await expect(owner.getByText('No GST number')).toBeVisible();
  // A check the owner asks for that fails says so, and keeps the screen.
  await owner.route('**/api/signup', (route) => route.abort());
  await owner.getByRole('button', { name: 'Check for an answer' }).click();
  await expect(owner.getByRole('alert')).toBeVisible();
  await expect(owner.getByRole('heading', { name: 'We have your request' })).toBeVisible();
  await owner.unroute('**/api/signup');
  await owner.getByRole('button', { name: 'Check for an answer' }).click();
  await expect(owner.getByRole('alert')).toBeHidden();

  // Until the approval there is only the request, whatever address is opened.
  await expect(owner.getByText(/you read the agreement/i)).toBeVisible();
  await owner.goto('/#/d/menu/items');
  await owner.reload();
  await expect(owner.getByRole('heading', { name: 'We have your request' })).toBeVisible();

  const admin = await adminSignIn(browser);
  await admin.getByRole('link', { name: 'Requests' }).first().click();
  await admin.getByRole('link', { name: 'Open Sample Kitchen' }).click();
  await expect(admin.getByText('Sample Foods')).toBeVisible();
  await expect(admin.getByText('Not registered')).toBeVisible();
  if (SHOTS) await admin.screenshot({ path: `${SHOTS}/11-admin-request.png`, fullPage: true });
  await admin.getByRole('button', { name: 'Ask a question' }).click();
  await admin.getByRole('dialog').getByRole('textbox').fill('How many tables do you have?');
  await admin
    .getByRole('dialog')
    .getByRole('button', { name: /Send|Ask/ })
    .click();
  await expect(admin.getByRole('dialog')).toBeHidden();

  await owner.getByRole('button', { name: 'Check for an answer' }).click();
  await expect(owner.getByRole('heading', { name: 'We have a question' })).toBeVisible();
  await owner.getByLabel('Your answer').fill('Eight tables.');
  await check(owner, '7-question');
  await owner.getByRole('button', { name: 'Send answer' }).click();
  await expect(owner.getByRole('heading', { name: 'We have your request' })).toBeVisible();

  await admin.reload();
  await expect(admin.getByText('Eight tables.')).toBeVisible();
  await expect(admin.getByText('Price missing: Menu, Tables, QR ordering, Setup')).toBeVisible();
  await expect(admin.getByRole('button', { name: /^Approve/ })).toBeDisabled();
  for (const name of ['Menu', 'Tables', 'QR ordering']) {
    await admin.getByLabel(`${name}: price a month`).fill('499');
  }
  await admin.getByLabel('QR ordering: how it is given').selectOption('trial');
  await admin.getByLabel('QR ordering: days of trial').fill('14');
  await admin.getByLabel('Setup, once').fill('5000');
  // The agreement: what the owner gave is there already, and the team adds the rest.
  await expect(admin.getByLabel('Legal name')).toHaveValue('Sample Foods');
  await expect(admin.getByLabel('Who agrees for the restaurant')).toHaveValue('Test Owner');
  await admin
    .getByLabel('Agreed with this restaurant only')
    .fill('We bring the printer on the first day.');
  if (SHOTS) await admin.screenshot({ path: `${SHOTS}/11b-admin-agreement.png`, fullPage: true });
  await admin.getByRole('button', { name: /^Approve/ }).click();
  const dialog = admin.getByRole('dialog');
  if (await dialog.isVisible()) await dialog.getByRole('button', { name: /^Approve/ }).click();

  // Also from the plain address, and without another code.
  await owner.goto('/#/');
  await owner.reload();
  await expect(owner.getByRole('heading', { name: 'Approved' })).toBeVisible();
  await check(owner, '8-approved');
  // First the features and the total, never the price of one, and a yes to them.
  await expect(owner.getByRole('heading', { name: 'Sample Kitchen Bundle' })).toBeVisible();
  await expect(owner.getByText('₹998', { exact: true })).toBeVisible();
  await expect(owner.getByText('₹5,000', { exact: true })).toBeVisible();
  await expect(owner.getByText(/₹1,497 a month if you keep QR ordering/)).toBeVisible();
  await expect(owner.getByText('₹499')).toHaveCount(0);
  await expect(owner.getByText('We bring the printer on the first day.')).toBeVisible();
  await expect(owner.getByText('Sample Foods', { exact: true })).toBeVisible();
  const agree = owner.getByRole('button', { name: 'Agree and set up' });
  await expect(agree).toBeDisabled();
  // The words open beside the page, so that nothing is lost.
  const opened = owner.waitForEvent('popup');
  await owner.getByRole('link', { name: 'terms of service' }).click();
  const words = await opened;
  await expect(words.getByText('Placeholder terms text for tests.')).toBeVisible();
  await words.close();
  // Not agreed yet: the team sees that too.
  await admin.goto('/#/restaurants');
  await admin.getByRole('link', { name: /Sample Kitchen/ }).click();
  await admin.getByRole('tab', { name: 'Agreement' }).click();
  await expect(admin.getByText('Not agreed yet')).toBeVisible();
  await admin.getByRole('tab', { name: 'Billing' }).click();
  await expect(admin.getByText('Nothing due')).toBeVisible();

  // The price changes while the owner reads: they are told, and have to tick again.
  const setMenu = async (price: string) => {
    await admin.getByRole('tab', { name: 'Features and prices' }).click();
    await admin.getByLabel(/^Menu: .*(price|month)/i).fill(price);
    await admin.getByRole('button', { name: 'Save changes' }).click();
    const confirm = admin.getByRole('dialog');
    if (await confirm.isVisible()) {
      await confirm.getByRole('button', { name: /Save/ }).click();
    }
    await expect(admin.getByText('Saved', { exact: true })).toBeVisible();
  };
  await owner.getByRole('checkbox', { name: /I agree/ }).check();
  await setMenu('599');
  await agree.click();
  await expect(owner.getByText(/This has just changed/)).toBeVisible();
  await expect(owner.getByText('₹1,098', { exact: true })).toBeVisible();
  await expect(agree).toBeDisabled();
  await owner.getByRole('checkbox', { name: /I agree/ }).check();
  await check(owner, '8-approved-agree');
  await agree.click();
  await expect(owner.getByRole('heading', { name: 'Set up' })).toBeVisible();
  await check(owner, '9-setup');
  await owner.getByRole('link', { name: /Answer a few questions/ }).click();
  // Menu's own question. The answer is saved when the owner leaves the field.
  const number = owner.getByLabel(/^Which WhatsApp number should orders go to/);
  await number.fill('98765 43210');
  const saved = owner.waitForResponse((r) => r.url().endsWith('/api/settings/menu'));
  await number.blur();
  expect((await saved).status()).toBe(200);
  await check(owner, '9b-questions');
  const chosen = owner.waitForResponse((r) => r.url().endsWith('/api/settings/qr'));
  await owner.getByLabel(/Who should accept/).selectOption({ label: 'Manager only' });
  expect((await chosen).status()).toBe(200);
  await owner.reload();
  await expect(number).toHaveValue('98765 43210');
  await owner.getByRole('button', { name: 'Done' }).click();
  await expect(owner.getByText('1 of 7 done')).toBeVisible();
  await owner.getByRole('link', { name: 'Back' }).click();
  await expect(owner.getByRole('link', { name: /Finish setting up/ })).toBeVisible();
  await expect(owner.getByText('Add your legal details')).toBeHidden();
  await check(owner, '10-home');

  await owner.getByRole('link', { name: 'Your plan' }).click();
  await expect(owner.getByText(/^Trial until/)).toBeVisible();
  await expect(owner.getByText('₹1,597 a month')).toBeVisible();
  await check(owner, '10b-plan');
  await owner.getByRole('link', { name: 'Back' }).click();
  // It was opened from Home, so back is Home.
  await owner.getByRole('link', { name: /Finish setting up/ }).click();
  await expect(owner.getByText('1 of 7 done')).toBeVisible();
  await check(owner, '10c-setup');
  // Nobody is there yet, so the first person is the owner.
  await owner.goto('/#/settings/staff');
  await owner.getByRole('button', { name: 'Add yourself' }).click();
  await expect(owner.getByRole('dialog').getByLabel('Role')).toHaveValue('owner');
  await owner.getByRole('dialog').getByRole('button', { name: 'Close' }).click();

  // Later, in the settings.
  await owner.goto('/#/settings');
  await owner.getByRole('link', { name: /Legal details/ }).click();
  await expect(owner.getByLabel('Legal name')).toHaveValue('Sample Foods');
  await owner.getByLabel('Legal name').fill('Sample Foods and Sons');
  await check(owner, '12-settings-legal');
  await owner.getByRole('button', { name: 'Save' }).click();
  await expect(owner.getByText('Saved', { exact: true })).toBeVisible();
  await owner.reload();
  await expect(owner.getByLabel('Legal name')).toHaveValue('Sample Foods and Sons');
  await admin.reload();
  await admin.getByRole('tab', { name: 'Overview' }).click();
  await expect(admin.getByText('Sample Foods and Sons')).toBeVisible();

  // A new price is asked for on Home. The old one stays in the list, with its own words.
  await setMenu('699');
  await owner.goto('/#/');
  await owner.reload();
  // It comes first, and can wait.
  await expect(owner.getByRole('heading', { name: 'Agree to your new price' })).toBeVisible();
  await check(owner, '13-ask-new-price');
  await owner.getByRole('button', { name: 'Not now' }).click();
  await expect(owner.getByText('Everything goes on working until you answer.')).toBeVisible();
  await check(owner, '14-home-new-price');
  // The setup is paid with the first month, and never asked for again.
  await admin.getByRole('tab', { name: 'Billing' }).click();
  await admin.getByRole('button', { name: 'Record payment' }).click();
  await expect(admin.getByLabel('Amount')).toHaveValue('6098');
  await expect(admin.getByLabel('Of this, for the setup')).toHaveValue('5000');
  await admin.getByLabel('UPI reference').fill('UTR12345');
  if (SHOTS) await admin.screenshot({ path: `${SHOTS}/14a-admin-payment.png` });
  await admin.getByRole('button', { name: 'Save payment' }).click();
  await expect(admin.getByText(/^₹5,000, paid /)).toBeVisible();
  // Paid and not begun: the team starts the setup, and the owner is told.
  await admin.getByRole('button', { name: 'Start setup' }).click();
  const starting = admin.getByRole('dialog', { name: 'Start the setup?' });
  await expect(starting.getByText(/The owner gets an email/)).toBeVisible();
  if (SHOTS) await admin.screenshot({ path: `${SHOTS}/13b-admin-start-setup.png` });
  await starting.getByRole('button', { name: 'Start setup' }).click();
  await expect(starting).toBeHidden();
  await expect(admin.getByText('Setup started', { exact: true }).first()).toBeVisible();
  await expect(admin.getByRole('button', { name: 'Start setup' })).toHaveCount(0);
  // Until the yes, the plan and the team's page show the old price as the one that counts.
  await owner.goto('/#/settings/plan');
  const line = (name: string) =>
    owner.locator('dl > div').filter({ has: owner.getByText(name, { exact: true }) });
  await expect(line('Now')).toContainText('₹1,098 a month');
  await expect(line('Once you agree')).toContainText('₹1,198 a month');
  await expect(line('Setup, once')).toContainText('₹5,000, paid');
  await check(owner, '14b-plan-new-price');
  await admin.getByRole('tab', { name: 'Billing' }).click();
  // By its name: the plan editor beside it shows the same sum until it has closed.
  const waits = admin
    .locator('dl > div')
    .filter({ has: admin.getByText('Not agreed yet', { exact: true }) });
  await expect(waits).toContainText('₹1,198 a month');
  await admin.getByRole('button', { name: 'Record payment' }).click();
  await expect(admin.getByLabel('Amount')).toHaveValue('1098');
  if (SHOTS) await admin.screenshot({ path: `${SHOTS}/14c-admin-billing.png` });
  await admin.getByRole('button', { name: 'Cancel' }).click();
  await owner.goto('/#/');
  await owner.getByRole('link', { name: /Agree to your new price/ }).click();
  await expect(owner.getByText('₹1,098 a month')).toBeVisible();
  await expect(owner.getByText('₹1,198 a month')).toBeVisible();
  await expect(owner.getByText('₹5,000, paid')).toBeVisible();
  await owner.getByRole('checkbox', { name: /I agree/ }).check();
  await check(owner, '15-new-price');
  await owner.getByRole('button', { name: 'Agree', exact: true }).click();
  const agreed = owner.getByRole('list', { name: 'Agreed' });
  await expect(agreed.getByRole('listitem')).toHaveCount(3);
  await check(owner, '16-agreement');
  await agreed.getByRole('link', { name: /₹1,098 a month/ }).click();
  await expect(owner.getByText(email).first()).toBeVisible();
  // The details of that day, not the ones changed since.
  await expect(owner.getByText('Sample Foods', { exact: true })).toBeVisible();
  await check(owner, '17-entry');
  const saving = owner.waitForEvent('download');
  await owner.getByRole('button', { name: 'Download' }).click();
  expect((await saving).suggestedFilename()).toMatch(/^agreement-.*\.txt$/);
  await owner.getByRole('button', { name: 'Send to my email' }).click();
  await expect(owner.getByText('Sent to your email')).toBeVisible();
  await owner.getByRole('link', { name: /Terms of service/ }).click();
  await expect(owner.getByText(/^Version 1, published on/)).toBeVisible();
  await check(owner, '18-text');
  await owner.getByRole('link', { name: 'Back' }).click();
  await expect(owner.getByRole('heading', { name: '₹1,098 a month' })).toBeVisible();
  await admin.reload();
  await admin.getByRole('tab', { name: 'Agreement' }).click();
  await expect(
    admin.getByRole('listitem').filter({ hasText: '₹1,198 a month' }).filter({ hasText: email }),
  ).toBeVisible();
  await expect(admin.getByText(/not agreed yet/i)).toHaveCount(0);
  if (SHOTS) await admin.screenshot({ path: `${SHOTS}/19-admin-agreement.png`, fullPage: true });

  // New terms: the team says from when and what changes, and the owner is asked the next time.
  await admin.goto('/#/site/terms');
  await admin.getByRole('textbox').first().fill('Changed terms for tests.');
  await admin.getByRole('button', { name: 'Publish', exact: true }).click();
  const publish = admin.getByRole('dialog').getByRole('button', { name: 'Publish now' });
  await expect(publish).toBeDisabled();
  await admin.getByLabel('What kind of change is it?').selectOption('yes');
  await expect(publish).toBeDisabled();
  await admin.getByLabel('What changes, in plain words').fill('Prices may change once a year.');
  if (SHOTS) await admin.screenshot({ path: `${SHOTS}/20-admin-new-terms.png` });
  await publish.click();
  await expect(admin.getByText('Not agreed yet')).toBeVisible();
  await expect(admin.getByRole('link', { name: 'Sample Kitchen' })).toBeVisible();
  if (SHOTS) await admin.screenshot({ path: `${SHOTS}/21-admin-not-agreed.png`, fullPage: true });
  await owner.goto('/#/');
  await owner.reload();
  await expect(
    owner.getByRole('heading', { name: 'Agree to the new terms of service' }),
  ).toBeVisible();
  await expect(owner.getByText('Prices may change once a year.')).toBeVisible();
  await expect(owner.getByRole('button', { name: 'Not now' })).toBeVisible();
  await check(owner, '22-new-terms');
  await owner.getByRole('checkbox', { name: /I agree/ }).check();
  await owner.getByRole('button', { name: 'Agree', exact: true }).click();
  await expect(owner.getByRole('link', { name: 'Your plan' })).toBeVisible();

  // A restaurant from before these were asked works on, and its owner is asked on Home.
  await owner.route('**/api/legal', (route) => route.fulfill({ json: { legal: null } }));
  await owner.goto('/#/');
  await owner.reload();
  await expect(owner.getByRole('link', { name: /Finish setting up/ })).toBeVisible();
  await check(owner, '13-home-asks');
  await owner.getByRole('link', { name: /Add your legal details/ }).click();
  await expect(owner.getByLabel('Legal name')).toHaveValue('');
  expect(crashes).toEqual([]);
});
