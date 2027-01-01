import { expect, test, type Page } from '@playwright/test';
import {
  accessible,
  button,
  CASHIER,
  comeBack,
  heading,
  KITCHEN,
  link,
  MANAGER,
  post,
  setUp,
  signIn,
  WAITER,
} from './till';

/** Meals paid ahead, in a real browser on the real server, by everybody who uses them. */

test.use({ actionTimeout: 10_000 });

const DINER = 'http://127.0.0.1:4174';
const PHONE = { width: 360, height: 780 };
const guests = '/#/d/meal-plans/guests';
const renew = '/#/d/meal-plans/renew';
const plans = '/#/d/meal-plans/plans';
const PLANS = '/api/docks/meal-plans/plans';
// At any hour, one of these is being served.
const TERMS = { times: ['breakfast', 'lunch', 'dinner'], pricePaise: 300_000, active: true };

async function checked(page: Page, name: string) {
  await page.setViewportSize({ width: 1366, height: 768 });
  await accessible(page, `meals-${name}-1366`);
  await page.setViewportSize(PHONE);
  await accessible(page, `meals-${name}-360`);
}
async function pin(page: Page, who: typeof MANAGER) {
  for (const digit of who.pin) await button(page, digit).click();
}
async function newGuest(page: Page, text: string, name?: string, agrees = false) {
  await page.goto(guests);
  await page.getByLabel('Guest’s phone number or name').fill(text);
  await button(page, 'Add a new guest').click();
  if (name) await page.getByLabel('Name', { exact: true }).fill(name);
  if (agrees) await page.getByRole('checkbox', { name: 'They agree to get messages' }).check();
  await button(page, 'Add guest').click();
  await expect(heading(page, name ?? text)).toBeVisible();
}
async function sell(page: Page, plan: string) {
  await link(page, 'Add a new plan').click();
  await page.getByRole('radio', { name: new RegExp(`^${plan}`) }).check();
  await button(page, 'Cash').click();
  await button(page, /is paid, add the plan$/).click();
  await expect(page.getByRole('region', { name: plan })).toBeVisible();
}

test('the owner sets up a plan, a cashier sells it, and the guest eats', async ({
  page,
  browser,
}) => {
  test.setTimeout(240_000);
  await page.setViewportSize(PHONE);
  await setUp(page, 'meal-plans');
  await page.goto(guests);
  await expect(page.getByText('No meal plan is set up yet')).toBeVisible();
  await checked(page, 'not-set');
  await link(page, 'Add the first plan').click();
  await checked(page, 'no-plans');
  await button(page, 'Add a plan').click();
  await expect(button(page, 'Save')).toBeDisabled();
  await page.getByLabel('Name', { exact: true }).fill('Monthly meals');
  await page.getByLabel('Meals', { exact: true }).fill('0');
  await expect(page.getByText('From 1 to 400')).toBeVisible();
  await page.getByLabel('Meals', { exact: true }).fill('30');
  await page.getByLabel('Price').fill('3000');
  await expect(page.getByText('About ₹100 for each meal')).toBeVisible();
  await page.getByRole('checkbox', { name: 'Lunch' }).uncheck();
  await expect(page.getByText('Choose at least one.')).toBeVisible();
  for (const time of ['Breakfast', 'Lunch', 'Dinner']) {
    await page.getByRole('checkbox', { name: time }).check();
  }
  await checked(page, 'plan-form');
  await button(page, 'Save').click();
  await expect(link(page, /^Monthly meals/)).toContainText('₹3,000');
  await checked(page, 'plans');

  await signIn(page, CASHIER);
  await newGuest(page, '90000 12345', 'Dev');
  await expect(page.getByText('No plan now')).toBeVisible();
  await link(page, 'Add a new plan').click();
  await expect(button(page, '₹3,000 is paid, add the plan')).toBeDisabled();
  await button(page, 'UPI').click();
  await checked(page, 'sell');
  await button(page, '₹3,000 is paid, add the plan').click();
  const plan = page.getByRole('region', { name: 'Monthly meals' });
  await expect(plan).toContainText('30of 30 meals left');
  await checked(page, 'guest');

  // The guest keeps their page.
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await button(page, 'Show the guest their code').click();
  await expect(page.getByRole('img', { name: 'The guest’s code' })).toBeVisible();
  await checked(page, 'code');
  await button(page, 'Copy the address').click();
  await expect(page.getByText('Address copied')).toBeVisible();
  const address = await page.evaluate(() => navigator.clipboard.readText());
  await page.keyboard.press('Escape');
  const phone = await (await browser.newContext({ viewport: PHONE })).newPage();
  await phone.goto(`${DINER}/${address.slice(address.indexOf('#'))}`);
  await expect(phone.getByText('30 meals left')).toBeVisible();
  await expect(phone.getByText('Dev')).toHaveCount(0);
  await accessible(phone, 'meals-mine-360');

  await button(page, 'Use 1 dinner').click();
  await expect(page.getByText('Dinner was used today')).toBeVisible();
  await expect(plan).toContainText('29of 30 meals left');
  await comeBack(phone);
  await expect(phone.getByText('29 meals left')).toBeVisible();

  // The same meal again: only with a manager.
  await button(page, 'Use 1 dinner').click();
  await expect(page.getByRole('dialog', { name: 'They had dinner today' })).toBeVisible();
  await checked(page, 'again');
  await pin(page, MANAGER);
  await expect(plan).toContainText('28of 30 meals left');

  // One was a mistake.
  await button(page, 'Meals used').click();
  await checked(page, 'used');
  await button(page, /^Take back Dinner/)
    .first()
    .click();
  await page.getByLabel('Why').selectOption('not_eaten');
  await pin(page, MANAGER);
  await expect(plan).toContainText('29of 30 meals left');

  await button(page, 'Pause').click();
  await expect(plan).toContainText('Paused. The days wait too');
  await expect(button(page, 'Use 1 lunch')).toHaveCount(0);
  await checked(page, 'paused');
  await button(page, 'Go on').click();
  await expect(button(page, 'Use 1 lunch')).toBeVisible();

  await page.goto(guests);
  await expect(link(page, /^Dev/)).toContainText('29 meals left');
  await expect(page.getByRole('region', { name: 'Used today' })).toContainText('Dinner1');
  await checked(page, 'start');

  // Without internet no meal is used.
  await link(page, /^Dev/).click();
  await expect(button(page, 'Use 1 lunch')).toBeEnabled();
  await page.context().setOffline(true);
  await expect(page.getByText('No internet. Meals can be used when it is back.')).toBeVisible();
  await expect(button(page, 'Use 1 lunch')).toBeDisabled();
  await page.context().setOffline(false);
  await comeBack(page);
  await expect(button(page, 'Use 1 lunch')).toBeEnabled();

  // It ends early, and the manager's PIN is for that sum.
  await button(page, 'End early').click();
  await expect(page.getByLabel('Money to give back')).toHaveValue('2900');
  await page.getByLabel('Money to give back').fill('3001');
  await expect(page.getByText('They paid ₹3,000')).toBeVisible();
  await page.getByLabel('Money to give back').fill('2800');
  await checked(page, 'end');
  await button(page, 'End the plan').click();
  await expect(page.getByText('Monthly meals ends, and ₹2,800 is given back.')).toBeVisible();
  await pin(page, MANAGER);
  await expect(page.getByRole('region', { name: 'Earlier plans' })).toContainText(
    '₹2,800 given back, UPI. 29 of 30 not used',
  );
  await checked(page, 'ended');
  await comeBack(phone);
  await expect(phone.getByText('You have no meal plan now.')).toBeVisible();
});

