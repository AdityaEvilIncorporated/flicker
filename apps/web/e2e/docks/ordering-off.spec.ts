import { randomUUID } from 'node:crypto';
import { expect, test, type Browser, type Page } from '@playwright/test';
import {
  accessible,
  addMenu,
  button,
  call,
  CASHIER,
  heading,
  link,
  lookUp,
  MANAGER,
  OWNER,
  setUp,
  signIn,
  WAITER,
} from './till';

/**
 * Our team turns off ordering in the app (T-083), while phones are open and orders are under way.
 * Nobody touches those phones: they hear it by themselves, within a minute.
 */

const DINER = 'http://127.0.0.1:4174';
const MINUTE = { timeout: 60_000 };
const OFF = 'Ordering here is off right now';
const STAFF_OFF = 'Diners cannot order in the app';

const turn = (on: boolean, id?: string) =>
  lookUp(`/ordering?on=${on}${id === undefined ? '' : `&id=${id}`}`);
test.afterEach(() => turn(true));

const go = (page: Page, hash: string) => page.evaluate((to) => (window.location.hash = to), hash);

async function phoneAt(browser: Browser, address: string) {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
  });
  const phone = await context.newPage();
  await phone.goto(address);
  await expect(phone.getByRole('heading', { name: 'Tiffin' })).toBeVisible();
  return phone;
}

async function choose(phone: Page, dish: string) {
  await button(phone, new RegExp(dish)).click();
  await button(phone, /Add to the cart/).click();
  await expect(phone.getByRole('dialog')).toBeHidden();
}

async function saveNumber(page: Page, number: string) {
  await go(page, '#/d/menu/public');
  await page.getByLabel("Restaurant's WhatsApp number").fill(number);
  await button(page, 'Save number').click();
  await expect(page.getByText(/Number saved|WhatsApp ordering is off/).first()).toBeVisible();
}

test('table orders stop on open phones, orders already sent go on', async ({ page, browser }) => {
  test.setTimeout(300_000);
  const { tenantId } = await setUp(page, 'qr');
  await addMenu(page);
  const tables: string[] = [];
  for (const name of ['T4', 'T5']) {
    const made = (await call(page, '/api/docks/qr/places', {
      id: randomUUID(),
      kind: 'table',
      name,
      section: null,
    })) as { code: { code: string } };
    tables.push(`${DINER}/#/d/qr/view/${made.code.code}`);
  }
  const [t4 = '', t5 = ''] = tables;

  const sent = await phoneAt(browser, t4);
  await choose(sent, 'Masala dosa');
  await button(sent, /in the cart/).click();
  await button(sent, 'Send to your waiter').click();
  await expect(sent.getByText('Waiting for your waiter')).toBeVisible();
  const choosing = await phoneAt(browser, t5);
  await choose(choosing, 'Masala dosa');

  await signIn(page, WAITER);
  await go(page, '#/d/qr/orders');
  await expect(button(page, 'Accept the order of T4')).toBeVisible();

  await turn(false, tenantId);

  // A restaurant without WhatsApp: the waiter takes the order.
  await expect(choosing.getByText(OFF)).toBeVisible(MINUTE);
  await expect(choosing.getByText('To order, call your waiter.')).toBeVisible();
  await expect(button(choosing, 'Order on WhatsApp')).toHaveCount(0);
  await expect(button(choosing, /Medu vada/)).toContainText('View');
  await accessible(choosing, 'off-no-whatsapp');
  await button(choosing, 'Call waiter').click();
  await button(choosing, 'Water').click();
  await expect(choosing.getByRole('status').filter({ hasText: 'Water' })).toContainText('Called');
  await button(choosing, 'Close').click();

  // The order sent before goes on, and staff are told on the page they have open.
  await expect(sent.getByText('Your order goes on.', { exact: false })).toBeVisible(MINUTE);
  await expect(page.getByText(STAFF_OFF)).toBeVisible();
  await accessible(page, 'off-staff-orders');
  await button(page, 'Accept the order of T4').click();
  await expect(sent.getByText('Accepted', { exact: true })).toBeVisible();

  // Everyone else who may see these pages reads it too.
  for (const who of [CASHIER, MANAGER, OWNER]) {
    await signIn(page, who);
    await go(page, '#/d/qr/orders');
    await expect(page.getByText(STAFF_OFF)).toBeVisible();
    await go(page, '#/d/qr/settings');
    await expect(heading(page, 'QR ordering')).toBeVisible();
    await expect(page.getByText(STAFF_OFF)).toBeVisible();
    if (who === CASHIER) await accessible(page, 'off-staff-settings');
  }
  // Also without internet, as it was last heard.
  await go(page, '#/d/qr/orders');
  await page.context().setOffline(true);
  await expect(page.getByText(STAFF_OFF)).toBeVisible();
  await page.context().setOffline(false);

  // With a number, WhatsApp is offered, but not to a table whose order is still on its way.
  await saveNumber(page, '9000000002');
  await choosing.reload();
  await expect(button(choosing, 'Order on WhatsApp')).toBeVisible();
  await accessible(choosing, 'off-whatsapp');
  await sent.reload();
  await expect(sent.getByText('Your order goes on.', { exact: false })).toBeVisible();
  await expect(button(sent, 'Order on WhatsApp')).toHaveCount(0);

  await button(choosing, /1 dish in the cart/).click();
  await expect(choosing.getByText('This cart cannot be sent right now')).toBeVisible();
  await expect(button(choosing, 'Send to your waiter')).toHaveCount(0);
  await accessible(choosing, 'off-cart');
  // The cart is emptied first, so that the dishes cannot be sent from here as well later.
  await button(choosing, 'Order on WhatsApp').click();
  await expect(choosing).toHaveURL(/menu\/view\/.+\/t\/T5$/);
  await button(choosing, /Masala dosa/).click();
  await button(choosing, /^Add to order/).click();
  await button(choosing, /^View order/).click();
  await expect(choosing.getByRole('link', { name: 'Open WhatsApp' })).toHaveAttribute('href', /T5/);
  await accessible(choosing, 'off-order-on-whatsapp');

  const late = await phoneAt(browser, t5);
  await expect(late.getByText(OFF)).toBeVisible();
  await expect(button(late, /in the cart/)).toHaveCount(0);

  // On again: open phones can order, and the page for WhatsApp takes no table orders any more.
  await turn(true, tenantId);
  await expect(late.getByText(OFF)).toBeHidden(MINUTE);
  await choose(late, 'Medu vada');
  await button(late, /1 dish in the cart/).click();
  await button(late, 'Send to your waiter').click();
  await expect(late.getByText('Waiting for your waiter')).toBeVisible();
  await expect(choosing.getByText('scan the ordering code', { exact: false })).toBeVisible(MINUTE);
  await go(page, '#/d/qr/orders');
  await expect(button(page, 'Accept the order of T5')).toBeVisible();
  await expect(page.getByText(STAFF_OFF)).toHaveCount(0);
});

