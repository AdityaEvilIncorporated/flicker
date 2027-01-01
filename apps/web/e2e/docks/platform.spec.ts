import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import {
  accessible,
  addMenu,
  button,
  call,
  CASHIER,
  comeBack,
  DINER,
  go,
  link,
  lookUp,
  MANAGER,
  OWNER,
  phoneAt,
  post,
  saveNumber,
  setUp,
  signIn,
} from './till';

/**
 * What our team stops for every restaurant at once. These tests run alone, after all others in this
 * folder (`playwright.docks.config.ts`): anything beside them would be stopped too.
 */

const MINUTE = { timeout: 60_000 };
const STAFF_OFF = 'Diners cannot order in the app';

const stopDock = (dock: string, on: boolean) => lookUp(`/stop?dock=${dock}&on=${on}`);
const turn = (on: boolean) => lookUp(`/ordering?on=${on}`);
// Also after a failure, or the next test would find everything stopped.
test.afterEach(async () => {
  await stopDock('hello', false);
  await stopDock('qr', false);
  await turn(true);
});

const notes = (page: Page) => page.getByRole('navigation').getByRole('link', { name: 'Notes' });

test('a stopped dock says so to staff, and shows its records', async ({ page }) => {
  await setUp(page, 'hello');
  await post(page, '/api/docks/hello/notes', { id: randomUUID(), title: 'Order more lemons' });
  await stopDock('hello', true);
  await comeBack(page);
  await expect(page.getByText('Stopped', { exact: true })).toBeVisible();
  await notes(page).click();
  await expect(page.getByRole('status').filter({ hasText: 'is stopped' })).toBeVisible();
  await expect(page.getByRole('cell', { name: 'Order more lemons' })).toBeVisible();
  await expect(button(page, 'Close note')).toBeHidden();
  await accessible(page, 'stopped');
});

test('stopped QR ordering says so on a phone, and comes back', async ({ page, browser }) => {
  await setUp(page, 'qr');
  await addMenu(page);
  const made = (await call(page, '/api/docks/qr/places', {
    id: randomUUID(),
    kind: 'table',
    name: 'T4',
    section: null,
  })) as { code: { code: string } };
  const phone = await phoneAt(browser, `${DINER}/#/d/qr/view/${made.code.code}`);
  // An open phone is told when it next asks, a new one at once.
  await stopDock('qr', true);
  await phone.reload();
  await expect(
    phone.getByRole('heading', { name: 'Ordering from here is not available' }),
  ).toBeVisible();
  await accessible(phone, 'switched-off');
  await stopDock('qr', false);
  await phone.reload();
  await expect(phone.getByRole('heading', { name: 'Tiffin' })).toBeVisible();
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

  for (const who of [CASHIER, MANAGER, OWNER]) {
    await signIn(page, who);
    await go(page, '#/d/orders/preorders');
    await expect(page.getByText(STAFF_OFF)).toBeVisible();
    if (who === CASHIER) await accessible(page, 'off-preorders');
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
