import { expect, test, type Page } from '@playwright/test';
import {
  accessible,
  button,
  CASHIER,
  comeBack,
  heading,
  link,
  MANAGER,
  post,
  setUp,
  signIn,
  WAITER,
} from './till';

/** Scratch cards, streaks and friends in a real browser on the real server, by everybody who uses them. */

test.use({ actionTimeout: 10_000 });

const DINER = 'http://127.0.0.1:4174';
const PHONE = { width: 360, height: 780 };
const prizes = '/#/d/games/prizes';
const setup = '/#/d/games/setup';
const GAMES = '/api/docks/games';

const TAX = {
  regime: 'regular',
  typedTaxClass: 'gst_5',
  roundToRupee: true,
  discountLimitPercent: 10,
  serviceCharge: null,
};
const game = () => ({
  ...{ id: crypto.randomUUID(), gameId: crypto.randomUUID(), active: true },
  ...{ budgetPaise: 100_000, prizeDays: 30 },
});
const prize = (name: string, costPaise = 2_000) => ({ id: crypto.randomUUID(), name, costPaise });
/** Every card wins. */
const SCRATCH = () => ({
  ...{ ...game(), kind: 'scratch' },
  prizes: [{ ...prize('A free masala chai'), chance: 1000 }],
});

async function checked(page: Page, name: string) {
  await page.setViewportSize({ width: 1366, height: 768 });
  await accessible(page, `games-${name}-1366`);
  await page.setViewportSize(PHONE);
  await accessible(page, `games-${name}-360`);
}
async function makeBill(page: Page, rupees: string) {
  await page.goto('/#/d/billing/bills');
  await page.goto('/#/d/billing/bills/new');
  await page.getByLabel('Item', { exact: true }).fill('Thali');
  await page.getByLabel('Price', { exact: true }).fill(rupees);
  await button(page, 'Add item').click();
  await button(page, /^Make bill for/).click();
  await expect(page.getByRole('region', { name: /^Bill / })).toBeVisible();
}
async function addGuest(page: Page, name: string) {
  await page.getByLabel('Guest’s phone number or name').fill(name);
  await button(page, 'Add a new guest').click();
  await button(page, 'Add guest').click();
  await expect(heading(page, name)).toBeVisible();
}
/** The address that "Copy the address" gives, opened on a phone of its own. */
async function openCopied(page: Page): Promise<Page> {
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await button(page, 'Copy the address').click();
  await expect(page.getByText('Address copied')).toBeVisible();
  const address = await page.evaluate(() => navigator.clipboard.readText());
  const browser = page.context().browser();
  if (!browser) throw new Error('No browser');
  const phone = await (await browser.newContext({ viewport: PHONE, hasTouch: true })).newPage();
  await phone.goto(`${DINER}/${address.slice(address.indexOf('#'))}`);
  return phone;
}
const typedCode = async (phone: Page) =>
  (await phone.getByText(/^\w{4} \w{4} \w{4} \w{4}$/).textContent()) ?? '';
async function check(page: Page, code: string) {
  await page.goto(prizes);
  await page.getByLabel('Or type the code under it').fill(code);
  await button(page, 'Use').click();
}

