import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import {
  accessible,
  button,
  call,
  CASHIER,
  DINER,
  go,
  heading,
  KITCHEN,
  link,
  lookUp,
  MANAGER,
  OWNER,
  post,
  setUp,
  signIn,
  WAITER,
} from './till';

/** An event from its quote to the last payment, by each role and the customer, on the real server. */

test.use({ actionTimeout: 10_000 });

const PHONE = { width: 360, height: 780 };
const COMPUTER = { width: 1366, height: 768 };
const AT = '/api/docks/catering';
const EVENTS = '/#/d/catering/events';
const SHEETS = '/#/d/catering/sheets';
const inDays = (days: number) =>
  new Date(Date.now() + 330 * 60_000 + days * 86_400_000).toISOString().slice(0, 10);
const DAY = inDays(20);

async function checked(page: Page, name: string) {
  await page.setViewportSize(COMPUTER);
  await accessible(page, `catering-${name}-1366`);
  await page.setViewportSize(PHONE);
  await accessible(page, `catering-${name}-360`);
}
const region = (page: Page, name: string | RegExp) => page.getByRole('region', { name });
const status = (page: Page, text: string | RegExp) =>
  region(page, 'Event').getByText(text, { exact: typeof text === 'string' });

/** The address on the page for the customer, read from the link to WhatsApp. */
async function addressOf(page: Page): Promise<string> {
  const href = await link(page, 'Open WhatsApp').getAttribute('href');
  const text = new URL(href ?? '').searchParams.get('text') ?? '';
  return /http\S+$/.exec(text)?.[0] ?? '';
}
/** One that was saved without the screens. */
async function addEvent(page: Page, more: object = {}) {
  const [id, versionId, customerId] = [randomUUID(), randomUUID(), randomUUID()];
  await post(page, '/api/customers', { id: customerId, name: 'Arjun' });
  await post(page, `${AT}/events`, {
    ...{ id, versionId, customerId, title: 'Office dinner', place: 'Test Towers', day: DAY },
    ...{ minute: 1200, guests: 40, terms: null, validUntil: inDays(5), taxClass: 'exempt' },
    lines: [{ name: 'Buffet', note: null, count: null, unitPaise: 60_000 }],
    ...more,
  });
  return { id, versionId };
}

