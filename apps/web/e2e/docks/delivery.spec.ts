import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import {
  accessible,
  add,
  button,
  call,
  CASHIER,
  comeBack,
  go,
  heading,
  item,
  KITCHEN,
  link,
  lookUp,
  MANAGER,
  OWNER,
  post,
  price,
  setUp,
  setUpAnother,
  signIn,
  WAITER,
} from './till';

/** From an order to the door and the cash back, by each role in a real browser on the real server. */

test.use({ actionTimeout: 10_000 });

const PHONE = { width: 360, height: 780 };
const COMPUTER = { width: 1366, height: 768 };
const BOARD = '/#/d/delivery/board';
const RUNS = '/#/d/delivery/runs';
const ADDRESS = '4 Test Lane, second floor';

async function checked(page: Page, name: string) {
  await page.setViewportSize(COMPUTER);
  await accessible(page, `delivery-${name}-1366`);
  await page.setViewportSize(PHONE);
  await accessible(page, `delivery-${name}-360`);
}
const region = (page: Page, name: string) => page.getByRole('region', { name, exact: true });
const phoneNumber = () => `9${String(Math.floor(Math.random() * 1e9)).padStart(9, '0')}`;

async function counter(page: Page, docks = 'delivery') {
  await page.setViewportSize(PHONE);
  return setUp(page, docks);
}

test('a cashier sends a phone order with a rider, who brings the cash back', async ({
  page,
  browser,
}) => {
  test.setTimeout(240_000);
  const r = await counter(page);
  const context = await browser.newContext({ viewport: PHONE });
  const rider = await context.newPage();
  await setUpAnother(rider, r, 'Rider phone');
  await rider.goto('/');
  await signIn(rider, WAITER);
  await rider.goto(RUNS);
  await expect(rider.getByText('Nothing to deliver')).toBeVisible();
  await checked(rider, 'no-runs');

  await signIn(page, CASHIER);
  await page.goto(BOARD);
  await expect(page.getByText('Nothing to deliver right now')).toBeVisible();
  await checked(page, 'empty');
  await link(page, 'Add a delivery').click();
  const number = phoneNumber();
  await page.getByLabel('Mobile').fill('98');
  await page.getByLabel('Name').fill('Gita');
  await page.getByLabel('Order total').fill('280');
  await expect(button(page, 'Add delivery')).toBeDisabled();
  await page.getByLabel('Mobile').fill(number);
  await page.getByLabel(/^Address/).fill(ADDRESS);
  await page.getByLabel('Items').fill('2 Masala Dosa\nFilter coffee');
  await expect(page.getByLabel('To collect')).toHaveValue('280');
  await checked(page, 'new');
  await button(page, 'Add delivery').click();
  await expect(heading(page, 'Gita')).toBeVisible();
  await expect(page.getByText(ADDRESS)).toBeVisible();
  await button(page, 'Show number').click();
  await expect(link(page, `+91${number}`)).toBeVisible();
  await expect(button(page, 'Tick what is in the packet')).toBeDisabled();
  await page.getByLabel('2 Masala Dosa').click();
  await expect(page.getByLabel('2 Masala Dosa')).toBeChecked();
  await page.getByLabel('1 Filter coffee').click();
  await checked(page, 'packing');
  await button(page, 'Packed').click();
  await button(page, 'Send out').click();
  await expect(button(page, 'The app’s rider')).toBeHidden();
  await checked(page, 'send');
  await button(page, 'Ravi').click();
  await expect(page.getByText(/^With Ravi, taken/)).toBeVisible();
  await page.goto(BOARD);
  await expect(region(page, 'With Ravi')).toContainText('Collect ₹280');
  await checked(page, 'board');

  // It comes up on the rider's phone by itself.
  const run = region(rider, 'Gita').or(region(rider, 'Delivery'));
  await expect(run).toContainText(ADDRESS);
  await expect(link(rider, 'Call')).toHaveAttribute('href', `tel:+91${number}`);
  await checked(rider, 'run');
  await button(rider, 'Delivered').click();
  await rider.getByLabel('Cash you took').fill('270');
  await expect(rider.getByText('₹280 was to be collected')).toBeVisible();
  await checked(rider, 'delivered');
  await button(rider, 'Delivered, ₹270 in cash').click();
  await expect(rider.getByText('Cash on you. Hand it in at the counter.')).toBeVisible();
  await expect(rider.getByText(ADDRESS)).toBeHidden();
  await expect(rider.getByText(number)).toBeHidden();
  await expect(region(rider, 'Done today')).toContainText('₹270');
  await checked(rider, 'done');
  await rider.reload();
  await signIn(rider, WAITER).catch(() => undefined);
  await rider.goto(RUNS);
  await expect(region(rider, 'Done today')).toBeVisible();
  await expect(rider.getByText(ADDRESS)).toBeHidden();

  await page.goto('/#/d/delivery/cash');
  await checked(page, 'cash');
  await button(page, /^Ravi/).click();
  await page.getByLabel('Cash you counted').fill('260');
  await expect(button(page, 'Take ₹260')).toBeDisabled();
  await page.getByLabel('Why is it ₹10 less?').fill('Bought petrol');
  await checked(page, 'hand-in');
  await button(page, 'Take ₹260').click();
  await expect(page.getByText('No rider has cash')).toBeVisible();
  await expect(region(page, 'Handed in')).toContainText('₹270 was expected: Bought petrol');
  await expect(rider.getByText('Cash on you. Hand it in at the counter.')).toBeHidden();

  // The same person calls again.
  await page.goto(`${BOARD}/new`);
  await page.getByLabel('Mobile').fill(number);
  await expect(page.getByLabel(/^Address/)).toHaveValue(ADDRESS);
  await expect(page.getByLabel('Name')).toHaveValue('Gita');
  await context.close();
});

