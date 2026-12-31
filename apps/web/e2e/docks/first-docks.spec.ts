import { randomUUID } from 'node:crypto';
import { expect, test, type Browser, type Page } from '@playwright/test';
import {
  accessible,
  addMenu,
  button,
  CASHIER,
  DINER,
  go,
  heading,
  KITCHEN,
  link,
  nav,
  OWNER,
  phoneAt,
  post,
  setUp,
  setUpAnother,
  signIn,
  WAITER,
} from './till';

/**
 * The first five docks together (T-059), each person on a device of their own, on the real server.
 * The server's side of it, with a whole evening and somebody who means harm, is
 * `apps/api/src/first-docks.test.ts`. All names are made up.
 */

const FIVE = 'menu,qr,orders,tables,kitchen';
const SOON = { timeout: 10_000 };
test.use({ actionTimeout: 10_000 });

const newPage = async (browser: Browser, viewport = { width: 390, height: 844 }) =>
  (await browser.newContext({ viewport })).newPage();

/** Tables of these names, and what the printed code of the first one opens. */
async function addTables(page: Page, ...names: string[]): Promise<string> {
  const tables = names.map((name) => ({
    ...{ id: randomUUID() as string, name },
    ...{ sectionId: null, seats: 4 },
  }));
  await post(page, '/api/docks/tables/tables', { id: randomUUID(), sections: [], tables });
  const code = await page.evaluate(
    async ([placeId, id]) => {
      const res = await fetch('/api/docks/qr/places/codes', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-record-id': id ?? '' },
        body: JSON.stringify({ placeIds: [placeId] }),
      });
      return ((await res.json()) as { codes: { code: string }[] }).codes[0]?.code;
    },
    [tables[0]?.id, randomUUID()],
  );
  return `${DINER}/#/d/qr/view/${code}`;
}

const inCart = async (diner: Page, name: string) => {
  await button(diner, new RegExp(name)).click();
  await button(diner, /Add to the cart/).click();
};
const send = async (diner: Page) => {
  await button(diner, /in the cart/).click();
  await button(diner, 'Send to your waiter').click();
};
const ticket = (page: Page) =>
  page.getByRole('list', { name: 'Tickets' }).getByRole('listitem', { name: /^T1/ });

test('table dining, from the scan to the freed table, on five devices', async ({
  page: waiter,
  browser,
}) => {
  test.setTimeout(240_000);
  const r = await setUp(waiter, FIVE);
  await addMenu(waiter);
  const address = await addTables(waiter, 'T1', 'T2');
  const [tablet, till] = [
    await newPage(browser, { width: 1024, height: 768 }),
    await newPage(browser),
  ];
  await setUpAnother(tablet, r, 'Kitchen tablet');
  await signIn(tablet, KITCHEN);
  await expect(heading(tablet, 'Nothing to cook')).toBeVisible();
  await setUpAnother(till, r, 'Counter');
  await signIn(till, CASHIER);
  await signIn(waiter, WAITER);

  // Two guests scan the code and share one cart.
  const [one, two] = [await phoneAt(browser, address), await phoneAt(browser, address)];
  await inCart(one, 'Masala dosa');
  await inCart(two, 'Filter coffee');
  await expect(button(one, /2 dishes in the cart/)).toBeVisible(SOON);
  await send(two);
  // Nothing reaches the kitchen before the waiter has said yes.
  await go(waiter, '#/d/qr/orders');
  await expect(button(waiter, 'Accept the order of T1')).toBeVisible(SOON);
  await expect(ticket(tablet)).toHaveCount(0);
  await button(waiter, 'Accept the order of T1').click();
  await button(one, /Your orders/).click();
  await expect(one.getByText('Accepted', { exact: true })).toBeVisible(SOON);

  // The cook sees it, makes it, and the waiter and the guests are told.
  await expect(ticket(tablet)).toContainText('Masala dosa', SOON);
  await expect(ticket(tablet)).toContainText('Filter coffee');
  await ticket(tablet)
    .getByRole('button', { name: /^Start: / })
    .click();
  await expect(one.getByText('Being made', { exact: true }).first()).toBeVisible(SOON);
  await ticket(tablet)
    .getByRole('button', { name: /^Ready: / })
    .click();
  await expect(two.getByText('Ready', { exact: true }).first()).toBeVisible(SOON);
  await accessible(tablet, '30-five-kitchen');

  // More, taken by the waiter this time.
  await nav(waiter, 'Floor');
  await button(waiter, /T1/).or(link(waiter, /T1/)).first().click();
  const card = waiter.getByRole('region', { name: 'Table T1' });
  await expect(card).toContainText('₹185', SOON);
  await button(waiter, 'Take order').click();
  await button(waiter, 'Add Medu vada').click();
  await button(waiter, /item/).click();
  await button(waiter, /^Send/).click();
  await expect(waiter.getByText('Order taken')).toBeVisible();
  await button(waiter, 'Back to T1').click();
  await expect(card).toContainText('₹260', SOON);
  const vada = ticket(tablet).filter({ hasText: 'Medu vada' });
  await expect(vada).toBeVisible(SOON);
  await vada.getByRole('button', { name: /^Start: / }).click();
  await vada.getByRole('button', { name: /^Ready: / }).click();

  // Both are carried out, and the board is empty again.
  for (let left = 2; left > 0; left--) {
    await go(waiter, '#/d/orders/open');
    const orders = waiter.getByRole('list', { name: 'Orders' }).getByRole('link', { name: /T1/ });
    await expect(orders).toHaveCount(2);
    await orders.nth(left - 1).click();
    await button(waiter, 'Mark served').click();
    await expect(button(waiter, 'Mark served')).toBeHidden();
  }
  await expect(heading(tablet, 'Nothing to cook')).toBeVisible(SOON);

  // The guests ask for the bill. The cashier takes the whole sum of the table in one step.
  await button(two, 'Add more').click();
  await button(two, 'Call waiter').click();
  await button(two, 'The bill').click();
  await go(waiter, '#/d/qr/orders');
  await link(waiter, '1 table is calling').click(SOON);
  await button(waiter, "I've got it: T1, The bill").click();
  await button(waiter, 'Done: T1, The bill').click();
  await go(till, '#/d/tables/floor');
  await button(till, /T1/).or(link(till, /T1/)).first().click();
  await button(till, 'Mark ₹260 as paid').click();
  const sheet = till.getByRole('dialog', { name: 'Take ₹260?' });
  await expect(sheet.getByRole('list', { name: 'Not paid' }).getByRole('listitem')).toHaveCount(2);
  await sheet.getByRole('button', { name: 'Cash' }).click();
  await accessible(till, '31-five-settle');
  await sheet.getByRole('button', { name: 'Mark as paid' }).click();
  await expect(sheet).toBeHidden();

  // The waiter frees the table: the phones are told, and the next guests start with nothing.
  await go(waiter, '#/d/tables/floor');
  await button(waiter, /T1/).or(link(waiter, /T1/)).first().click();
  await link(waiter, 'Free table').click();
  await button(waiter, 'Mark free').click();
  for (const guest of [one, two]) {
    await expect(heading(guest, 'This visit has ended')).toBeVisible(SOON);
  }
  const next = await phoneAt(browser, address);
  await expect(button(next, /in the cart/)).toBeHidden();
  await expect(button(next, /Your orders/)).toBeHidden();
  await go(waiter, '#/d/orders/open');
  await expect(waiter.getByRole('link', { name: /T1/ })).toHaveCount(0);
  for (const p of [tablet, till, one, two, next]) await p.context().close();
});