test('a quote is written, changed, agreed to and paid, and the kitchen gets its sheet', async ({
  page,
  browser,
}) => {
  test.setTimeout(240_000);
  await page.setViewportSize(PHONE);
  await setUp(page, 'catering');
  await signIn(page, MANAGER);
  await page.goto(EVENTS);
  await expect(page.getByText('Nothing this month')).toBeVisible();
  await checked(page, 'empty');
  await addEvent(page);

  await button(page, 'New quote').click();
  await page.getByLabel('Guest’s phone number or name').fill('9000012345');
  await button(page, 'Add a new guest').click();
  await page.getByLabel('Name', { exact: true }).fill('Meera Mehta');
  await button(page, 'Add guest').click();
  await expect(button(page, 'Save quote')).toBeDisabled();
  await expect(page.getByText(/^Still missing: what it is, the day/)).toBeVisible();
  await page.getByLabel('What is it?').fill('Mehta wedding lunch');
  await page.getByLabel('Day', { exact: true }).fill(DAY);
  await expect(page.getByText('Also on this day: Office dinner at 8 pm.')).toBeVisible();
  await page.getByLabel('Food is served at').fill('13:00');
  await page.getByLabel('Place').fill('Lotus Hall, Test Road');
  await page.getByLabel('Guests', { exact: true }).fill('80');
  await page.getByLabel('Dish or service').fill('Full veg meal');
  await page.getByLabel('Price for a guest').fill('450');
  await button(page, 'Add another').click();
  const second = page.getByRole('group', { name: 'Line 2' });
  await second.getByLabel('Dish or service').fill('Live dosa counter');
  await second.getByRole('button', { name: 'A number' }).click();
  await second.getByLabel('Number', { exact: true }).fill('2');
  await second.getByLabel('Price for one').fill('3,500');
  await second.getByLabel('Note').fill('Near the stage');
  await button(page, 'Add another').click();
  const third = page.getByRole('group', { name: 'Line 3' });
  await third.getByLabel('Dish or service').fill('Gulab jamun');
  await page.getByLabel('Last day to agree').fill(inDays(7));
  await page.getByRole('textbox', { name: 'Terms' }).fill('Half in advance.');
  await checked(page, 'editor');
  const gst = page.getByLabel('GST', { exact: true });
  if (await gst.isVisible()) await gst.selectOption({ label: 'No GST' });
  await button(page, 'Save quote, ₹43,000').click();

  await expect(heading(page, 'Mehta wedding lunch')).toBeVisible();
  await expect(status(page, 'Not sent')).toBeVisible();
  await expect(region(page, 'Same day')).toContainText('Office dinner');
  await checked(page, 'draft');
  await button(page, 'Send quote, ₹43,000').click();
  const address = await addressOf(page);
  expect(address).toContain('/#/d/catering/quote/');
  await checked(page, 'link');
  await page.keyboard.press('Escape');
  await expect(status(page, 'Waiting for yes')).toBeVisible();

  // The customer, on a phone of their own.
  const context = await browser.newContext({ viewport: PHONE, deviceScaleFactor: 2 });
  const phone = await context.newPage();
  await phone.goto(`${DINER}/${address.slice(address.indexOf('#'))}`);
  await expect(heading(phone, 'Mehta wedding lunch')).toBeVisible();
  await expect(region(phone, 'Quote')).toContainText('Included');
  await expect(phone.getByText('Office dinner')).toBeHidden();
  await expect(button(phone, 'Agree to ₹43,000')).toBeDisabled();
  await checked(phone, 'customer');
  await phone.getByLabel('Your name').fill('Meera Mehta');
  await button(phone, 'Ask for a change').click();
  await phone.getByLabel('What should be different?').fill('We are 100 now');
  await checked(phone, 'customer-change');
  await button(phone, 'Ask for this change').click();
  await expect(phone.getByText(/^You asked for a change on/)).toBeVisible();
  await checked(phone, 'customer-asked');

  await expect(region(page, 'The customer wants a change')).toContainText('We are 100 now');
  await checked(page, 'asked');
  await go(page, '#/');
  await expect(link(page, 'A change is wanted for Mehta wedding lunch')).toBeVisible();
  await checked(page, 'home');
  await link(page, 'A change is wanted for Mehta wedding lunch').click();
  await link(page, 'Change quote').or(button(page, 'Change quote')).click();
  await expect(page.getByText(/^Version 1 was sent and stays as it is/)).toBeVisible();
  await page.getByLabel('Guests', { exact: true }).fill('100');
  await button(page, 'Save quote, ₹52,000').click();
  await button(page, 'Send quote, ₹52,000').click();
  await expect(link(page, 'Open WhatsApp')).toBeVisible();
  await page.keyboard.press('Escape');

  // The old page is still open. Its price cannot be agreed to any more.
  await button(phone, 'Agree to ₹43,000').click();
  await expect(phone.getByRole('alert')).toContainText('sent a newer quote');
  await expect(button(phone, 'Agree to ₹52,000')).toBeVisible();
  await phone.getByLabel('Your name').fill('Meera Mehta');
  await button(phone, 'Agree to ₹52,000').click();
  await expect(phone.getByText(/^You agreed on/)).toBeVisible();
  await expect(region(phone, 'Payments')).toContainText('₹52,000');
  await checked(phone, 'customer-agreed');

  await expect(status(page, 'Booked')).toBeVisible();
  await expect(page.getByText(/^Meera Mehta agreed on/)).toBeVisible();
  await button(page, 'Version 1').click();
  await expect(page.getByRole('list', { name: 'Compared with version 2' })).toContainText(
    'Guests: 80, before 100',
  );
  await button(page, 'Add notes').click();
  await page.getByLabel('Notes', { exact: true }).fill('Bring the big stove');
  await button(page, 'Save notes').click();
  await expect(region(page, 'Notes for the kitchen')).toContainText('big stove');
  await checked(page, 'booked');

  await signIn(page, CASHIER);
  await page.goto(EVENTS);
  await expect(button(page, 'New quote')).toBeHidden();
  if (!DAY.startsWith(inDays(0).slice(0, 7))) await button(page, 'Month after').click();
  await expect(region(page, 'Calendar').getByRole('button', { name: /, 2 events$/ })).toBeVisible();
  await expect(page.getByText('2 events on this day.')).toBeVisible();
  await checked(page, 'calendar');
  await link(page, /^Mehta wedding lunch/).click();
  await expect(button(page, 'Cancel this event')).toBeHidden();
  await button(page, 'Note a payment').click();
  await page.getByLabel('Amount').fill('60000');
  await expect(page.getByText('That is more than ₹52,000')).toBeVisible();
  await page.getByLabel('Amount').fill('26000');
  await button(page, 'UPI').click();
  await checked(page, 'payment');
  await button(page, '₹26,000 received').click();
  await expect(region(page, 'Payments')).toContainText('Left to pay₹26,000');
  await expect(button(page, 'Give money back')).toBeHidden();

  for (const who of [KITCHEN, WAITER]) {
    await signIn(page, who);
    await go(page, '#/');
    await expect(link(page, /^Catering sheets/)).toBeVisible();
    await page.goto(EVENTS);
    await expect(region(page, 'Calendar')).toBeHidden();
    await page.goto(SHEETS);
    await checked(page, `sheets-${who.role}`);
    await link(page, /^Mehta wedding lunch/).click();
    await expect(region(page, 'When and where')).toContainText('100 guests');
    await expect(page.getByText('Bring the big stove')).toBeVisible();
    await expect(page.getByText('₹')).toBeHidden();
    await checked(page, `sheet-${who.role}`);
  }

  await signIn(page, OWNER);
  await page.goto(EVENTS);
  if (!DAY.startsWith(inDays(0).slice(0, 7))) await button(page, 'Month after').click();
  await link(page, /^Mehta wedding lunch/).click();
  await button(page, 'Note a payment').click();
  await page.getByLabel('Amount').fill('1000');
  await button(page, 'Cash').click();
  await button(page, '₹1,000 received').click();
  await button(page, 'Wrong entry, ₹1,000').click();
  await button(page, 'Entered twice').click();
  await checked(page, 'wrong');
  await button(page, 'Take it back').click();
  await expect(page.getByText(/Does not count: entered twice/)).toBeVisible();
  await button(page, 'Cancel this event').click();
  await expect(page.getByText(/They have paid ₹26,000/)).toBeVisible();
  await page.getByLabel('Reason').fill('The hall is closed');
  await checked(page, 'cancel');
  await button(page, 'Cancel event').click();
  await expect(page.getByText(/₹26,000 that the customer paid is still with you/)).toBeVisible();
  await button(page, 'Give money back').click();
  await page.getByLabel('Amount').fill('26000');
  await button(page, 'Bank transfer').click();
  await button(page, '₹26,000 given back').click();
  await expect(page.getByText(/None of the customer’s money is with you/)).toBeVisible();
  await checked(page, 'cancelled');
  await phone.reload();
  await expect(phone.getByText('This event is cancelled.')).toBeVisible();
  await expect(phone.getByText('The hall is closed')).toBeHidden();
  await context.close();
});