test('the owner sets up the games', async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize(PHONE);
  await setUp(page, 'orders,billing,games');
  await page.goto(prizes);
  await expect(page.getByText('No game is set up yet')).toBeVisible();
  await checked(page, 'not-set');
  await link(page, 'Choose a game and its prizes').click();
  await expect(link(page, /^Scratch cards.*Off$/)).toBeVisible();
  await checked(page, 'setup');

  await link(page, /^Scratch cards/).click();
  await expect(button(page, 'Save game')).toBeDisabled();
  await page.getByLabel('What the guest gets').fill('A free masala chai');
  await page.getByLabel('It costs you').fill('20');
  await page.getByLabel('Wins, of 1,000 cards').fill('200');
  await expect(page.getByText('200 of 1,000 cards win. A card costs you about ₹4.')).toBeVisible();
  await button(page, 'Add a prize').click();
  const second = page.getByRole('group', { name: 'Prize 2' });
  await second.getByLabel('What the guest gets').fill('A free thali');
  await second.getByLabel('It costs you').fill('20000');
  await expect(page.getByText('From ₹1 to ₹10,000')).toBeVisible();
  await second.getByLabel('It costs you').fill('150');
  await second.getByLabel('Wins, of 1,000 cards').fill('900');
  await expect(page.getByText('These are more than 1,000 cards together.')).toBeVisible();
  await second.getByLabel('Wins, of 1,000 cards').fill('10');
  await second.getByRole('switch', { name: 'Only so many' }).click();
  await second.getByLabel('Most of this prize').fill('5');
  await page.getByLabel('Budget for prizes').fill('100');
  await expect(page.getByText('One win costs up to ₹150')).toBeVisible();
  await page.getByLabel('Budget for prizes').fill('5000');
  await page.getByRole('switch', { name: 'Only from a smallest bill' }).click();
  await page.getByLabel('Smallest bill', { exact: true }).fill('200');
  await checked(page, 'scratch-form');
  await button(page, 'Save game').click();
  await expect(link(page, /^Scratch cards.*On$/)).toBeVisible();

  await link(page, /^Visit streak/).click();
  await expect(page.getByText(/^A prize after 4 weeks/)).toBeVisible();
  await page.getByLabel('What the guest gets').fill('A free dosa');
  await page.getByLabel('It costs you').fill('80');
  await page.getByLabel('Budget for prizes').fill('4000');
  await checked(page, 'streak-form');
  await button(page, 'Save game').click();
  await expect(link(page, /^Visit streak.*On$/)).toBeVisible();

  await link(page, /^Bring a friend/).click();
  for (const [i, name] of ['A free coffee', 'A free lassi'].entries()) {
    await page.getByLabel('What the guest gets').nth(i).fill(name);
    await page.getByLabel('It costs you').nth(i).fill('30');
  }
  await page.getByLabel('Budget for prizes').fill('3000');
  await checked(page, 'friend-form');
  await button(page, 'Save game').click();
  await expect(link(page, /^Bring a friend.*On$/)).toBeVisible();
  await checked(page, 'setup-on');

  // It is there again, with what came of it.
  await link(page, /^Scratch cards/).click();
  await expect(page.getByRole('region', { name: 'Results' })).toContainText('₹5,000');
  await expect(second.getByLabel('Most of this prize')).toHaveValue('5');
  await checked(page, 'scratch-again');
  await page.getByRole('switch', { name: 'Switched on' }).click();
  await button(page, 'Save game').click();
  await expect(link(page, /^Scratch cards.*Off$/)).toBeVisible();
});

