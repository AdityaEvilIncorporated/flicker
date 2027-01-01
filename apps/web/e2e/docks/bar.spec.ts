import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import {
  accessible,
  button,
  call,
  CASHIER,
  comeBack,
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

/** A bar from its rules to its month, by each role in a real browser on the real server. */

test.use({ actionTimeout: 10_000 });

const PHONE = { width: 360, height: 780 };
const COMPUTER = { width: 1366, height: 768 };
const TABS = '/#/d/bar/tabs';
const BOTTLES = '/#/d/bar/bottles';
/** All day but for one minute, so that the test can run at any hour. */
const ALL_DAY = { from: 300, to: 299 };

async function checked(page: Page, name: string) {
  await page.setViewportSize(COMPUTER);
  await accessible(page, `bar-${name}-1366`);
  await page.setViewportSize(PHONE);
  await accessible(page, `bar-${name}-360`);
}
const list = (page: Page, name: string) => page.getByRole('list', { name, exact: true });
const row = (page: Page, in_: string, name: string) =>
  list(page, in_).getByRole('listitem').filter({ hasText: name });
const more = (page: Page, drink: string) => button(page, `More ${drink}`).click();
const pin = async (page: Page, who: typeof MANAGER) => {
  await page.getByLabel('Manager', { exact: true }).selectOption({ label: who.name });
  for (const digit of who.pin) await button(page, digit).click();
};
const rules = (hours: object | null) => ({
  ...{ legalAge: 25, hours: Array(7).fill(hours), taxInside: false, licence: null },
});
const drink = (name: string, body: object) => ({ name, kind: 'spirit', taxBp: 2000, ...body });

/** A bar with two drinks, 2 bottles of whisky and its owner at the till. */
async function bar(page: Page, docks = 'bar') {
  await page.setViewportSize(PHONE);
  const r = await setUp(page, docks);
  await post(page, '/api/docks/bar/rules', rules(ALL_DAY));
  const whisky = randomUUID();
  await post(
    page,
    `/api/docks/bar/drinks/${whisky}`,
    drink('Test whisky', {
      bottleMl: 750,
      sizes: [
        { id: randomUUID(), name: 'Peg', ml: 30, pricePaise: 18_000 },
        { id: randomUUID(), name: 'Large', ml: 60, pricePaise: 34_000 },
      ],
    }),
  );
  await post(
    page,
    `/api/docks/bar/drinks/${randomUUID()}`,
    drink('Mojito', {
      ...{ kind: 'other', bottleMl: null },
      sizes: [{ id: randomUUID(), name: 'Glass', ml: null, pricePaise: 38_000 }],
    }),
  );
  await post(page, '/api/docks/bar/bottles', { kind: 'received', drinkId: whisky, bottles: 2 });
  return { ...r, whisky };
}

test('an owner sets the rules, and a manager the drinks and bottles', async ({ page }) => {
  test.setTimeout(240_000);
  await page.setViewportSize(PHONE);
  await setUp(page, 'bar');
  await page.goto(TABS);
  await expect(page.getByText('First set the legal age')).toBeVisible();
  await checked(page, 'not-set');
  await link(page, 'Bar rules').click();
  await expect(button(page, 'Save bar rules')).toBeDisabled();
  await page.getByLabel('State', { exact: true }).selectOption({ label: 'Maharashtra' });
  await expect(page.getByText('Maharashtra: 25, and 21 for beer, as far as we know')).toBeVisible();
  await page.getByLabel('Guests must be at least').fill('25');
  await page.getByLabel('Monday from').fill('05:00');
  await page.getByLabel('Monday to').fill('04:59');
  await button(page, 'Same as Monday every day').click();
  await checked(page, 'rules');
  await button(page, 'Save bar rules').click();

  await expect(heading(page, 'Drinks')).toBeVisible();
  await link(page, 'Add a drink').or(button(page, 'Add a drink')).click();
  await page.getByLabel('Name', { exact: true }).fill('Test whisky');
  await page.getByLabel(/^State tax/).fill('20');
  await page.getByLabel('Price').nth(0).fill('180');
  await expect(button(page, 'Save drink')).toBeDisabled();
  await page.getByLabel('Price').nth(1).fill('340');
  await checked(page, 'drink');
  await button(page, 'Save drink').click();
  await expect(link(page, /^Test whisky/)).toContainText('Peg ₹180, Large ₹340');
  await checked(page, 'drinks');

  await page.goto('/#/d/bar/rules');
  const day = new Date(Date.now() + 40 * 86_400_000).toISOString().slice(0, 10);
  await page.getByLabel('Day', { exact: true }).fill(day);
  await page.getByLabel('Why').fill('Republic Day');
  await button(page, 'Add dry day').click();
  await expect(row(page, 'Dry days to come', 'Republic Day')).toBeVisible();
  await checked(page, 'dry-days');
  await button(page, 'Remove Republic Day').click();
  await expect(button(page, 'Remove Republic Day')).toBeHidden();

  await signIn(page, MANAGER);
  await go(page, '#/');
  await expect(link(page, /^Bottles/)).toBeVisible();
  await page.goto('/#/d/bar/rules');
  await expect(heading(page, 'Bar rules')).toBeHidden();
  await page.goto(BOTTLES);
  await expect(row(page, 'Bottles', 'Test whisky')).toContainText('Never counted');
  await link(page, 'Bottles came in').click();
  await page.getByLabel('Drink').selectOption({ label: 'Test whisky' });
  await page.getByLabel('How many bottles').fill('3');
  await checked(page, 'received');
  await button(page, 'Add bottles').click();
  await expect(row(page, 'Bottles', 'Test whisky')).toContainText('3 bottles');
  await link(page, 'Spilled or broken').click();
  await page.getByLabel('Drink').selectOption({ label: 'Test whisky' });
  await button(page, 'A whole bottle, 750 ml').click();
  await button(page, 'Broken').click();
  await checked(page, 'spilled');
  await button(page, 'Save').click();
  await expect(row(page, 'Bottles', 'Test whisky')).toContainText('2 bottles');
});

test('a tab from the first peg to its void bill, by waiter, manager and cashier', async ({
  page,
}) => {
  test.setTimeout(300_000);
  await bar(page);
  await signIn(page, WAITER);
  await go(page, '#/');
  await expect(link(page, /^Bar bills/)).toBeHidden();
  await expect(link(page, /^Bottles/)).toBeHidden();
  await page.goto(TABS);
  await expect(page.getByText('No open tabs')).toBeVisible();
  await checked(page, 'empty');
  await button(page, 'New tab').click();
  await more(page, 'Test whisky Peg');
  await more(page, 'Test whisky Peg');
  await more(page, 'Mojito Glass');
  await expect(button(page, 'Give it a name')).toBeDisabled();
  await page.getByLabel('Name', { exact: true }).fill('Window seat');
  // Nobody pours before somebody looked at the age.
  await expect(button(page, 'Confirm the age')).toBeDisabled();
  await page.getByLabel(/^Everyone drinking is 25 or older/).check();
  await checked(page, 'new-tab');
  await button(page, 'Open tab, 3 drinks, ₹888').click();
  await expect(heading(page, 'Window seat')).toBeVisible();
  await expect(page.getByText(/^Ravi confirmed .* that everyone is 25 or older/)).toBeVisible();
  await expect(page.getByText('State tax 20%')).toBeVisible();
  await expect(button(page, /^Make bill/)).toBeHidden();
  await button(page, 'Add drinks').click();
  await more(page, 'Test whisky Large');
  await button(page, 'Add, 1 drink, ₹408').click();
  await expect(row(page, 'Drinks', 'Test whisky, Large')).toBeVisible();

  await button(page, 'Take off 1 Test whisky, Large').click();
  await button(page, 'Wrong drink').click();
  await checked(page, 'take-off');
  await button(page, 'Ask a manager').click();
  await checked(page, 'take-off-pin');
  await pin(page, { ...MANAGER, pin: '1111' });
  await expect(page.getByRole('alert')).toBeVisible();
  await pin(page, MANAGER);
  await expect(page.getByRole('region', { name: 'Taken off' })).toContainText('Wrong drink');
  await checked(page, 'tab');
  await page.goto(TABS);
  await expect(row(page, 'Open tabs', 'Window seat')).toContainText('₹888');
  await checked(page, 'tabs');

  await signIn(page, CASHIER);
  await page.goto(TABS);
  await link(page, /^Window seat/).click();
  await button(page, 'Make bill, ₹888').click();
  const paper = page.getByRole('region', { name: /^Bill BAR\// });
  await expect(paper).toContainText('Alcohol is outside GST. This is not a GST invoice.');
  await expect(paper).toContainText('State tax 20%');
  await expect(button(page, '₹888 received')).toBeDisabled();
  await button(page, 'More than one').click();
  await page.getByLabel('Cash', { exact: true }).fill('500');
  await expect(page.getByText('₹388 left')).toBeVisible();
  await page.getByLabel('UPI', { exact: true }).fill('388');
  await checked(page, 'pay');
  await button(page, '₹888 received').click();
  await expect(paper).toContainText('Paid by cash');
  await expect(button(page, '₹888 received')).toBeHidden();
  await checked(page, 'paid');
  await page.goto(TABS);
  await expect(page.getByText('No open tabs')).toBeVisible();

  await page.goto('/#/d/bar/bills');
  await expect(link(page, 'State tax of a month')).toBeHidden();
  await link(page, /^BAR\/.*000001/).click();
  await button(page, 'Make void').click();
  await button(page, 'Wrong tab').click();
  await button(page, 'Ask a manager').click();
  await pin(page, MANAGER);
  // The name went when the bill was paid, and the drinks are there to be put right.
  await expect(row(page, 'Drinks', 'Mojito')).toBeVisible();
  await button(page, 'Make bill, ₹888').click();
  await button(page, 'UPI').click();
  await button(page, '₹888 received').click();
  await expect(page.getByText('Paid by UPI')).toBeVisible();
  await page.goto('/#/d/bar/bills');
  await expect(row(page, 'Bills', '000001')).toContainText('Void');
  await expect(row(page, 'Bills', '000002')).not.toContainText('Not paid');
  await checked(page, 'bills');

  await signIn(page, MANAGER);
  await page.goto('/#/d/bar/bills/month');
  await expect(page.getByRole('region', { name: 'Month' })).toContainText('₹888');
  await expect(page.getByRole('region', { name: 'State tax' })).toContainText('₹148.00');
  await checked(page, 'month');
  await page.goto(BOTTLES);
  await expect(row(page, 'Bottles', 'Test whisky')).toContainText('1 bottle and 690 ml open');
  await link(page, 'Count').click();
  await page.getByLabel('Test whisky, closed bottles').fill('1');
  await page.getByLabel('Test whisky, ml in open bottles').fill('600');
  await expect(page.getByText('90 ml missing, 3× Peg')).toBeVisible();
  await checked(page, 'count');
  await button(page, /^Save count/).click();
  await expect(row(page, 'Bottles', 'Test whisky')).toContainText('90 ml missing');
  await checked(page, 'bottles');
  await link(page, /^Test whisky/).click();
  await expect(page.getByText(/^should be there now/)).toBeVisible();
  await checked(page, 'bottle');

  await signIn(page, KITCHEN);
  await go(page, '#/');
  await expect(link(page, /^Bar tabs/)).toBeHidden();
  await page.goto(TABS);
  await expect(heading(page, 'Bar tabs')).toBeHidden();
});

test('a round without internet is kept and sent once, and the bar closes on time', async ({
  page,
  context,
}) => {
  test.setTimeout(240_000);
  const { tenantId, whisky } = await bar(page, 'bar,tables,orders');
  await signIn(page, WAITER);
  await page.goto(TABS);
  await expect(page.getByText('No open tabs')).toBeVisible();
  await context.setOffline(true);
  await button(page, 'New tab').click();
  await page.getByLabel(/^Name/).fill('Arjun');
  await more(page, 'Test whisky Peg');
  await page.getByLabel(/^Everyone drinking/).check();
  await button(page, /^Open tab, 1 drink/).click();
  await expect(heading(page, 'Arjun')).toBeVisible();
  await expect(page.getByText(/Not sent yet/)).toBeVisible();
  await checked(page, 'offline-tab');
  await button(page, 'Add drinks').click();
  await more(page, 'Mojito Glass');
  await button(page, /^Add, 1 drink/).click();
  await expect(row(page, 'Drinks', 'Mojito')).toContainText('Not sent yet');
  await page.goto(TABS);
  await expect(row(page, 'Open tabs', 'Arjun')).toContainText('2 drinks');
  await checked(page, 'offline');
  await context.setOffline(false);
  await comeBack(page);
  await expect(page.getByText('Synced')).toBeVisible({ timeout: 60_000 });
  const now = (await call(page, '/api/docks/bar/now')) as {
    tabs: { lines: unknown[] }[];
  };
  expect(now.tabs).toHaveLength(1);
  expect(now.tabs[0]?.lines).toHaveLength(2);

  // Closing time: nobody can pour, not even the owner, and the tab is not forgotten.
  await signIn(page, OWNER);
  await post(page, '/api/docks/bar/rules', rules(null));
  await go(page, '#/');
  await expect(link(page, 'The bar is closed and Arjun is still open')).toBeVisible({
    timeout: 20_000,
  });
  await checked(page, 'home');
  await page.goto(TABS);
  await expect(page.getByText('Closed now.')).toBeVisible();
  await link(page, /^Arjun/).click();
  await button(page, 'Add drinks').click();
  await expect(button(page, 'More Mojito Glass')).toBeDisabled();
  await checked(page, 'closed');
  const { bottle } = (await call(page, `/api/docks/bar/bottles/${whisky}`)) as {
    bottle: { ml: number };
  };
  expect(bottle.ml).toBe(1470);

  // Switched to reading only, everything stays there and nothing is sold or billed.
  await lookUp(`/read-only?id=${tenantId}&dock=bar`);
  await signIn(page, OWNER);
  await page.goto(TABS);
  await link(page, /^Arjun/).click();
  await expect(button(page, 'Add drinks')).toBeHidden();
});

test('cash from the bar is in the drawer, until its bill is void', async ({ page }) => {
  test.setTimeout(240_000);
  await bar(page, 'bar,shifts');
  await signIn(page, CASHIER);
  await page.goto('/#/d/shifts/shift');
  await page.getByLabel('Cash in the drawer now').fill('1000');
  await button(page, /^Open with/).click();
  await expect(heading(page, /^Open since/)).toBeVisible();

  const sell = async () => {
    await page.goto(`${TABS}/new`);
    await page.getByLabel('Name', { exact: true }).fill('Arjun');
    await more(page, 'Mojito Glass');
    await page.getByLabel(/^Everyone drinking/).check();
    await button(page, /^Open tab, 1 drink/).click();
    await button(page, 'Make bill, ₹456').click();
    await button(page, 'Cash').click();
    await button(page, '₹456 received').click();
    await expect(page.getByText('Paid by cash')).toBeVisible();
  };
  await sell();
  await button(page, 'Make void').click();
  await button(page, 'Wrong tab').click();
  await button(page, 'Ask a manager').click();
  await pin(page, MANAGER);
  await expect(button(page, 'Make bill, ₹456')).toBeVisible();
  await sell();

  await signIn(page, MANAGER);
  const { shift } = (await call(page, '/api/docks/shifts/now')) as {
    shift: { sums: { cashPaise: number; expectedPaise: number } };
  };
  expect(shift.sums).toMatchObject({ cashPaise: 45_600, expectedPaise: 145_600 });
});