test('no internet says so, and a read-only restaurant finishes what it began', async ({
  page,
  context,
}) => {
  test.setTimeout(120_000);
  await page.setViewportSize(PHONE);
  const { tenantId } = await setUp(page, 'catering');
  const { id, versionId } = await addEvent(page);
  const seen = { number: 1, revision: 1 };
  await post(page, `${AT}/events/${id}/send`, { versionId, seen });
  const { place, event } = (await call(page, `${AT}/events/${id}/link`, {})) as {
    place: string;
    event: string;
  };
  await page.goto(`${EVENTS}/${id}`);
  await expect(status(page, 'Waiting for yes')).toBeVisible();
  await context.setOffline(true);
  await expect(page.getByText(/^No internet. What you see may be old/)).toBeVisible();
  await expect(button(page, 'Change quote')).toBeDisabled();
  await checked(page, 'offline');
  await context.setOffline(false);

  await lookUp(`/read-only?id=${tenantId}&dock=catering`);
  await page.goto(`${DINER}/#/d/catering/quote/${place}/${event}`);
  await expect(heading(page, 'Office dinner')).toBeVisible();
  await expect(
    page.getByText('To agree or to change something, ask the restaurant.'),
  ).toBeVisible();
  await expect(button(page, /^Agree/)).toBeHidden();
  await page.goto('/');
  await signIn(page, OWNER);
  await page.goto(`${EVENTS}/${id}`);
  await expect(status(page, 'Waiting for yes')).toBeVisible();
  await expect(button(page, 'Change quote')).toBeHidden();
  await expect(button(page, 'Cancel this event')).toBeEnabled();
});

