import { expect, test, type Page } from '@playwright/test';
import {
  accessible,
  button,
  call,
  CASHIER,
  comeBack,
  go,
  heading,
  KITCHEN,
  link,
  lookUp,
  MANAGER,
  OWNER,
  setUp,
  setUpAnother,
  signIn,
  WAITER,
} from './till';

/** Coming, leaving, the roster and the tips, in real browsers on the real server. */

test.use({ actionTimeout: 10_000 });

const PHONE = { width: 360, height: 780 };
const COMPUTER = { width: 1366, height: 768 };
const MINE = '/#/d/staff/mine';
const HERE = '/#/d/staff/here';

async function checked(page: Page, name: string) {
  await page.setViewportSize(COMPUTER);
  await accessible(page, `staff-${name}-1366`);
  await page.setViewportSize(PHONE);
  await accessible(page, `staff-${name}-360`);
}
const region = (page: Page, name: string) => page.getByRole('region', { name, exact: true });
const row = (page: Page, group: string, name: string) =>
  region(page, group).getByRole('listitem').filter({ hasText: name });
/** A day in India, this many days from now. */
const dayFrom = (days: number) =>
  new Date(Date.now() + (330 * 60 + days * 86_400) * 1_000).toISOString().slice(0, 10);

/** The counter as a device that staff check in at, and a waiter's own phone. */
async function shop(page: Page) {
  await page.setViewportSize(PHONE);
  const r = await setUp(page, 'staff');
  await signIn(page, MANAGER);
  await page.goto('/#/d/staff/check-in');
  await page.getByRole('switch', { name: 'Till' }).click();
  await expect(page.getByRole('switch', { name: 'Till' })).toBeChecked();
  return r;
}
/** As when nobody touched it for a while. */
async function lock(page: Page) {
  await call(page, '/api/staff-session/lock', {});
  await page.goto('/');
  await page.reload();
}

test('staff check in with their phone or a PIN, and a manager sees and corrects it', async ({
  page,
  browser,
}) => {
  test.setTimeout(300_000);
  const r = await shop(page);
  await checked(page, 'points');
  await lock(page);
  await expect(region(page, 'Check in').getByRole('img')).toBeVisible();
  await checked(page, 'at-pin');

  const other = await browser.newContext({ viewport: PHONE, baseURL: new URL(page.url()).origin });
  const phone = await other.newPage();
  await setUpAnother(phone, r, 'Phone of Ravi');
  await phone.goto('/');
  // The phone is not a place to check in at, so it shows no code.
  await expect(phone.getByRole('list', { name: 'Staff' })).toBeVisible();
  await expect(region(phone, 'Check in')).toBeHidden();

  // Ravi scans, and his phone is locked: the scan waits for his PIN.
  const { code } = (await call(page, '/api/locked/device/staff/code')) as { code: string };
  await phone.goto('about:blank');
  await phone.goto(`${MINE}/c/${code}`);
  await signIn(phone, WAITER);
  await expect(phone.getByText('Not checked in')).toBeVisible();
  await button(phone, 'Check in').click();
  await expect(phone.getByText('Checked in since')).toBeVisible();
  expect(phone.url()).not.toContain(code);
  await checked(phone, 'mine-in');
  // Without a fresh scan the phone alone is not enough.
  await expect(button(phone, 'Scan to check out')).toBeVisible();
  await button(phone, 'Scan to check out').click();
  await expect(phone.getByRole('dialog')).toBeVisible();
  await phone.keyboard.press('Escape');
  await go(phone, '#/d/staff/mine/c/' + 'A'.repeat(44));
  await button(phone, 'Check out').click();
  await expect(phone.getByRole('alert')).toContainText('not from this restaurant');

  // Kiran has no phone.
  await button(page, 'Use my PIN').click();
  await expect(page.getByText('Now tap your name and enter your PIN.')).toBeVisible();
  await signIn(page, CASHIER);
  await button(page, 'Check in').click();
  await expect(page.getByText('Checked in since')).toBeVisible();
  await checked(page, 'mine-done');
  await button(page, 'Lock for the next person').click();
  await expect(page.getByRole('list', { name: 'Staff' })).toBeVisible();

  await signIn(page, MANAGER);
  await expect(link(page, /^Who is here/)).toContainText('2');
  await page.goto(HERE);
  await expect(row(page, 'Here now', 'Ravi')).toContainText('Since');
  await expect(row(page, 'Here now', 'Kiran')).toBeVisible();
  await checked(page, 'here');

  // Asha forgot yesterday.
  await link(page, 'Add entry').click();
  await page.getByLabel('Who').selectOption({ label: 'Asha' });
  await page.getByLabel('Day').fill(dayFrom(-1));
  await page.getByLabel('Came').fill('17:00');
  await page.getByLabel('Left').fill('01:10');
  await expect(page.getByText(/^On /)).toBeVisible();
  await expect(button(page, 'Add entry')).toBeDisabled();
  await button(page, 'Forgot').click();
  await checked(page, 'add');
  await button(page, 'Add entry').click();
  await expect(link(page, /^Asha/)).toContainText('8 h 10 min');
  await checked(page, 'past-day');

  await link(page, /^Asha/).click();
  await page.getByLabel('Left').fill('00:30');
  await button(page, 'Other').click();
  await page.getByLabel('What happened').fill('Left early');
  await button(page, 'Save change').click();
  await expect(region(page, 'History')).toContainText('by Farah: Left early');
  await expect(region(page, 'History')).toContainText('by Farah: Forgot');
  await checked(page, 'entry');
  await button(page, 'Remove entry').click();
  await button(page, 'Twice').click();
  await page.getByRole('dialog').getByRole('button', { name: 'Remove entry' }).click();
  await expect(page.getByText('This was removed and does not count.')).toBeVisible();

  await page.goto(`${HERE}/hours`);
  await expect(page.getByRole('listitem').filter({ hasText: 'Kiran' })).toContainText(
    'once without a check-out',
  );
  await checked(page, 'hours');
  await other.close();
});

