import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { button, go, heading, KITCHEN, post, setUp, setUpAnother, signIn, WAITER } from './till';

/** A wrong "Served" that the cook takes back (T-118): the waiter's order goes on, or stays closed. */
const SOON = { timeout: 10_000 };
test.use({ actionTimeout: 10_000 });

test('the cook takes back a wrong "Served", and the waiter can change the order again', async ({
  page: waiter,
  browser,
}) => {
  test.setTimeout(120_000);
  const r = await setUp(waiter, 'orders,tables,kitchen');
  const tablet = await (
    await browser.newContext({ viewport: { width: 1024, height: 768 } })
  ).newPage();
  await setUpAnother(tablet, r, 'Kitchen tablet');
  await signIn(tablet, KITCHEN);
  const [tableId, id] = [randomUUID(), randomUUID()];
  await post(waiter, '/api/docks/tables/tables', {
    ...{ id: randomUUID(), sections: [] },
    tables: [{ id: tableId, name: 'T1', sectionId: null, seats: 4 }],
  });
  await signIn(waiter, WAITER);
  await post(waiter, '/api/docks/orders/orders', {
    ...{ id, channel: 'dine_in', note: null, totalPaise: 12_000 },
    table: { tableId, sittingId: randomUUID() },
    lines: [
      {
        ...{ lineId: randomUUID(), amount: { unit: 'piece', count: 1 }, note: null },
        ...{ course: null, hold: false },
        typed: { name: 'Masala dosa', unitPaise: 12_000, taxClass: null },
      },
    ],
  });

  const ticket = tablet
    .getByRole('list', { name: 'Tickets' })
    .getByRole('listitem', { name: /^T1/ });
  const serve = async () => {
    await expect(ticket).toBeVisible(SOON);
    await ticket
      .getByRole('button', { name: /Masala dosa/ })
      .first()
      .click();
    await button(tablet, 'Mark served').click();
    await expect(heading(tablet, 'Nothing to cook')).toBeVisible(SOON);
  };
  const takeBack = async () => {
    await go(tablet, '#/d/kitchen/board/done');
    await button(tablet, /^Put back on the board/).click();
  };

  await serve();
  await go(waiter, `#/d/orders/open/${id}`);
  await expect(waiter.getByText('Served', { exact: true }).first()).toBeVisible(SOON);
  await expect(button(waiter, 'Mark served')).toBeHidden();
  await takeBack();
  await expect(button(waiter, 'Mark served')).toBeVisible(SOON);
  await expect(tablet.getByText('This order is paid and closed. It stays closed.')).toBeHidden();
  await go(tablet, '#/d/kitchen/board');
  await expect(ticket).toContainText('Ready', SOON);

  // Carried out and paid: taking it back now does not open the order.
  await serve();
  await expect(button(waiter, 'Mark served')).toBeHidden(SOON);
  await post(waiter, `/api/docks/orders/orders/${id}/paid`, { totalPaise: 12_000 });
  await takeBack();
  await expect(tablet.getByText('This order is paid and closed. It stays closed.')).toBeVisible();
  await tablet.screenshot({ path: 'test-results/orders/40-stays-closed.png' });
  await go(tablet, '#/d/kitchen/board');
  await expect(ticket).toBeVisible(SOON);
  await expect(button(waiter, 'Mark served')).toBeHidden();
  await tablet.context().close();
});
