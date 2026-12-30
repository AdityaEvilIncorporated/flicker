import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

const TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'];

async function check(page: Page) {
  const { violations } = await new AxeBuilder({ page }).withTags(TAGS).analyze();
  expect(
    violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`),
  ).toEqual([]);
  const sideways = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  expect(sideways).toBeLessThanOrEqual(0);
}

for (const width of [360, 1366]) {
  for (const colorScheme of ['light', 'dark'] as const) {
    test.describe(`${width}px ${colorScheme}`, () => {
      test.use({ viewport: { width, height: 800 }, colorScheme, reducedMotion: 'reduce' });

      test('gallery and its overlays pass the accessibility check', async ({ page }) => {
        await page.goto('/#gallery');
        await expect(page.getByRole('heading', { name: 'Buttons' })).toBeVisible();
        await check(page);

        for (const name of ['Open sheet', 'Open dialog']) {
          await page.getByRole('button', { name }).click();
          await expect(page.getByRole('dialog')).toBeVisible();
          await check(page);
          await page.keyboard.press('Escape');
          await expect(page.getByRole('dialog')).toBeHidden();
        }

        await page.getByRole('button', { name: 'Show failure' }).click();
        await check(page);
        await page.getByRole('button', { name: 'Lock screen' }).click();
        // Nothing from before the lock stays readable.
        await expect(page.getByText('Could not print the bill')).toBeHidden();
        await check(page);
      });

      test('touch targets are at least 48px', async ({ page }) => {
        await page.goto('/#gallery');
        await expect(page.getByRole('heading', { name: 'Buttons' })).toBeVisible();
        const small = await page.locator('button, input, nav a').evaluateAll((all) =>
          all
            .map((el) => {
              // An input's target is the box drawn around it, and a tick box is tapped by its whole row.
              const target =
                el.tagName === 'INPUT' ? (el.closest('label') ?? el.parentElement) : el;
              const box = (target ?? el).getBoundingClientRect();
              return { name: el.textContent || el.getAttribute('aria-label') || el.tagName, box };
            })
            .filter(({ box }) => box.height < 47.5 || box.width < 47.5)
            .map(({ name, box }) => `${name} ${box.width}x${box.height}`),
        );
        expect(small).toEqual([]);
      });
    });
  }
}

test('keyboard: tabs, PIN pad and dialog', async ({ page }) => {
  await page.goto('/#gallery');
  await page.getByRole('tab', { name: 'Open' }).focus();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('tab', { name: 'Held' })).toBeFocused();
  await expect(page.getByRole('tabpanel')).toHaveText('No held orders.');

  const pad = page.getByRole('group', { name: 'PIN pad' });
  await pad.focus();
  // The last digit sends it.
  await page.keyboard.type('1234');
  await expect(pad.getByRole('alert')).toContainText('Wrong PIN');

  await page.getByRole('button', { name: 'Open dialog' }).click();
  await page.keyboard.press('Escape');
  // Focus returns to where it was, and the same button opens it again.
  await expect(page.getByRole('button', { name: 'Open dialog' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog')).toBeVisible();
});

test('dialogs, lock screen and PIN keep their place', async ({ page }) => {
  await page.setViewportSize({ width: 1366, height: 800 });
  await page.goto('/#gallery');

  // Only a sheet closes on a tap outside, and not on a tap on its own empty space.
  await page.getByRole('button', { name: 'Open sheet' }).click();
  await page.mouse.click(1300, 600);
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.mouse.click(100, 400);
  await expect(page.getByRole('dialog')).toBeHidden();
  // A failure raised inside a sheet shows in it, within reach.
  await page.getByRole('button', { name: 'Open sheet' }).click();
  await page.getByRole('button', { name: 'Print bill' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Dismiss' }).click();
  await page.keyboard.press('Escape');

  await page.getByRole('button', { name: 'Open dialog' }).click();
  await page.mouse.click(100, 400);
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.keyboard.press('Escape');

  // The last tap leaves the keyboard on the pad.
  const pad = page.getByRole('group', { name: 'PIN pad' });
  for (const digit of ['1', '2', '3', '4']) await pad.getByRole('button', { name: digit }).click();
  await expect(pad).toBeFocused();

  // A failure hidden by the lock is still there after unlocking.
  await page.getByRole('button', { name: 'Show failure' }).click();
  await page.getByRole('button', { name: 'Lock screen' }).click();
  await expect(page.getByRole('heading', { name: 'Screen locked' })).toBeFocused();
  await expect(page.getByText('Could not print the bill')).toBeHidden();
  await page.getByRole('button', { name: 'Unlock with PIN' }).click();
  await expect(page.getByText('Could not print the bill')).toBeVisible();

  // Once however often it fails, and gone with the screen it was about.
  await page.getByRole('button', { name: 'Show failure' }).click();
  await expect(page.getByText('Could not print the bill')).toHaveCount(1);
  await page.evaluate(() => (window.location.hash = '#gallery/other'));
  await expect(page.getByText('Could not print the bill')).toBeHidden();
});

test('the veg, egg and non-veg marks have their colours, also in the dark', async ({ page }) => {
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme });
    await page.goto('/#gallery');
    for (const [name, colour] of [
      ['Veg', 'rgb(21, 128, 61)'],
      ['Egg', 'rgb(180, 83, 9)'],
      ['Non-veg', 'rgb(153, 27, 27)'],
    ] as const) {
      await expect(page.getByRole('img', { name, exact: true }).first()).toHaveCSS('color', colour);
    }
  }
});