test('a manager plans a week, staff see it once published, and tips are shared', async ({
  page,
}) => {
  test.setTimeout(300_000);
  await shop(page);
  await page.goto('/#/d/staff/roster');
  // Next week, so that every day of it is still to come.
  await button(page, 'Week after').click();
  await button(page, /^Add a shift for Ravi/).click();
  await page.getByLabel('From').fill('17:00');
  await page.getByLabel('To', { exact: true }).fill('01:00');
  await checked(page, 'shift');
  await button(page, 'Save shift').click();
  await expect(button(page, /^Ravi.*5 pm to 1 am, not published/)).toBeVisible();
  await button(page, /^Add a shift for Kiran/).click();
  await button(page, '5 pm to 1 am').click();
  await button(page, 'Save shift').click();
  await expect(page.getByText('2 changes are not published.')).toBeVisible();
  await checked(page, 'roster-draft');
  await button(page, 'Publish roster').click();
  await expect(page.getByText('not published')).toBeHidden();
  await button(page, /^Kiran.*5 pm to 1 am/).click();
  await button(page, 'Take off').click();
  await expect(page.getByText('One change is not published.')).toBeVisible();

  await button(page, 'Week after').click();
  await button(page, 'Copy last week').click();
  await expect(page.getByText('1 shift copied')).toBeVisible();
  await page.setViewportSize(COMPUTER);
  await expect(page.getByRole('row', { name: /^Ravi/ })).toContainText('5 pm to 1 am');
  await checked(page, 'roster-copied');

  await signIn(page, WAITER);
  await page.goto(MINE);
  // The copied week is not published.
  await expect(region(page, 'Your next shifts').getByRole('listitem')).toHaveCount(1);
  await expect(region(page, 'Your next shifts')).toContainText('5 pm to 1 am');
  await expect(link(page, 'Roster')).toBeHidden();

  // Two worked yesterday, one of them twice as long.
  await signIn(page, MANAGER);
  const { people } = (await call(page, '/api/docks/staff/people')) as {
    people: { id: string; name: string }[];
  };
  for (const [name, hours] of [
    ['Ravi', 4],
    ['Kiran', 8],
  ] as const) {
    const inAt = new Date(`${dayFrom(-1)}T10:00:00+05:30`);
    await call(page, '/api/docks/staff/entries', {
      staffId: people.find((p) => p.name === name)?.id,
      inAt: inAt.toISOString(),
      outAt: new Date(inAt.getTime() + hours * 3_600_000).toISOString(),
      reason: 'Forgot',
    });
  }
  await page.goto('/#/d/staff/tips');
  await page.getByLabel('Day').fill(dayFrom(-1));
  await page.getByLabel('Tips by UPI').fill('1500');
  await page.getByLabel('Tips in cash').fill('900');
  const shares = page.getByRole('list', { name: 'Shares' });
  const share = (name: string) => shares.getByRole('listitem').filter({ hasText: name });
  await expect(share('Ravi')).toContainText('₹1,200');
  await expect(share('Asha')).not.toContainText('₹');
  await button(page, 'By hours').click();
  await expect(share('Ravi')).toContainText('₹800');
  await expect(share('Kiran')).toContainText('₹1,600');
  await checked(page, 'tips');
  await button(page, 'Save split').click();
  await expect(page.getByText('Each person sees their own share.')).toBeVisible();
  await button(page, 'Equally').click();
  await share('Asha').getByRole('checkbox').check();
  await button(page, 'Save new split').click();
  await expect(page.getByText('Each person sees their own share.')).toBeVisible();
  await signIn(page, WAITER);
  await page.goto(MINE);
  if (dayFrom(-1).slice(0, 7) === dayFrom(0).slice(0, 7)) {
    await expect(region(page, 'This month')).toContainText('₹800');
  }
});