test('takeaway orders stop on open phones, for every restaurant at once', async ({
  page,
  browser,
}) => {
  test.setTimeout(240_000);
  await setUp(page, 'orders,menu');
  await addMenu(page);
  await saveNumber(page, '9000000002');
  const choice = page.getByLabel('Takeaway orders go to');
  await choice.selectOption('app');
  await expect(choice).toHaveValue('app');
  const address = (await page.getByText(/#\/d\/menu\/view\//).textContent()) ?? '';
  const phone = await phoneAt(browser, `${DINER}/${address.slice(address.indexOf('#'))}`);
  await button(phone, /Masala dosa/).click();
  await button(phone, /^Add to order/).click();
  await button(phone, /^View order/).click();
  await expect(button(phone, 'Send order')).toBeVisible();

  await turn(false);
  // The same order is still there, and now goes on WhatsApp.
  await expect(phone.getByRole('link', { name: 'Open WhatsApp' })).toBeVisible(MINUTE);
  await expect(button(phone, 'Send order')).toHaveCount(0);
  await accessible(phone, 'off-takeaway-whatsapp');
  await expect(page.getByText(STAFF_OFF)).toBeVisible();
  await accessible(page, 'off-where-orders-go');

  for (const who of [WAITER, CASHIER, MANAGER, OWNER]) {
    await signIn(page, who);
    await go(page, '#/d/orders/preorders');
    await expect(page.getByText(STAFF_OFF)).toBeVisible();
    if (who === WAITER) await accessible(page, 'off-preorders');
  }
  await saveNumber(page, '');
  await phone.reload();
  await expect(phone.getByText('To order, ask at the counter.')).toBeVisible();
  await accessible(phone, 'off-takeaway-counter');

  await turn(true);
  await expect(phone.getByText('To order, ask at the counter.')).toBeHidden(MINUTE);
  await expect(link(page, 'Home')).toBeVisible();
  await expect(page.getByText(STAFF_OFF)).toBeHidden();
});

test('a dish the server has not heard of is sent before the cart is emptied for WhatsApp', async ({
  page,
  browser,
}) => {
  test.setTimeout(200_000);
  const { tenantId } = await setUp(page, 'qr');
  await addMenu(page);
  await saveNumber(page, '9000000002');
  const made = (await call(page, '/api/docks/qr/places', {
    id: randomUUID(),
    kind: 'table',
    name: 'T4',
    section: null,
  })) as { code: { code: string } };
  const address = `${DINER}/#/d/qr/view/${made.code.code}`;
  const phone = await phoneAt(browser, address);
  let blocked = true;
  const got: string[] = [];
  await phone.route('**/cart/items**', (route) => {
    if (blocked) return route.abort();
    got.push(route.request().method());
    return route.continue();
  });
  await choose(phone, 'Masala dosa');
  await turn(false, tenantId);
  const leave = button(phone, 'Order on WhatsApp');
  await expect(leave).toBeVisible(MINUTE);
  await leave.click();
  await expect(phone.getByText('Your last changes are still being sent.')).toBeVisible(MINUTE);
  await expect(button(phone, /1 dish in the cart/)).toBeVisible();

  blocked = false;
  await expect(async () => {
    if (phone.url().includes('/qr/view/')) await leave.click({ timeout: 1000 });
    expect(phone.url()).toContain('/menu/view/');
  }).toPass({ timeout: 40_000 });
  expect(got).toEqual(expect.arrayContaining(['POST', 'DELETE']));
  const late = await phoneAt(browser, address);
  await expect(button(late, /in the cart/)).toHaveCount(0);
});