test('a guest scratches a card for a paid bill and collects the prize', async ({ page }) => {
  test.setTimeout(240_000);
  await page.setViewportSize(PHONE);
  await setUp(page, 'orders,billing,payments,games');
  await post(page, '/api/docks/billing/tax', TAX);
  await post(page, `${GAMES}/games`, SCRATCH());
  await signIn(page, CASHIER);
  await makeBill(page, '300');
  await link(page, 'Scratch card and games').click();
  await expect(page.getByText('This bill is not paid yet. Take the payment first.')).toBeVisible();
  await checked(page, 'not-paid');
  await page.goBack();
  await button(page, 'Take payment, ₹315').click();
  await button(page, 'Cash').click();
  await button(page, 'Take ₹315').click();
  await expect(page.getByText('Paid', { exact: true }).first()).toBeVisible();
  await link(page, 'Scratch card and games').click();
  await checked(page, 'give-card');
  await button(page, 'Give a scratch card').click();
  await expect(page.getByRole('img', { name: 'The guest’s scratch card' })).toBeVisible();
  await expect(page.getByText('masala chai')).toBeHidden();
  await checked(page, 'card-given');

  const phone = await openCopied(page);
  await expect(button(phone, 'Show it without scratching')).toBeVisible();
  await expect(phone.getByText('1,000 in 1,000 cards')).toBeVisible();
  await checked(phone, 'card');
  const foil = await phone.locator('canvas').boundingBox();
  if (!foil) throw new Error('No foil');
  await phone.mouse.move(foil.x + 10, foil.y + 20);
  await phone.mouse.down();
  await phone.mouse.move(foil.x + foil.width - 10, foil.y + 30, { steps: 8 });
  await phone.screenshot({ path: 'test-results/orders/games-scratching-360.png' });
  await expect(phone.locator('canvas')).toBeVisible();
  for (let y = 60; y < foil.height; y += 30) {
    await phone.mouse.move(foil.x + 10, foil.y + y, { steps: 8 });
    await phone.mouse.move(foil.x + foil.width - 10, foil.y + y, { steps: 8 });
  }
  await phone.mouse.up();
  await expect(phone.locator('canvas')).toBeHidden();
  await expect(phone.getByRole('img', { name: 'Your card’s code' })).toBeVisible();
  await checked(phone, 'card-won');
  await phone.reload();
  await expect(phone.getByRole('img', { name: 'Your card’s code' })).toBeVisible();

  // Typed at a till without a camera.
  const code = await typedCode(phone);
  await check(page, code);
  await expect(page.getByText('A free masala chai')).toBeVisible();
  await checked(page, 'card-checked');
  await button(page, 'Hand over').click();
  await checked(page, 'hand-over');
  await button(page, 'The guest has it').click();
  await expect(page.getByText(/^Handed over \d/)).toBeVisible();
  await expect(button(page, 'Hand over')).toBeHidden();
  await comeBack(phone);
  await expect(phone.getByText('You have had this prize. Enjoy it.')).toBeVisible();
  await checked(phone, 'card-used');
  await check(page, 'aaaa bbbb cccc dddd');
  await expect(page.getByRole('alert')).toContainText('This code is not from this restaurant.');
});

test('a guest keeps a streak, and brings a friend', async ({ page }) => {
  test.setTimeout(240_000);
  await page.setViewportSize(PHONE);
  await setUp(page, 'orders,billing,games');
  await post(page, '/api/docks/billing/tax', TAX);
  await post(page, `${GAMES}/games`, {
    ...{ ...game(), kind: 'streak', every: 'week', times: 4 },
    prize: prize('A free dosa'),
  });
  await post(page, `${GAMES}/games`, {
    ...{ ...game(), kind: 'referral', mostFriends: 10 },
    ...{ guestPrize: prize('A free coffee'), friendPrize: prize('A free lassi') },
  });
  await signIn(page, CASHIER);
  await makeBill(page, '300');
  await link(page, 'Streak and friends').click();
  await expect(heading(page, 'Whose bill is it?')).toBeVisible();
  await checked(page, 'whose-bill');
  await addGuest(page, 'Dev');
  await expect(page.getByText('1 of 4 weeks')).toBeVisible();
  await checked(page, 'guest');
  await button(page, 'Show their page to the guest').click();
  await expect(page.getByRole('img', { name: 'The guest’s page' })).toBeVisible();
  const phone = await openCopied(page);
  await expect(phone.getByText('1 of 4 weeks')).toBeVisible();
  await expect(phone.getByText('Dev')).toHaveCount(0);
  await checked(phone, 'mine');
  const own = await typedCode(phone);
  const text = new URL(
    (await link(phone, 'Invite on WhatsApp').getAttribute('href')) ?? '',
  ).searchParams.get('text');
  const invite = /#\/d\/games\/invite\/\S+/.exec(text ?? '')?.[0] ?? '';

  const friend = await (
    await phone.context().browser()?.newContext({ viewport: PHONE })
  )?.newPage();
  if (!friend) throw new Error('No phone');
  await friend.goto(`${DINER}/${invite}`);
  await expect(friend.getByText('A free lassi')).toBeVisible();
  await expect(friend.getByText('Dev')).toHaveCount(0);
  await checked(friend, 'invitation');
  const invitation = await typedCode(friend);
  expect(invitation).not.toBe(own);

  await page.keyboard.press('Escape');
  await makeBill(page, '200');
  await link(page, 'Streak and friends').click();
  await button(page, 'They came with an invitation').click();
  await page.getByLabel('Or type the code under it').fill(invitation);
  await checked(page, 'invitation-code');
  await button(page, 'Use').click();
  await expect(heading(page, 'Who is the new guest?')).toBeVisible();
  await checked(page, 'new-guest');
  await addGuest(page, 'Asha');
  await expect(page.getByText('A free lassi')).toBeVisible();
  await comeBack(phone);
  await expect(phone.getByText('A free coffee', { exact: true })).toBeVisible();
  await checked(phone, 'mine-with-prize');
  await check(page, own);
  await expect(heading(page, 'Dev')).toBeVisible();
  await expect(page.getByText('1 friend brought.')).toBeVisible();
  await button(page, 'Hand over: A free coffee').click();
  await button(page, 'The guest has it').click();
  await expect(page.getByText(/Handed over \d/)).toBeVisible();
  await checked(page, 'guest-with-prize');

  // Noted for the wrong guest: a manager's PIN takes it off.
  await makeBill(page, '100');
  await link(page, 'Streak and friends').click();
  await page.getByLabel('Guest’s phone number or name').fill('Dev');
  await button(page, 'Dev').click();
  await expect(heading(page, 'Dev')).toBeVisible();
  await page.goBack();
  await link(page, 'See their prizes').click();
  await button(page, 'This bill is not theirs').click();
  await page.getByLabel('Manager', { exact: true }).selectOption({ label: MANAGER.name });
  await checked(page, 'not-theirs');
  for (const digit of MANAGER.pin) await button(page, digit).click();
  await expect(heading(page, 'Whose bill is it?')).toBeVisible();
  await page.goto(prizes);
  await expect(link(page, /^Asha.*1 prize$/)).toBeVisible();
  await checked(page, 'start');
});

