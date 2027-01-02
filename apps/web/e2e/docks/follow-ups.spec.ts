import { expect, test, type Page } from '@playwright/test';
import {
  accessible,
  button,
  call,
  CASHIER,
  heading,
  link,
  lookUp,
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
/** The codes in the address that the guest whose page is open gets in a message. */
const ownPage = (page: Page) =>
  page.evaluate(
    async (path) => {
      const res = await fetch(path, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-record-id': crypto.randomUUID() },
        body: '{}',
      });
      return (await res.json()) as { place: string; guest: string };
    },
    `${AT}/guests/${page.url().split('/').pop() ?? ''}/link`,
  );
/** What a guest writes to our number, as WhatsApp tells it. */
async function write(body: string, tapped?: string) {
  const sent = await fetch('http://127.0.0.1:3000/api/whatsapp/messages', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      object: 'whatsapp_business_account',
      entry: [
        {
          id: '200000001',
          changes: [
            {
              field: 'messages',
              value: {
                metadata: { phone_number_id: '100000001' },
                messages: [
                  {
                    ...{ id: `wamid.${crypto.randomUUID()}`, from: `91${NUMBER}` },
                    timestamp: String(Math.floor(Date.now() / 1000)),
                    ...(tapped === undefined
                      ? { type: 'text', text: { body } }
                      : {
                          type: 'interactive',
                          interactive: { list_reply: { id: tapped, title: 'Menu' } },
                        }),
                  },
                ],
              },
            },
          ],
        },
      ],
    }),
  });
  expect(sent.status).toBe(200);
}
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
  await expect(button(page, 'Here today')).toBeHidden();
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
  await button(page, 'Mark as read: Dev').click();
  await expect(button(page, 'Mark as read: Dev')).toBeHidden();
  await page.getByRole('tab', { name: 'Results' }).click();
  await expect(page.getByText('1 sent, 0 came back, 1 answered, 1 stopped')).toBeVisible();
  await checked(page, 'results');
});