test('a rider without internet ends a run, and it arrives once', async ({ page, browser }) => {
  test.setTimeout(240_000);
  const r = await counter(page);
  const context = await browser.newContext({ viewport: PHONE });
  const rider = await context.newPage();
  await setUpAnother(rider, r, 'Rider phone');
  await rider.goto('/');
  await signIn(rider, WAITER);
  await rider.goto(RUNS);

  await page.goto(`${BOARD}/new`);
  await page.getByLabel('Name').fill('Gita');
  await page.getByLabel(/^Address/).fill(ADDRESS);
  await page.getByLabel('Order total').fill('150');
  await button(page, 'Add delivery').click();
  await button(page, 'Packed').click();
  await button(page, 'Send out').click();
  await button(page, 'Ravi').click();
  await expect(rider.getByText(ADDRESS)).toBeVisible();

  await context.setOffline(true);
  await comeBack(rider);
  await expect(rider.getByText('What you save here sends by itself later.')).toBeVisible({
    timeout: 60_000,
  });
  await button(rider, 'Delivered').click();
  await button(rider, 'Delivered, ₹150 in cash').click();
  await expect(rider.getByText(ADDRESS)).toBeHidden();
  await expect(rider.getByText('Cash on you. Hand it in at the counter.')).toBeVisible();
  await checked(rider, 'offline');
  await context.setOffline(false);
  await comeBack(rider);
  await expect(page.getByText('Delivered, ₹150 in cash')).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText('Delivered, ₹150 in cash')).toHaveCount(1);
  await expect(rider.getByText('What you save here sends by itself later.')).toBeHidden();
  await expect(rider.getByText(ADDRESS)).toBeHidden();

  // The wrong button: it goes back to the rider, and the cash does not count.
  await button(page, 'It was not delivered').click();
  await expect(rider.getByText(ADDRESS)).toBeVisible();
  await button(rider, 'Came back').click();
  await button(rider, 'Nobody there').click();
  await checked(rider, 'came-back');
  await button(rider, 'Bring it back').click();
  await expect(page.getByText('Came back: Nobody there')).toBeVisible();
  await checked(page, 'history');
  await button(page, 'Cancel delivery').click();
  await button(page, 'The guest cancelled it').click();
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel delivery' }).click();
  await expect(page.getByText('Cancelled: The guest cancelled it')).toBeVisible();
  await context.close();
});

