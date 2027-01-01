import { expect, test, type Page } from '@playwright/test';
import {
  accessible,
  button,
  call,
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

/** Messages to guests in a real browser on the real server: the counter, the guest and the owner. */

test.use({ actionTimeout: 10_000 });

const DINER = 'http://127.0.0.1:4174';
const PHONE = { width: 360, height: 780 };
const AT = '/api/docks/follow-ups';
const send = '/#/d/follow-ups/send';
const guests = '/#/d/follow-ups/guests';
const setup = '/#/d/follow-ups/setup';
// 90000 numbers with few other digits are ours for tests. WhatsApp is never really opened.
const NUMBER = '9000012345';

async function checked(page: Page, name: string) {
  await page.setViewportSize({ width: 1366, height: 768 });
  await accessible(page, `follow-ups-${name}-1366`);
  await page.setViewportSize(PHONE);
  await accessible(page, `follow-ups-${name}-360`);
}

/** Every way out to WhatsApp is closed, and the address that staff would open is kept. */
async function withoutWhatsApp(page: Page) {
  await page
    .context()
    .route(/wa\.me|whatsapp\.com/, (route) =>
      route.fulfill({ contentType: 'text/html', body: '<title>Stand-in</title>' }),
    );
}
async function openInWhatsApp(page: Page): Promise<string> {
  const popup = page.waitForEvent('popup');
  await link(page, 'Open WhatsApp').click();
  const other = await popup;
  const address = other.url();
  await other.close();
  await page.bringToFront();
  return address;
}
const thankYou = (page: Page) =>
  post(page, `${AT}/templates`, {
    ...{ id: crypto.randomUUID(), kind: 'thank_you', active: true, afterHours: 0 },
    words: 'Hi {name}, thank you for coming to {restaurant}.',
  });
async function addGuest(page: Page, name: string, phone?: string) {
  await page.goto(send);
  await page.goto(guests);
  await page.getByLabel('Guest’s phone number or name').fill(phone ?? name);
  await button(page, 'Add a new guest').click();
  if (phone !== undefined) await page.getByLabel('Name', { exact: true }).fill(name);
  await button(page, 'Add guest').click();
  await expect(heading(page, name)).toBeVisible();
}

test('the owner chooses the messages and the rules', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize(PHONE);
  await setUp(page, 'follow-ups');
  await page.goto(send);
  await expect(page.getByText('No message is switched on')).toBeVisible();
  await checked(page, 'nothing-on');
  await button(page, 'Choose messages').click();
  await expect(link(page, /^Thank you.*Off$/)).toBeVisible();
  await expect(page.getByRole('switch', { name: 'Send by itself' })).toBeDisabled();
  await checked(page, 'setup');

  await link(page, /^Thank you/).click();
  await page.getByLabel('Hours after the visit').fill('99');
  await expect(button(page, 'Save message')).toBeDisabled();
  await page.getByLabel('Hours after the visit').fill('2');
  await page.getByLabel('Message', { exact: true }).fill('Namaste {name}, thank you.');
  await expect(page.getByText(/^Namaste Meera, thank you\./)).toContainText('stop these messages');
  await checked(page, 'message');
  await button(page, 'Save message').click();
  await expect(link(page, /^Thank you.*2 hours after a visit.*On$/)).toBeVisible();

  const review = page.getByLabel('Review link');
  await review.fill('example.com/review');
  await expect(button(page, 'Save rules')).toBeDisabled();
  await review.fill('https://example.com/review');
  await page.getByLabel('Most messages to one guest in 30 days').selectOption('2');
  await button(page, 'Save rules').click();
  await expect(page.getByText('Saved', { exact: true }).first()).toBeVisible();
  await page.goto(send);
  await expect(page.getByText('Nobody to write to now')).toBeVisible();
  await page.goto(setup);
  await expect(review).toHaveValue('https://example.com/review');
  await expect(page.getByLabel('Most messages to one guest in 30 days')).toHaveValue('2');
});