test('a manager renews plans and reminds guests, and nobody else sees them', async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize(PHONE);
  await setUp(page, 'meal-plans');
  const plan = (name: string, meals: number) => ({
    ...{ id: crypto.randomUUID(), name, meals, days: 30, ...TERMS },
  });
  await post(page, PLANS, plan('Three meals', 3));
  await post(page, PLANS, plan('Monthly meals', 30));
  await signIn(page, MANAGER);
  await page.goto(renew);
  await expect(page.getByText('Nobody to remind')).toBeVisible();
  await checked(page, 'nobody');
  await newGuest(page, '90000 12346', 'Asha Rao', true);
  await sell(page, 'Three meals');
  await newGuest(page, 'Nikhil');
  await sell(page, 'Three meals');

  await page.goto(renew);
  await expect(link(page, /^Nikhil/)).toContainText('No phone number');
  await expect(button(page, 'Remind Nikhil')).toHaveCount(0);
  await checked(page, 'renew');
  await button(page, 'Remind Asha Rao').click();
  const open = link(page, 'Open WhatsApp');
  await expect(open).toHaveAttribute('href', /^https:\/\/wa\.me\/919000012346\?text=Hello%20Asha/);
  await checked(page, 'remind');
  await page.context().route('https://wa.me/**', (route) => route.fulfill({ body: 'WhatsApp' }));
  const [chat] = await Promise.all([page.waitForEvent('popup'), open.click()]);
  await chat.close();
  await page.keyboard.press('Escape');
  await expect(link(page, /^Asha Rao/)).toContainText('Reminder opened');

  // A manager needs no PIN, but is asked before a second meal.
  await link(page, /^Asha Rao/).click();
  await button(page, 'Use 1 lunch').click();
  await expect(page.getByText('Lunch was used today')).toBeVisible();
  await button(page, 'Use 1 lunch').click();
  await button(page, 'Use one more lunch').click();
  await expect(page.getByRole('region', { name: 'Three meals' })).toContainText('1of 3');
  await sell(page, 'Monthly meals');
  await page.goto(renew);
  await expect(link(page, /^Nikhil/)).toBeVisible();
  await expect(link(page, /^Asha Rao/)).toHaveCount(0);

  for (const who of [WAITER, KITCHEN]) {
    await signIn(page, who);
    for (const path of [guests, renew, plans]) {
      await page.goto('/#/');
      await page.goto(path);
      await expect(page.getByText('Asha Rao')).toHaveCount(0);
      await expect(page.getByText('Nikhil')).toHaveCount(0);
      await expect(button(page, 'Add a plan')).toHaveCount(0);
    }
    await page.goto('/#/');
    await expect(link(page, /^Meal plans/)).toHaveCount(0);
  }
});