test('orders of an app, also without internet, and its payout beside the log', async ({
  page,
  context,
}) => {
  test.setTimeout(240_000);
  const r = await counter(page);
  await signIn(page, MANAGER);
  const addOne = async (number: string, total: string) => {
    await page.goto(`${BOARD}/new`);
    await button(page, 'An app').click();
    await page.getByLabel('App', { exact: true }).fill('Sample App');
    await page.getByLabel('Order number').fill(number);
    await page.getByLabel('Order total').fill(total);
    await button(page, 'Add delivery').click();
  };
  await addOne('#p1', '100');
  await expect(heading(page, 'Sample App P1')).toBeVisible();
  await button(page, 'Packed').click();
  await button(page, 'Send out').click();
  await button(page, 'The app’s rider').click();
  await expect(page.getByText(/^With the app’s rider, taken/)).toBeVisible();
  await addOne('P1', '100');
  await expect(page.getByRole('alert')).toContainText('in the log already');
  await checked(page, 'app-twice');
  await addOne('P2', '200');
  await expect(heading(page, 'Sample App P2')).toBeVisible();
  await link(page, 'Change details').click();
  await page.getByLabel('Order total').fill('210');
  await checked(page, 'change');
  await button(page, 'Save').click();
  await expect(page.getByText('₹210').first()).toBeVisible();

  await page.goto(BOARD);
  await expect(link(page, /P2/)).toBeVisible();
  await context.setOffline(true);
  await comeBack(page);
  await expect(page.getByText('You can still add an app’s order.')).toBeVisible({
    timeout: 60_000,
  });
  await go(page, '#/d/delivery/board/new');
  await button(page, 'An app').click();
  await page.getByLabel('App', { exact: true }).fill('Sample App');
  await page.getByLabel('Order number').fill('P3');
  await page.getByLabel('Order total').fill('300');
  await button(page, 'Add delivery').click();
  await expect(region(page, 'On this device only')).toContainText('Sample App P3');
  await checked(page, 'board-offline');
  await context.setOffline(false);
  await comeBack(page);
  await expect(region(page, 'To pack')).toContainText('Sample App P3', { timeout: 60_000 });
  await expect(region(page, 'On this device only')).toBeHidden();
  await link(page, 'All deliveries').click();
  await expect(page.getByRole('list', { name: 'Deliveries' }).getByRole('listitem')).toHaveCount(3);
  await checked(page, 'all');

  await page.goto('/#/d/delivery/payouts');
  await expect(page.getByText('No payouts checked yet')).toBeVisible();
  await link(page, 'Check a payout').click();
  await page.getByLabel('App', { exact: true }).fill('sample app');
  const today = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
  await page.getByLabel('To', { exact: true }).fill(today);
  await page.locator('input[type=file]').setInputFiles({
    ...{ name: 'payout.csv', mimeType: 'text/csv' },
    buffer: Buffer.from(
      'Order ID,Order Value,Net Payout\nP1,100,75\nP2,200,150\nP9,50,40\nTotal,,265\n',
    ),
  });
  await expect(page.getByText('3 orders, ₹350')).toBeVisible();
  await expect(page.getByText('Line 5 is no order and is left out.')).toBeVisible();
  await checked(page, 'payout-file');
  await button(page, 'Compare').click();
  await expect(page.getByText('3 orders to check')).toBeVisible();
  await expect(region(page, 'Missing')).toContainText('P3');
  await expect(region(page, 'Different')).toContainText('Your log says ₹210');
  await expect(region(page, 'Extra')).toContainText('P9');
  await checked(page, 'payout');
  await page.goto('/#/d/delivery/payouts/new');
  await button(page, 'Type it').click();
  await page.getByLabel('App', { exact: true }).fill('Sample App');
  await page.getByLabel('To', { exact: true }).fill(today);
  await page.getByLabel('Orders').fill('P1 100\nP2 210\nP3 300');
  await checked(page, 'payout-typed');
  await button(page, 'Compare').click();
  await expect(page.getByText('Every order is there')).toBeVisible();
  await button(page, 'Remove this payout').click();
  await button(page, 'Remove').click();
  await expect(page.getByRole('list', { name: 'Payouts' }).getByRole('listitem')).toHaveCount(1);
  await checked(page, 'payouts');

  // Who packs sees what goes in, and nothing about customers or money.
  await signIn(page, KITCHEN);
  await go(page, '#/');
  await expect(link(page, /^Deliveries/)).toBeVisible();
  for (const name of [/^My runs/, /^Riders’ cash/, /^App payouts/]) {
    await expect(link(page, name)).toBeHidden();
  }
  await page.goto(BOARD);
  await expect(link(page, /P3/)).toBeVisible();
  await expect(page.getByText('₹')).toHaveCount(0);
  await expect(link(page, 'Add a delivery')).toBeHidden();
  await checked(page, 'cook-board');
  await link(page, /P3/).click();
  await expect(page.getByText('₹')).toHaveCount(0);
  await button(page, 'Packed').click();
  await expect(page.getByText(/^Packed, taken/)).toBeVisible();
  await expect(button(page, 'Send out')).toBeHidden();

  await signIn(page, CASHIER);
  await go(page, '#/');
  await expect(link(page, /^Riders’ cash/)).toBeVisible();
  await expect(link(page, /^App payouts/)).toBeHidden();

  // Read-only: what was taken still goes out, and nothing new comes in.
  await lookUp(`/read-only?id=${r.tenantId}&dock=delivery`);
  await signIn(page, OWNER);
  await page.goto(BOARD);
  await expect(link(page, 'Add a delivery')).toBeHidden();
  await link(page, /P3/).click();
  await button(page, 'Send out').click();
  await button(page, 'The app’s rider').click();
  await expect(page.getByText(/^With the app’s rider, taken/)).toBeVisible();
});