test('each feature switched off during a meal: open first, its buttons go, nothing is lost', async ({
  page: owner,
  browser,
}) => {
  test.setTimeout(300_000);
  const r = await setUp(owner, FIVE);
  await addMenu(owner);
  const address = await addTables(owner, 'T1', 'T2');
  const waiter = await newPage(browser);
  await setUpAnother(waiter, r, 'Phone');
  await signIn(waiter, WAITER);
  const guest = await phoneAt(browser, address);
  await inCart(guest, 'Masala dosa');
  await send(guest);
  await go(waiter, '#/d/qr/orders');
  await button(waiter, 'Accept the order of T1').click(SOON);
  await expect(guest.getByText('Accepted', { exact: true })).toBeVisible(SOON);
  await button(guest, 'Add more').click();
  await inCart(guest, 'Filter coffee');
  await send(guest);
  await expect(button(waiter, 'Accept the order of T1')).toBeVisible(SOON);

  /** The ways into a feature from home, for the waiter. */
  const waysInto = async (page: string) => {
    await go(waiter, '#/');
    await expect(heading(waiter, WAITER.name)).toBeVisible();
    return waiter.locator(`a[href^="${page.slice(0, page.lastIndexOf('/'))}/"]`);
  };
  for (const { feature, open, page } of [
    { feature: 'QR Ordering', open: true, page: '#/d/qr/orders' },
    { feature: 'Orders', open: true, page: '#/d/orders/open' },
    { feature: 'Tables', open: true, page: '#/d/tables/floor' },
    { feature: 'Kitchen', open: true, page: '#/d/kitchen/board' },
    { feature: 'Menu', open: false, page: '#/d/menu/sold-out' },
  ]) {
    await expect(await waysInto(page), feature).not.toHaveCount(0, SOON);
    await go(owner, '#/settings/features');
    await owner.getByRole('switch', { name: feature, exact: true }).click();
    const sheet = owner.getByRole('dialog');
    await sheet.getByRole('button', { name: 'Switch off', exact: true }).click();
    // What is open comes first, by name. Menu has nothing open, and says what stops with it.
    if (open) {
      await expect(sheet.getByRole('list', { name: 'Still open' })).toContainText('T1');
    } else await expect(sheet).toContainText('Also stops: QR Ordering');
    await accessible(owner, `32-off-${feature.replace(' ', '-')}`);
    await sheet.getByRole('button', { name: 'Switch off anyway' }).click();
    await expect(sheet).toBeHidden();
    // A person would not be this quick, and notices of several features would lie on the next sheet.
    await button(owner, 'Dismiss').click();

    // The waiter's phone is told: the way there goes, and the address leads home.
    await expect(await waysInto(page), feature).toHaveCount(0, SOON);
    await go(waiter, page);
    await expect(heading(waiter, WAITER.name)).toBeVisible();
    // The owner can still read what was there, and is offered nothing that would be refused.
    await go(owner, page);
    await expect(
      owner.getByRole('status').filter({ hasText: 'switched off' }),
      feature,
    ).toBeVisible(SOON);
    await expect(owner.locator('main')).toContainText(open ? 'T1' : 'Masala dosa');
    await expect(
      owner
        .locator('main')
        .getByRole('button', {
          name: /^(Accept|Take order|New|Mark|Start|Ready|Seat)/,
          disabled: false,
        }),
      feature,
    ).toHaveCount(0);

    await go(owner, '#/settings/features');
    await owner.getByRole('switch', { name: feature, exact: true }).click();
    await expect(owner.getByRole('switch', { name: feature, exact: true })).toBeChecked();
    await expect(await waysInto(page), feature).not.toHaveCount(0, SOON);
  }

  // After all of it, the order that waited is still there, and the first one has kept its sum.
  await go(waiter, '#/d/qr/orders');
  await button(waiter, 'Accept the order of T1').click(SOON);
  await expect(guest.getByText('Accepted', { exact: true })).toHaveCount(2, SOON);
  await go(waiter, '#/d/tables/floor');
  await button(waiter, /T1/).or(link(waiter, /T1/)).first().click();
  await expect(waiter.getByRole('region', { name: 'Table T1' })).toContainText('₹185', SOON);
  for (const p of [waiter, guest]) await p.context().close();
});

