import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, expect, test, type BrowserContext, type Page } from '@playwright/test';
import { cameraArgs, filmCodes } from '../camera';
import {
  accessible,
  button,
  CASHIER,
  heading,
  link,
  MANAGER,
  OWNER,
  post,
  setUp,
  signIn,
  WAITER,
} from './till';

/** The punch card in a real browser on the real server: the counter, the guest and the owner. */

test.use({ actionTimeout: 10_000 });

const DINER = 'http://127.0.0.1:4174';
const PHONE = { width: 360, height: 780 };
const cards = '/#/d/punch-card/cards';
const rules = '/#/d/punch-card/rules';

const TAX = {
  regime: 'regular',
  typedTaxClass: 'gst_5',
  roundToRupee: true,
  discountLimitPercent: 10,
  serviceCharge: null,
};

/** The two codes in the address of a guest's card. */
const cardLink = (page: Page, cardId: string) =>
  page.evaluate(async (id) => {
    const res = await fetch(`/api/docks/punch-card/cards/${id}/link`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-record-id': crypto.randomUUID() },
      body: '{}',
    });
    return (await res.json()) as { place: string; card: string };
  }, cardId);

async function checked(page: Page, name: string) {
  // A tap ends the short movement of a new stamp.
  await page.keyboard.press('Shift');
  await page.setViewportSize({ width: 1366, height: 768 });
  await accessible(page, `punch-card-${name}-1366`);
  await page.setViewportSize(PHONE);
  await accessible(page, `punch-card-${name}-360`);
}

/** A bill for something typed in, and its page. */
async function bill(page: Page, rupees: string) {
  await page.goto('/#/d/billing/bills/new');
  await page.getByLabel('Item', { exact: true }).fill('Thali');
  await page.getByLabel('Price', { exact: true }).fill(rupees);
  await button(page, 'Add item').click();
  await button(page, /^Make bill for/).click();
  await expect(page.getByRole('region', { name: /^Bill / })).toBeVisible();
}

async function guest(page: Page, text: string) {
  await page.getByLabel('Guest’s phone number or name').fill(text);
}