test('without Billing the bill is typed, a waiter sees no games, and the manager the results', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await page.setViewportSize(PHONE);
  await setUp(page, 'games');
  // One prize, and then the budget is used.
  await post(page, `${GAMES}/games`, { ...SCRATCH(), budgetPaise: 2_500 });
  await signIn(page, CASHIER);
  await page.goto(prizes);
  await button(page, 'Play for a bill').click();
  await page.getByLabel('Bill number').fill('b 12');
  await page.getByLabel('What the guest paid').fill('400');
  await checked(page, 'typed');
  await button(page, 'Next').click();
  await button(page, 'Give a scratch card').click();
  await expect(page.getByRole('img', { name: 'The guest’s scratch card' })).toBeVisible();

  await signIn(page, WAITER);
  await page.goto('/#/');
  await expect(button(page, 'Switch')).toBeVisible();
  await expect(page.getByRole('link', { name: /^Prizes|^Games/ })).toHaveCount(0);

  await signIn(page, MANAGER);
  await page.goto(setup);
  await link(page, /^Scratch cards.*Budget used$/).click();
  await expect(page.getByText('1, ₹20')).toBeVisible();
  await checked(page, 'used-up');
  await button(page, 'Start again with a whole budget').click();
  await button(page, 'Save game').click();
  await expect(link(page, /^Scratch cards.*On$/)).toBeVisible();
});

test('after the trial guests still collect, and nobody can play', async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize(PHONE);
  const { tenantId } = await setUp(page, 'games');
  await post(page, `${GAMES}/games`, SCRATCH());
  await page.goto(`${prizes}/typed`);
  await page.getByLabel('Bill number').fill('12');
  await page.getByLabel('What the guest paid').fill('400');
  await button(page, 'Next').click();
  await button(page, 'Give a scratch card').click();
  const phone = await openCopied(page);
  await button(phone, 'Show it without scratching').click();
  const code = await typedCode(phone);
  await fetch(`http://127.0.0.1:3001/read-only?id=${tenantId}&dock=games`);
  await signIn(page, CASHIER);
  await phone.reload();
  await expect(phone.getByText('A free masala chai').first()).toBeVisible();
  await check(page, code);
  await expect(button(page, 'Play for a bill')).toHaveCount(0);
  await button(page, 'Hand over').click();
  await button(page, 'The guest has it').click();
  await expect(page.getByText(/^Handed over \d/)).toBeVisible();
});