test('a guest agrees, is thanked, answers in private and stops', async ({ page, browser }) => {
  test.setTimeout(240_000);
  await page.setViewportSize(PHONE);
  await withoutWhatsApp(page);
  await setUp(page, 'follow-ups');
  await thankYou(page);
  await post(page, `${AT}/rules`, {
    ...{ id: crypto.randomUUID(), way: 'tap', mostMessages: 4 },
    ...{ fromMinute: 540, toMinute: 1260, reviewUrl: 'https://example.com/review' },
  });

  await signIn(page, CASHIER);
  await addGuest(page, 'Dev', NUMBER);
  await expect(page.getByText('Not asked about messages yet')).toBeVisible();
  await button(page, 'Here today').click();
  await expect(page.getByText('Visit noted')).toBeVisible();
  // Nobody is written to before they agreed.
  await page.goto(send);
  await expect(page.getByText('Nobody to write to now')).toBeVisible();
  await page.goto(guests);
  await link(page, /^Dev/).click();
  await button(page, 'They agree to messages').click();
  await checked(page, 'agree');
  await button(page, 'They said yes').click();
  await expect(page.getByText('Gets messages', { exact: true })).toBeVisible();
  await button(page, 'Add the birthday').click();
  await page.getByLabel('Day', { exact: true }).selectOption('31');
  await page.getByLabel('Month', { exact: true }).selectOption('02');
  await expect(page.getByText('There is no such day.')).toBeVisible();
  await page.getByLabel('Day', { exact: true }).selectOption('29');
  await checked(page, 'birthday');
  await button(page, 'Save birthday').click();
  await expect(page.getByText('29 February')).toBeVisible();

  // Closed without WhatsApp, it is still to be sent.
  await page.goto(send);
  await button(page, /^Dev/).click();
  await expect(page.getByText(/^Hi Dev, thank you/)).toBeVisible();
  await checked(page, 'send');
  await page.keyboard.press('Escape');
  await expect(button(page, /^Dev/)).toBeVisible();
  await checked(page, 'queue');

  // Opened, and then the screen is closed without an answer: it asks later.
  await button(page, /^Dev/).click();
  const address = await openInWhatsApp(page);
  const text = new URL(address).searchParams.get('text') ?? '';
  expect(address).toContain(NUMBER);
  const own = /(http\S+\/#\/d\/follow-ups\/you\/\S+)/.exec(text)?.[1] ?? '';
  expect(own).not.toBe('');
  await expect(heading(page, 'Did it go?')).toBeVisible();
  await checked(page, 'did-it-go');
  await page.keyboard.press('Escape');
  await expect(heading(page, 'Did these go?')).toBeVisible();
  await checked(page, 'open');
  await button(page, 'Sent to Dev').click();
  await expect(page.getByText('Nobody to write to now')).toBeVisible();

  // The guest, on their own phone.
  const phone = await (await browser.newContext({ viewport: PHONE })).newPage();
  await phone.goto(`${DINER}/${own.slice(own.indexOf('#'))}`);
  await expect(heading(phone, 'How was it?').or(phone.getByText('How was it?'))).toBeVisible();
  await expect(phone.getByText('Dev')).toBeHidden();
  await expect(link(phone, 'write a public review')).toBeVisible();
  await expect(button(phone, 'Send to the restaurant')).toBeDisabled();
  await phone.getByRole('radio', { name: 'Not good' }).check();
  await phone.getByLabel('Anything we should know?').fill('The dal was cold.');
  await checked(phone, 'guest');
  await button(phone, 'Send to the restaurant').click();
  await expect(phone.getByText('Thank you for telling us')).toBeVisible();
  // An unhappy guest sees the same link as anybody.
  await expect(link(phone, 'write a public review')).toBeVisible();
  await button(phone, 'Stop messages').click();
  await expect(phone.getByText('You get no messages from us')).toBeVisible();
  await checked(phone, 'guest-stopped');
  await phone.reload();
  await expect(phone.getByText('You get no messages from us')).toBeVisible();
  await expect(phone.getByText('Thank you for telling us')).toBeVisible();

  await page.goto(`${guests}/stopped`);
  await expect(link(page, /^Dev/)).toBeVisible();
  await checked(page, 'stopped');
  await link(page, /^Dev/).click();
  await expect(page.getByText('Gets no messages')).toBeVisible();
  await expect(page.getByText('Sent', { exact: true })).toBeVisible();
  await button(page, 'Show their page to the guest').click();
  await expect(page.getByRole('img', { name: 'The guest’s page' })).toBeVisible();
  await checked(page, 'their-page');
  await page.keyboard.press('Escape');
  await checked(page, 'guest-page');

  // Only managers and the owner read it.
  await page.goto('/#/d/follow-ups/feedback');
  await expect(page.getByText('The dal was cold.')).toBeHidden();
  await signIn(page, MANAGER);
  await page.goto('/#/d/follow-ups/feedback');
  await expect(page.getByText('The dal was cold.')).toBeVisible();
  await checked(page, 'feedback');
  await button(page, 'Mark the answer of Dev as read').click();
  await expect(button(page, 'Mark the answer of Dev as read')).toBeHidden();
  await page.getByRole('tab', { name: 'Results' }).click();
  await expect(page.getByRole('row', { name: /^Thank you 1 0 1 1/ })).toBeVisible();
  await checked(page, 'results');
});

test('a file adds guests, and never undoes a stop', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize(PHONE);
  await setUp(page, 'follow-ups');
  await addGuest(page, 'Dev', NUMBER);
  await button(page, 'They agree to messages').click();
  await button(page, 'They said yes').click();
  await button(page, 'Stop messages').click();
  await expect(page.getByText('Gets no messages')).toBeVisible();

  await page.goto(guests);
  await link(page, 'Add guests from a file').click();
  const file = (text: string) =>
    page.getByLabel('CSV file').setInputFiles({
      ...{ name: 'guests.csv', mimeType: 'text/csv' },
      buffer: Buffer.from(text),
    });
  await file('Name,Mail\nDev,x\n');
  await expect(page.getByRole('alert')).toContainText('no column called Phone');
  await file(
    [
      'Name,Phone,Birthday,Agreed',
      `Dev,${NUMBER},,Yes`,
      'Asha,90000 12346,14 May,Yes',
      'Ravi,9000012347,,No',
      'Nobody,12,,Yes',
    ].join('\n'),
  );
  await expect(page.getByText('Left out: line 5.')).toBeVisible();
  await expect(button(page, 'Add 3 guests')).toBeDisabled();
  await page.getByRole('checkbox', { name: /^These guests said yes/ }).check();
  await checked(page, 'file');
  await button(page, 'Add 3 guests').click();
  await expect(page.getByText('2 guests added')).toBeVisible();
  await checked(page, 'file-added');
  await button(page, 'Show the guests').click();
  await expect(link(page, /^Asha.*Gets messages$/)).toBeVisible();
  await expect(link(page, /^Ravi.*Not asked yet$/)).toBeVisible();
  await expect(link(page, /^Dev.*No messages$/)).toBeVisible();
  await checked(page, 'guests');
});

test('a waiter has no messages, and after the trial a guest can still stop', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize(PHONE);
  const { tenantId } = await setUp(page, 'follow-ups');
  await addGuest(page, 'Dev', NUMBER);
  await button(page, 'They agree to messages').click();
  await button(page, 'They said yes').click();
  await expect(page.getByText('Gets messages', { exact: true })).toBeVisible();
  const own = page.url();

  await signIn(page, WAITER);
  await page.goto(send);
  await expect(link(page, 'Messages to send')).toBeHidden();
  expect(await call(page, `${AT}/queue`)).not.toHaveProperty('due');

  await signIn(page, OWNER);
  await fetch(`http://127.0.0.1:3001/read-only?id=${tenantId}&dock=follow-ups`);
  await page.goto(send);
  await page.goto(own);
  await expect(button(page, 'Show their page to the guest')).toBeVisible();
  await expect(button(page, 'Here today')).toBeHidden();
  await button(page, 'Stop messages').click();
  await expect(page.getByText('Gets no messages')).toBeVisible();
});