test('a device that goes to another restaurant shows nothing of the first, also without internet', async ({
  page,
}) => {
  test.setTimeout(180_000);
  const HIDDEN = ['Masala dosa', 'Hidden corner', 'Guest of the first'];
  await setUp(page, FIVE);
  await addMenu(page);
  await addTables(page, 'Hidden corner');
  await signIn(page, WAITER);
  // Everything it keeps for working offline: the floor, an order, the board, the menu.
  await nav(page, 'Floor');
  await button(page, /Hidden corner/).click();
  await button(page, /^Seat/).click();
  await button(page, 'Take order').click();
  await button(page, 'Add Masala dosa').click();
  await button(page, /item/).click();
  await button(page, /^Send/).click();
  await expect(page.getByText('Order taken')).toBeVisible();
  const SCREENS = ['#/d/tables/floor', '#/d/orders/open', '#/d/kitchen/board', '#/d/menu/sold-out'];
  for (const screen of SCREENS) {
    await go(page, screen);
    await expect(page.getByText(/Hidden corner|Masala dosa/).first()).toBeVisible(SOON);
  }

  /** Every database of this browser as text. Records are kept locked, so no words can be read. */
  const kept = () =>
    page.evaluate(async () => {
      const wait = <T>(asked: IDBRequest<T>) =>
        new Promise<T>((done, failed) => {
          asked.onsuccess = () => done(asked.result);
          asked.onerror = () => failed(asked.error ?? new Error('Not read'));
        });
      let text = JSON.stringify({ ...localStorage, ...sessionStorage });
      for (const { name } of await indexedDB.databases()) {
        const db = await wait(indexedDB.open(name ?? ''));
        for (const store of db.objectStoreNames) {
          const rows = await wait(db.transaction(store).objectStore(store).getAll());
          text += JSON.stringify(rows, (_key, value: unknown) =>
            value instanceof ArrayBuffer || ArrayBuffer.isView(value)
              ? new TextDecoder().decode(value as ArrayBuffer)
              : value,
          );
        }
        db.close();
      }
      return text;
    });
  const first = await kept();
  expect(first.length).toBeGreaterThan(100);
  for (const word of HIDDEN) expect(first).not.toContain(word);

  await page.context().clearCookies();
  await page.goto('/');
  await button(page, 'Sign in by email').click();
  await setUp(page, FIVE);
  await signIn(page, WAITER);
  for (const online of [true, false]) {
    await page.context().setOffline(!online);
    for (const screen of SCREENS) {
      await go(page, '#/');
      await expect(heading(page, WAITER.name)).toBeVisible();
      await go(page, screen);
      await expect(page.locator('main')).not.toBeEmpty();
      await page.waitForTimeout(500);
      const shown = await page.locator('body').innerText();
      for (const word of HIDDEN) expect(shown, `${screen} online ${online}`).not.toContain(word);
    }
  }
  await page.context().setOffline(false);
  await signIn(page, OWNER);
});
