import type { BrowserContext } from '@playwright/test';

/**
 * Closes a browser that has no internet. Playwright's `setOffline` ends some milliseconds before the
 * browser does, and in that time the app sends what waits (F-028). So nothing leaves these pages.
 */
export async function closeOffline(context: BrowserContext): Promise<void> {
  for (const page of context.pages()) {
    await page.evaluate(() => {
      window.fetch = () => Promise.reject(new TypeError('No internet'));
    });
  }
  await context.close();
}