test('checking in goes on without internet, once, and read-only lets people leave', async ({
  page,
  context,
}) => {
  test.setTimeout(300_000);
  const r = await shop(page);
  await signIn(page, WAITER);
  await page.goto(MINE);
  await expect(button(page, 'Check in')).toBeVisible();
  await context.setOffline(true);
  await button(page, 'Check in').click();
  await expect(page.getByText('Saved on this device.')).toBeVisible();
  await checked(page, 'offline-in');
  await expect(button(page, 'Check out')).toBeVisible();
  await context.setOffline(false);
  await comeBack(page);
  await expect(page.getByText('Saved on this device.')).toBeHidden({ timeout: 60_000 });
  await expect(page.getByText('Checked in since')).toBeVisible();

  await lookUp(`/read-only?id=${r.tenantId}&dock=staff`);
  await page.reload();
  await signIn(page, WAITER);
  await page.goto(MINE);
  await button(page, 'Check out').click();
  await expect(page.getByText('Not checked in')).toBeVisible();
  await expect(button(page, 'Check in')).toBeHidden();
  await signIn(page, MANAGER);
  await page.goto(HERE);
  await expect(row(page, 'Left', 'Ravi')).toBeVisible();
  await expect(link(page, 'Add entry')).toBeHidden();
});

test('the file of a fingerprint machine is added once', async ({ page }) => {
  test.setTimeout(300_000);
  await shop(page);
  await page.goto(`${HERE}/file`);
  const text = [
    'Name,Date,In,Out',
    `ravi,${dayFrom(-2)},09:00,17:30`,
    `EMP 7,${dayFrom(-2)},10:00,18:00`,
    `Cleaner,${dayFrom(-2)},06:00,07:00`,
  ].join('\n');
  const choose = (body: string) =>
    page.locator('input[type=file]').setInputFiles({
      ...{ name: 'report.csv', mimeType: 'text/csv', buffer: Buffer.from(body) },
    });
  await choose('Item,Price\nDosa,140');
  await expect(page.getByRole('alert')).toContainText('No names');
  await choose(text);
  await expect(page.getByLabel('ravi is')).toHaveValue(/.+/);
  await expect(button(page, 'Choose who 2 people are')).toBeDisabled();
  await page.getByLabel('EMP 7 is').selectOption({ label: 'Kiran' });
  await page.getByLabel('Cleaner is').selectOption({ label: 'Leave out' });
  await checked(page, 'file');
  const names = page.waitForResponse((r) => r.url().endsWith('/file-names'));
  await button(page, 'Add 2 entries').click();
  await expect(page.getByText('2 entries added')).toBeVisible();
  await (await names).finished();
  await choose(text);
  // Remembered from before.
  await expect(page.getByLabel('EMP 7 is')).toHaveValue(/.+/);
  await page.getByLabel('Cleaner is').selectOption({ label: 'Leave out' });
  await button(page, 'Add 2 entries').click();
  await expect(page.getByText('0 entries added')).toBeVisible();

  await page.goto('/#/d/staff/check-in');
  await page.getByRole('switch', { name: 'Also take a printed code' }).click();
  await link(page, 'Print today’s code').click();
  await expect(page.getByRole('img', { name: 'Code to check in or out' })).toBeVisible();
  await checked(page, 'printed');

  for (const who of [OWNER, KITCHEN]) {
    await signIn(page, who);
    await page.goto(MINE);
    await expect(heading(page, 'My shifts')).toBeVisible();
    await expect(page.getByText('Not checked in')).toBeVisible();
  }
  // The kitchen sees nobody else's hours.
  await page.goto(HERE);
  await expect(heading(page, 'Who is here')).toBeHidden();
});