test('a guest starts the chat on WhatsApp from the menu, and adds a birthday', async ({
  page,
  browser,
}) => {
  test.setTimeout(240_000);
  await page.setViewportSize(PHONE);
  const { tenantId } = await setUp(page, 'menu,follow-ups,punch-card,rewards');
  await lookUp(`/messages?id=${tenantId}&limit=300`);
  const [categoryId, taxId] = [crypto.randomUUID(), crypto.randomUUID()];
  await post(page, '/api/docks/menu/categories', { id: categoryId, record: { name: 'Breakfast' } });
  await post(page, '/api/docks/menu/taxes', {
    id: taxId,
    record: { name: 'GST 5%', taxClass: 'gst_5' },
  });
  await post(page, '/api/docks/menu/items', {
    id: crypto.randomUUID(),
    record: {
      ...{ categoryId, taxId, photoId: null, name: 'Idli', description: null, diet: 'veg' },
      ...{ soldBy: 'piece', channels: ['dine_in'], variants: [], groups: [], parts: [] },
      prices: { pricePaise: 4_000, parcelPaise: null, deliveryPaise: null },
    },
  });
  await post(page, '/api/docks/punch-card/rules', {
    id: crypto.randomUUID(),
    active: true,
    stampsNeeded: 5,
    reward: 'A free tea',
  });
  await thankYou(page);
  await post(page, `${AT}/templates`, {
    ...{ id: crypto.randomUUID(), kind: 'birthday', active: true, words: 'Happy birthday!' },
  });
  await page.goto(setup);
  const byItself = page.getByRole('switch', { name: 'Send by itself' });
  await expect(byItself).toBeEnabled();
  await checked(page, 'by-itself-off');
  await byItself.click();
  await button(page, 'Save rules').click();
  await expect(page.getByText('WhatsApp has not approved these yet: Birthday.')).toBeVisible();
  await byItself.scrollIntoViewIfNeeded();
  await checked(page, 'by-itself-on');
  await link(page, /^Thank you/).click();
  await checked(page, 'message-by-itself');
  await page.getByLabel('Gift', { exact: true }).selectOption({ label: 'A free dish' });
  await expect(button(page, 'Save message')).toBeDisabled();
  await page.getByLabel('Dish', { exact: true }).fill('kulfi');
  await page.getByLabel('Its price').fill('120');
  await expect(page.getByText(/next visit: Free kulfi\. Show the code KQ7M3P by/)).toBeVisible();
  await checked(page, 'message-with-gift');
  await button(page, 'Save message').click();
  await expect(link(page, /^Thank you.*with Free kulfi.*On$/)).toBeVisible();

  await addGuest(page, 'Staff guest');
  const code = (await ownPage(page)).place;
  const phone = await (await browser.newContext({ viewport: PHONE })).newPage();
  await phone.goto(`${DINER}/#/d/menu/view/${code}`);
  const start = link(phone, 'Get messages on WhatsApp');
  await expect(start).toBeVisible();
  await start.scrollIntoViewIfNeeded();
  await checked(phone, 'start-chat');
  // Our own address, which leads on to WhatsApp. A browser cannot be kept from following it there.
  const ours = (await start.getAttribute('href')) ?? '';
  expect(ours).toMatch(/^\/api\/public\//);
  const on = await phone.request.get(`${DINER}${ours}`, { maxRedirects: 0 });
  const address = new URL(on.headers()['location'] ?? '');
  expect(address.origin + address.pathname).toBe('https://wa.me/919000099999');
  const text = address.searchParams.get('text') ?? '';
  expect(text).toContain('messages from Cafe');

  // The guest presses Send there, and WhatsApp tells the server.
  await write(text);
  await page.goto(guests);
  await link(page, /Gets messages$/).click();
  await expect(page.getByText('Gets messages', { exact: true })).toBeVisible();
  const to = await ownPage(page);
  await phone.goto(`${DINER}/#/d/follow-ups/you/${to.place}/${to.guest}`);
  await phone.getByLabel('Day', { exact: true }).selectOption('14');
  await phone.getByLabel('Month', { exact: true }).selectOption('05');
  await checked(phone, 'own-birthday');
  await button(phone, 'Save birthday').click();
  await expect(phone.getByText('Your birthday is saved.')).toBeVisible();
  await page.goto(guests);
  await link(page, /Gets messages$/).click();
  await expect(page.getByText('14 May')).toBeVisible();

  // The server thanked them by itself, with a code that Rewards knows.
  await expect(async () => {
    await phone.reload();
    await expect(phone.getByText('Free kulfi')).toBeVisible({ timeout: 2_000 });
  }).toPass();
  await checked(phone, 'guest-gift');
  const gift = (await phone.getByText(/^[A-Z0-9]{6}$/).textContent()) ?? '';
  const answer = await call(page, '/api/docks/rewards/picks', {
    ...{ id: crypto.randomUUID(), subtotalPaise: 50_000, what: { code: gift } },
  });
  expect(answer).toMatchObject({ pick: { name: 'Free kulfi', amountPaise: 12_000 } });

  // The guest asks something, and the cashier answers.
  await page.goto('/#/d/follow-ups/chats');
  await expect(page.getByText('Nobody has written yet')).toBeVisible();
  await checked(page, 'no-replies');
  await write('Do you have a table for six tonight?');
  await expect(link(page, /table for six.*1 new$/)).toBeVisible();
  await checked(page, 'replies');
  await page.goto('/#/');
  await expect(link(page, /^Replies on WhatsApp.*1 new/)).toBeVisible();
  await signIn(page, CASHIER);
  await page.goto('/#/d/follow-ups/chats');
  await link(page, /table for six/).click();
  await page.getByLabel('Your answer').fill('Yes, from 8 pm.');
  await button(page, 'Send').click();
  await expect(page.getByText('Yes, from 8 pm.')).toBeVisible();
  await expect(page.getByLabel('Your answer')).toHaveValue('');
  await checked(page, 'chat');

  // The owner lets the assistant answer. It is silent while the cashier has just answered.
  await signIn(page, OWNER);
  await page.goto(setup);
  await link(page, /^Automatic answers/).click();
  await page.getByRole('switch', { name: 'Answer guests by itself' }).click();
  await button(page, 'Add a question').click();
  await expect(button(page, 'Save answers')).toBeDisabled();
  await page.getByLabel('Title', { exact: true }).fill('Opening hours');
  await page.getByLabel('Answer', { exact: true }).fill('Every day from 8 am to 11 pm.');
  await checked(page, 'assistant');
  await button(page, 'Save answers').click();
  await expect(page.getByText('Saved', { exact: true }).first()).toBeVisible();
  await page.goto('/#/d/follow-ups/chats');
  await link(page, /table for six/).click();
  await write('Opening hours?');
  await expect(page.getByText('Opening hours?')).toBeVisible();
  await write('', `ask:${tenantId}:menu`);
  await expect(page.getByText(/^Our menu: http/)).toBeVisible();
  await expect(page.getByText(/^Answered by itself/)).toHaveCount(1);
  await checked(page, 'chat-assistant');
  await write('STOP');
  await expect(page.getByText(/^The guest wants no more messages/)).toBeVisible();
  await expect(page.getByLabel('Your answer')).toBeHidden();
  await checked(page, 'chat-stopped');
  await page.goto('/#/d/follow-ups/chats');
  await expect(link(page, /Wants no more messages/)).not.toContainText('new');
});

test('an offer goes to the guests who agreed, and its code comes off one bill', async ({
  page,
}) => {
  test.setTimeout(240_000);
  await page.setViewportSize(PHONE);
  await withoutWhatsApp(page);
  await setUp(page, 'orders,billing,rewards,follow-ups');
  await post(page, '/api/docks/billing/tax', {
    ...{ regime: 'regular', typedTaxClass: 'gst_5', roundToRupee: true },
    ...{ discountLimitPercent: 10, serviceCharge: null },
  });
  const offers = '/#/d/follow-ups/offers';
  await page.goto(offers);
  await expect(page.getByText('No offer sent yet')).toBeVisible();
  await checked(page, 'no-offers');
  await addGuest(page, 'Dev', NUMBER);
  await button(page, 'They agree to messages').click();
  await button(page, 'They said yes').click();
  await expect(page.getByText('Gets messages', { exact: true })).toBeVisible();

  await page.goto(offers);
  await button(page, 'New offer').click();
  await page.getByRole('radio', { name: /^Regulars/ }).check();
  await expect(button(page, 'No guests to send it to')).toBeDisabled();
  await page.getByRole('radio', { name: /^Everybody/ }).check();
  await page.getByLabel('Percent', { exact: true }).fill('25');
  await page.getByLabel('At most (optional)').fill('200');
  await expect(page.getByText(/For you: 25% off, up to ₹200\./)).toBeVisible();
  await checked(page, 'new-offer');
  await button(page, 'Send to 1 guest').click();
  await expect(heading(page, 'Send to 1 guest?')).toBeVisible();
  await checked(page, 'offer-sure');
  await button(page, 'Send the offer').click();
  await expect(page.getByText('0 of 1 sent')).toBeVisible();
  await checked(page, 'offers');

  await page.goto(send);
  await button(page, /^Dev/).click();
  const text = new URL(await openInWhatsApp(page)).searchParams.get('text') ?? '';
  const code = /Show the code ([A-Z0-9]{6}) by/.exec(text)?.[1] ?? '';
  expect(code).not.toBe('');
  await button(page, 'Sent').click();
  await page.goto(offers);
  await expect(page.getByText('1 of 1 sent')).toBeVisible();

  // Nobody has to look for the guest: the code says whose it is.
  for (const used of [false, true]) {
    await page.goto('/#/d/billing/bills');
    await page.goto('/#/d/billing/bills/new');
    await page.getByLabel('Item', { exact: true }).fill('Thali');
    await page.getByLabel('Price', { exact: true }).fill('400');
    await button(page, 'Add item').click();
    await button(page, 'Offer or points').click();
    await page.getByLabel('Coupon code').fill(code.toLowerCase());
    await button(page, 'Use code').click();
    if (used) {
      await expect(page.getByRole('alert')).toContainText('This gift was used already.');
    } else {
      await button(page, 'Make bill for ₹315').click();
      const bill = page.getByRole('region', { name: /^Bill / });
      await expect(bill.getByText('Discount 25%')).toBeVisible();
    }
  }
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