test('a restaurant with a GST number quotes with GST, and the customer sees the same sums', async ({
  page,
  browser,
}) => {
  test.setTimeout(120_000);
  await page.setViewportSize(PHONE);
  // With Billing the made-up restaurant has a GST number.
  await setUp(page, 'catering,billing');
  await signIn(page, MANAGER);
  await page.goto(EVENTS);
  await button(page, 'New quote').click();
  await page.getByLabel('Guest’s phone number or name').fill('9000012345');
  await button(page, 'Add a new guest').click();
  await page.getByLabel('Name', { exact: true }).fill('Meera Mehta');
  await button(page, 'Add guest').click();
  await page.getByLabel('What is it?').fill('Lunch');
  await page.getByLabel('Day', { exact: true }).fill(DAY);
  await page.getByLabel('Food is served at').fill('13:00');
  await page.getByLabel('Place').fill('Lotus Hall');
  await page.getByLabel('Guests', { exact: true }).fill('7');
  await page.getByLabel('Dish or service').fill('Full veg meal');
  await page.getByLabel('Price for a guest').fill('333.33');
  await page.getByLabel('Last day to agree').fill(inDays(7));

  // Nobody chose the tax yet, and under the composition scheme none may be charged.
  await expect(button(page, /^Save quote/)).toBeDisabled();
  await expect(page.getByText(/^Under the composition scheme, choose No GST/)).toBeVisible();
  const gst = page.getByLabel('GST', { exact: true });
  // 2,333.31 in all. Each half of the tax is rounded on its own, and the total to a rupee.
  await gst.selectOption({ label: 'GST 18% on top' });
  await expect(page.getByText('₹420.00')).toBeVisible();
  await expect(page.getByText('−₹0.31')).toBeVisible();
  await expect(button(page, 'Save quote, ₹2,753')).toBeVisible();
  await gst.selectOption({ label: 'GST 5% inside the prices' });
  await expect(page.getByText('₹111.12')).toBeVisible();
  await expect(button(page, 'Save quote, ₹2,333')).toBeVisible();
  await gst.selectOption({ label: 'GST 5% on top' });
  await checked(page, 'gst-editor');
  await button(page, 'Save quote, ₹2,450').click();
  await expect(region(page, 'Quote')).toContainText('₹116.66');
  await button(page, 'Send quote, ₹2,450').click();
  const address = await addressOf(page);

  const phone = await (await browser.newContext({ viewport: PHONE })).newPage();
  await phone.goto(`${DINER}/${address.slice(address.indexOf('#'))}`);
  await expect(region(phone, 'Quote')).toContainText('GST 5%₹116.66');
  await expect(region(phone, 'Quote')).toContainText('This is a quote, not a bill.');
  await checked(phone, 'gst-customer');
  await phone.getByLabel('Your name').fill('Meera Mehta');
  await button(phone, 'Agree to ₹2,450').click();
  await expect(region(phone, 'Payments')).toContainText('₹2,450');

  // Once Billing knows about the composition scheme, there is nothing to choose.
  await page.keyboard.press('Escape');
  const event = page.url();
  await signIn(page, OWNER);
  await post(page, '/api/docks/billing/tax', {
    ...{ regime: 'composition', typedTaxClass: 'gst_5', roundToRupee: true },
    ...{ discountLimitPercent: 10, serviceCharge: null },
  });
  await page.goto(event);
  await button(page, 'Change quote').click();
  await expect(page.getByText(/restaurant is under the composition scheme/)).toBeVisible();
  await expect(page.getByLabel('GST', { exact: true })).toBeHidden();
  await expect(button(page, 'Save quote, ₹2,333')).toBeVisible();
});