test('an order taken on the order pad is in the deliveries, with the way to its address', async ({
  page,
}) => {
  test.setTimeout(240_000);
  await counter(page, 'menu,orders,delivery');
  const [categoryId, taxId] = [randomUUID(), randomUUID()];
  await post(page, '/api/docks/menu/categories', { id: categoryId, record: { name: 'Tiffin' } });
  const tax = { name: 'GST 5%', taxClass: 'gst_5' };
  await post(page, '/api/docks/menu/taxes', { id: taxId, record: tax });
  const idli = item(categoryId, taxId, 'Idli', {
    ...price(6000),
    channels: ['dine_in', 'delivery'],
  });
  await post(page, '/api/docks/menu/items', { id: randomUUID(), record: idli });
  await signIn(page, CASHIER);
  await page.goto('/#/d/orders/pad');
  await add(page, 'Idli');
  await page.goto('/#/d/orders/pad/cart');
  await button(page, 'Delivery').click();
  await checked(page, 'pad');
  await button(page, 'Send order').click();
  await link(page, 'See the order').click();
  await link(page, /Add the address/).click();
  await expect(page.getByText('No address yet.')).toBeVisible();
  await link(page, 'Change details').click();
  await page.getByLabel('Name').fill('Gita');
  await page.getByLabel(/^Address/).fill(ADDRESS);
  await expect(page.getByLabel('Order total')).toBeHidden();
  await button(page, 'Save').click();
  await expect(page.getByText(ADDRESS)).toBeVisible();
  await expect(page.getByLabel('1 Idli')).toBeVisible();
  await expect(button(page, 'Cancel delivery')).toBeHidden();
  await checked(page, 'from-orders');
  await link(page, 'Open the order').click();
  await expect(heading(page, /^Delivery /)).toBeVisible();
  await expect(link(page, /To pack/)).toBeVisible();
  await checked(page, 'order-part');
});
