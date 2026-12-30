import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import {
  accessible,
  add,
  addMenu,
  button,
  call,
  heading,
  KITCHEN,
  link,
  MANAGER,
  nav,
  post,
  setUp,
  signIn,
  WAITER,
} from './till';

/** A practice order, from the owner's setup list to the hand-over, as each role sees it. */

test('a practice order goes through Orders and Kitchen, marked, and uses up no token', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await setUp(page, 'menu,orders,kitchen', { till: false });
  await addMenu(page);
  await page.goto('/#/');
  await page.getByRole('link', { name: /Finish setting up/ }).click();
  await expect(page.getByText('3 of 5 done')).toBeVisible();
  await page.getByRole('link', { name: /Answer a few questions/ }).click();
  await button(page, 'Done').click();
  await expect(page.getByText('4 of 5 done')).toBeVisible();
  await accessible(page, 'practice-1-setup');
  await page.getByRole('link', { name: /Send a practice order/ }).click();
  await expect(heading(page, 'Practice order')).toBeVisible();
  await expect(link(page, 'Quick')).toHaveCount(0);
  await expect(link(page, 'Phone')).toHaveCount(0);
  await add(page, 'Masala dosa');
  await accessible(page, 'practice-2-pad');
  await button(page, /Review order/).click();
  await expect(button(page, 'Hold')).toHaveCount(0);
  await accessible(page, 'practice-3-cart');

  // Without internet it says so, and keeps nothing to send later.
  await page.context().setOffline(true);
  await expect(page.getByText('A practice order needs it.', { exact: false })).toBeVisible();
  await button(page, 'Send practice order').click();
  await expect(page.getByRole('alert')).toBeVisible();
  await page.context().setOffline(false);
  await button(page, 'Send practice order').click();
  await expect(heading(page, 'Practice order sent')).toBeVisible();
  await expect(page.getByText(/^Token/)).toHaveCount(0);
  await accessible(page, 'practice-4-sent');
  await button(page, /^Mark ₹140 as paid/).click();
  await expect(page.getByText('Marked as paid')).toBeVisible();
  await button(page, 'Done').click();
  await expect(page.getByText('5 of 5 done')).toBeVisible();
  await page.goto('/#/');
  await expect(page.getByRole('link', { name: 'New order' }).first()).toBeVisible();
  await expect(page.getByRole('link', { name: /Finish setting up/ })).toHaveCount(0);
  await page.goto('/#/settings/plan');
  await expect(heading(page, 'Your plan')).toBeVisible();

  // The same browser becomes a till, for the others.
  const { outlets } = (await call(page, '/api/outlets')) as { outlets: { id: string }[] };
  await post(page, '/api/devices', {
    id: randomUUID(),
    name: 'Till',
    outletId: outlets[0]?.id ?? '',
  });
  await page.goto('/');
  await signIn(page, KITCHEN);
  await page.goto('/#/d/kitchen/board');
  const ticket = page.getByRole('listitem', { name: 'Practice ticket' });
  await expect(ticket.getByText(/Not a real order/)).toBeVisible();
  await accessible(page, 'practice-5-kitchen');
  await ticket.getByRole('button', { name: /^Start/ }).click();
  await ticket.getByRole('button', { name: /^Ready/ }).click();
  await expect(ticket.getByRole('button', { name: /^Served/ })).toBeVisible();

  await signIn(page, WAITER);
  await nav(page, 'New order');
  await add(page, 'Medu vada');
  await button(page, /Review order/).click();
  await button(page, 'Send order').click();
  await expect(page.getByText(/^Token/)).toContainText(/[A-Z]-1$/);
  await nav(page, 'Orders');
  await accessible(page, 'practice-6-orders');
  await expect(page.getByRole('link', { name: 'Ready: Practice order' })).toBeVisible();
  await page
    .getByRole('list', { name: 'Orders' })
    .getByRole('link', { name: /Practice order/ })
    .click();
  await expect(heading(page, 'Practice order')).toBeVisible();
  await expect(button(page, 'Show status code to customer')).toHaveCount(0);
  await button(page, /Hand over|Handed over/).click();
  await expect(page.getByText('Handed over')).toBeVisible();

  await signIn(page, MANAGER);
  await page.goto('/#/d/kitchen/board/done');
  await expect(page.getByRole('listitem', { name: 'Practice ticket' })).toBeVisible();
  await accessible(page, 'practice-7-done');
});

test('with Kitchen alone, a practice ticket is typed there', async ({ page }) => {
  await setUp(page, 'kitchen', { till: false });
  await page.goto('/#/setup');
  await page.getByRole('link', { name: /Send a practice ticket/ }).click();
  await page.getByLabel('Item', { exact: true }).fill('Tea');
  await accessible(page, 'practice-8-ticket');
  await button(page, 'Send to kitchen').click();
  await expect(page.getByRole('listitem', { name: 'Practice ticket' })).toBeVisible();
  await page.goto('/#/setup');
  await expect(page.getByText('3 of 3 done')).toBeVisible();
});