test('a guest gets a stamp for each bill, and the reward at the counter', async ({
  page,
  browser,
}) => {
  test.setTimeout(240_000);
  await page.setViewportSize(PHONE);
  await setUp(page, 'orders,billing,punch-card');
  await post(page, '/api/docks/billing/tax', TAX);

  await page.goto(cards);
  await expect(page.getByText('The punch card is not set up yet')).toBeVisible();
  await checked(page, 'not-set');
  await link(page, 'Choose the stamps and the reward').click();
  await expect(page.getByRole('switch', { name: 'Only from a smallest bill' })).not.toBeChecked();
  await expect(button(page, 'Save')).toBeDisabled();
  await page.getByLabel('Stamps for a reward').fill('2');
  await page.getByLabel('The reward').fill('A free filter coffee');
  await page.getByRole('switch', { name: 'Birthday treat' }).click();
  await page.getByLabel('The birthday treat').fill('A free dessert');
  await button(page, 'Spice').click();
  await checked(page, 'rules');
  await button(page, 'Save').click();
  await expect(page.getByText('Saved', { exact: true })).toBeVisible();

  // A new guest, from the bill.
  await signIn(page, CASHIER);
  await bill(page, '200');
  await link(page, 'Stamp punch card').click();
  await guest(page, '90000 12345');
  await button(page, 'Add a new guest').click();
  await page.getByLabel('Name', { exact: true }).fill('Dev');
  await expect(
    page.getByRole('checkbox', { name: 'They agree to get messages' }),
  ).not.toBeChecked();
  await checked(page, 'new-guest');
  await button(page, 'Add guest').click();
  await expect(page.getByText('Stamp given')).toBeVisible();
  await expect(page.getByText('1 of 2 stamps')).toBeVisible();
  await checked(page, 'stamped');

  // The same bill gives no second one.
  await link(page, 'Back').click();
  await page.goto('/#/d/billing/bills');
  await page.getByRole('list', { name: 'Bills', exact: true }).getByRole('link').first().click();
  await link(page, 'Stamp punch card').click();
  await guest(page, '9000012345');
  await button(page, 'Dev').click();
  await expect(page.getByRole('alert')).toContainText('This already gave its stamp.');
  await checked(page, 'stamp-for');

  // The guest keeps the page of their card.
  await page.goto(cards);
  await link(page, /^Dev/).click();
  await button(page, 'Show the card to the guest').click();
  await expect(page.getByRole('img', { name: 'The guest’s card' })).toBeVisible();
  const { place, card } = await cardLink(page, page.url().split('/').at(-1) ?? '');
  await page.keyboard.press('Escape');
  const phone = await (await browser.newContext({ viewport: PHONE })).newPage();
  await phone.goto(`${DINER}/#/d/punch-card/card/${place}/${card}`);
  await expect(phone.getByText('1 of 2 stamps')).toBeVisible();
  await expect(phone.getByText('Dev')).toBeHidden();
  await checked(phone, 'guest');

  // The second bill fills the card.
  await bill(page, '300');
  await link(page, 'Stamp punch card').click();
  await guest(page, 'Dev');
  await button(page, 'Dev').click();
  await expect(page.getByText('Reward earned: A free filter coffee')).toBeVisible();
  await checked(page, 'earned');
  // The open page finds it by itself. The full card turns over, and the next one lies below it.
  await expect(phone.getByText('Show this at the counter', { exact: true })).toBeVisible({
    timeout: 15_000,
  });
  await expect(phone.getByText('2 of 2 stamps')).toBeHidden();
  await expect(phone.getByText('0 of 2 stamps')).toBeVisible();
  await checked(phone, 'guest-reward');

  // Seen once, nothing turns over again. Nor does it for who wants less motion.
  await phone.reload();
  await expect(phone.getByText('0 of 2 stamps')).toBeVisible();
  await expect(phone.getByText('2 of 2 stamps')).toHaveCount(0);
  await phone.emulateMedia({ reducedMotion: 'reduce' });
  await phone.evaluate(() => {
    const key = Object.keys(localStorage).find((k) => k.startsWith('flicker.card ')) ?? '';
    localStorage.setItem(key, JSON.stringify({ stamps: 1, rewards: 0 }));
  });
  await phone.reload();
  await expect(phone.getByText('You have earned')).toBeVisible();
  await expect(phone.getByText('0 of 2 stamps')).toBeVisible();
  expect(await phone.evaluate(() => document.getAnimations().length)).toBe(0);

  // Staff look who is there before they give it.
  await button(page, 'Give this reward').click();
  await expect(page.getByText(/Is this Dev’s card\?/)).toBeVisible();
  await button(page, 'Show their number').click();
  await expect(page.getByText(/12345$/)).toBeVisible();
  await checked(page, 'use');
  await button(page, 'Yes, give the reward').click();
  await expect(page.getByText('Reward given')).toBeVisible();
  await expect(button(page, 'Give this reward')).toBeHidden();

  // Their birthday, only day and month.
  const today = new Date();
  await button(page, /^Birthday/).click();
  await page
    .getByLabel('Day', { exact: true })
    .selectOption(String(today.getDate()).padStart(2, '0'));
  await page
    .getByLabel('Month', { exact: true })
    .selectOption(String(today.getMonth() + 1).padStart(2, '0'));
  await checked(page, 'birthday');
  await button(page, 'Save').click();
  await button(page, 'Add the birthday treat').click();
  await expect(page.getByText('A free dessert')).toBeVisible();

  // A cashier takes a stamp back only with a manager's PIN.
  await button(page, 'Earlier stamps').click();
  await checked(page, 'stamps');
  await button(page, /^Take back the stamp of/)
    .first()
    .click();
  await page.getByLabel('Manager', { exact: true }).selectOption({ label: MANAGER.name });
  await checked(page, 'take-back');
  for (const digit of MANAGER.pin) await button(page, digit).click();
  await expect(heading(page, 'Take back a stamp')).toBeHidden();
});

test('without Orders and Billing the bill number is typed, and a waiter has no cards', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await page.setViewportSize(PHONE);
  await setUp(page, 'punch-card');
  await post(page, '/api/docks/punch-card/rules', {
    id: crypto.randomUUID(),
    active: true,
    stampsNeeded: 5,
    reward: 'A free tea',
    minSpendPaise: 20_000,
  });
  await signIn(page, CASHIER);
  await page.goto(cards);
  await guest(page, 'Meera');
  await button(page, 'Add a new guest').click();
  await button(page, 'Add guest').click();
  await button(page, 'Give a stamp').click();
  await page.getByLabel('Bill number').fill('b 12');
  await page.getByLabel('Amount of the bill').fill('199');
  const give = button(page, 'Give the stamp');
  await give.click();
  await expect(page.getByRole('alert')).toContainText('Too little was spent');
  await page.getByLabel('Amount of the bill').fill('250');
  await checked(page, 'typed');
  await give.click();
  await expect(page.getByText('1 of 5 stamps')).toBeVisible();

  await signIn(page, WAITER);
  await page.goto('/');
  await expect(page.getByRole('link', { name: /Punch card/ })).toHaveCount(0);
  await signIn(page, OWNER);
  await page.goto(rules);
  await expect(page.getByLabel('The reward')).toHaveValue('A free tea');
});

