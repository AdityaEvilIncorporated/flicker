import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { accessible, addMenu, button, call, lookUp, setUp } from './till';

/** QR ordering is not paid for (T-077): a guest gets back to an open order, and nobody begins one. */

const DINER = 'http://127.0.0.1:4174';
const CLOSED = 'Ordering from here is not available';

test('a guest who loads the page again finishes, and a new guest is sent to the waiter', async ({
  page,
  browser,
}) => {
  test.setTimeout(120_000);
  const { tenantId } = await setUp(page, 'qr');
  await addMenu(page);
  const addressOf = async (name: string) => {
    const { code } = (await call(page, '/api/docks/qr/places', {
      id: randomUUID(),
      kind: 'table',
      name,
      section: null,
    })) as { code: { code: string } };
    return `${DINER}/#/d/qr/view/${code.code}`;
  };
  const [t4, t5] = [await addressOf('T4'), await addressOf('T5')];
  const open = async (address: string) => {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const phone = await context.newPage();
    await phone.goto(address);
    return phone;
  };

  const guest = await open(t4);
  await button(guest, /Masala dosa/).click();
  await button(guest, /Add to the cart/).click();
  await expect(guest.getByRole('dialog')).toBeHidden();
  await button(guest, /in the cart/).click();
  await button(guest, 'Send to your waiter').click();
  await expect(guest.getByText('Waiting for your waiter')).toBeVisible();

  await lookUp(`/read-only?id=${tenantId}&dock=qr`);
  await guest.reload();
  await expect(guest.getByText('Waiting for your waiter')).toBeVisible();
  await button(guest, 'Cancel and edit the cart').click();
  await expect(guest.getByText('Waiting for your waiter')).toBeHidden();

  const other = await open(t5);
  await expect(other.getByText(CLOSED)).toBeVisible();
  await accessible(other, 'read-only guest');
});