test('without internet a scanned card is stamped on the device, and it arrives once', async () => {
  test.setTimeout(180_000);
  const profile = await mkdtemp(join(tmpdir(), 'flicker-card-'));
  const film = join(profile, 'film.y4m');
  let context: BrowserContext | undefined;
  const open = async (args: string[] = []) => {
    context = await chromium.launchPersistentContext(join(profile, 'browser'), {
      baseURL: 'http://localhost:4173',
      viewport: PHONE,
      args,
    });
    return context.pages()[0] ?? (await context.newPage());
  };
  try {
    let page = await open();
    page.setDefaultTimeout(10_000);
    await setUp(page, 'orders,billing,punch-card');
    await post(page, '/api/docks/billing/tax', TAX);
    await post(page, '/api/docks/punch-card/rules', {
      id: crypto.randomUUID(),
      active: true,
      stampsNeeded: 5,
      reward: 'A free tea',
    });
    await signIn(page, CASHIER);
    const cardId = crypto.randomUUID();
    await post(page, '/api/docks/punch-card/cards', { id: cardId, name: 'Dev' });
    const { place, card } = await cardLink(page, cardId);
    await context?.close();

    await filmCodes(film, [`https://order.example.test/#/d/punch-card/card/${place}/${card}`]);
    page = await open(cameraArgs(film));
    page.setDefaultTimeout(20_000);
    await page.goto('/');
    await signIn(page, CASHIER);
    await bill(page, '200');
    await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined));
    await context?.setOffline(true);
    await link(page, 'Stamp punch card').click();
    await expect(page.getByText(/^No internet. Scan their card/)).toBeVisible();
    await button(page, 'Scan the guest’s card').click();
    await expect(page.getByText('Stamp saved on this device')).toBeVisible({ timeout: 20_000 });
    await checked(page, 'saved-here');
    await context?.setOffline(false);
    // The page is open while the stamp is sent, and hears of it.
    await page.goto(`${cards}/${cardId}`);
    await expect(page.getByText('1 of 5 stamps')).toBeVisible({ timeout: 30_000 });
  } finally {
    await context?.close();
    await rm(profile, { recursive: true, force: true });
  }
});

test('a guest starts a card on the menu at the table, and finds it there again', async ({
  page,
  browser,
}) => {
  test.setTimeout(120_000);
  await page.setViewportSize(PHONE);
  await setUp(page, 'menu,punch-card');
  const offer = (active: boolean) =>
    post(page, '/api/docks/punch-card/rules', {
      id: crypto.randomUUID(),
      active,
      stampsNeeded: 2,
      reward: 'A free tea',
      theme: 'leaf',
    });
  await offer(true);
  await signIn(page, CASHIER);
  const other = crypto.randomUUID();
  await post(page, '/api/docks/punch-card/cards', { id: other, name: 'Dev' });
  const { place } = await cardLink(page, other);

  const menu = `${DINER}/#/d/menu/view/${place}`;
  const phone = await (await browser.newContext({ viewport: PHONE })).newPage();
  const wrong: string[] = [];
  phone.on('console', (m) => m.type() === 'error' && wrong.push(m.text()));
  await phone.goto(menu);
  await button(phone, /^Start your punch card/).click();
  await expect(button(phone, 'Start my card')).toBeDisabled();
  await phone.getByLabel('Your first name').fill('90000 12345');
  await button(phone, 'Start my card').click();
  await expect(phone.getByRole('alert')).toHaveText('Type your name, not a number.');
  await phone.getByLabel('Your first name').fill('Asha');
  await expect(phone.getByRole('alert')).toHaveCount(0);
  await checked(phone, 'start');
  await button(phone, 'Start my card').click();
  await expect(phone.getByText('0 of 2 stamps')).toBeVisible();
  await expect(button(phone, 'Send it to yourself')).toBeVisible();
  await checked(phone, 'started');

  // Staff find it by the name, and the stamp arrives on the open page.
  await page.goto(cards);
  await link(page, /^Asha/).click();
  await button(page, 'Give a stamp').click();
  await page.getByLabel('Bill number').fill('b 12');
  await button(page, 'Give the stamp').click();
  await expect(phone.getByText('1 of 2 stamps')).toBeVisible({ timeout: 15_000 });
  await expect(phone.getByText('Only one more: A free tea')).toBeVisible();

  // Scanned again on another day, the table's page has it.
  await link(phone, 'Back to the menu').click();
  await expect(button(phone, /^Your card\s*1 of 2 stamps/)).toBeVisible();
  await checked(phone, 'at-table');
  await phone.reload();
  await button(phone, /^Your card/).click();
  await expect(phone.getByText('1 of 2 stamps')).toBeVisible();

  // Paused, nobody new is offered one. Who has a card still sees it.
  await signIn(page, OWNER);
  await offer(false);
  await phone.goto(menu);
  await expect(button(phone, /^Your card/)).toBeVisible();
  expect(wrong).toEqual([]);
  const stranger = await (await browser.newContext({ viewport: PHONE })).newPage();
  const asked = stranger.waitForResponse(/punch-card\/here$/);
  await stranger.goto(menu);
  await asked;
  await expect(button(stranger, /punch card/)).toHaveCount(0);
});
