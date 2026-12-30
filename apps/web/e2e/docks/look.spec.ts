import { randomUUID } from 'node:crypto';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

/** The restaurant's own look (T-078): saved by the owner, seen by diners. Names are made up. */

const DINER = 'http://127.0.0.1:4174';
const lookUp = async <T>(path: string) =>
  (await (await fetch(`http://127.0.0.1:3001${path}`)).json()) as T;
const OWNER = { id: randomUUID(), name: 'Meera', role: 'owner', pin: '2580' };
async function post(page: Page, path: string, body: Record<string, unknown>) {
  const status = await page.evaluate(
    async ([to, json, id]) => {
      const res = await fetch(to, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-record-id': id },
        body: json,
      });
      return res.status;
    },
    [path, JSON.stringify(body), String(body['id'] ?? randomUUID())] as const,
  );
  expect([200, 201], path).toContain(status);
}

let network = 0;

async function setUp(page: Page, docks = 'menu') {
  const r = await lookUp<{ tenantId: string; outletId: string; email: string }>(
    `/restaurant?dock=${docks}`,
  );
  // Sign-in codes are counted by network address. These tests take one of their own, so that they
  // do not use up what the other dock tests need in the same minute.
  await page.setExtraHTTPHeaders({ 'cf-connecting-ip': `192.0.2.${++network}` });
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  await post(page, '/api/auth/email-otp/send', { email: r.email });
  let otp: string | null = null;
  await expect.poll(async () => (otp = await lookUp(`/otp?email=${r.email}`))).toBeTruthy();
  await post(page, '/api/auth/email-otp/verify', { email: r.email, otp });
  await post(page, '/api/auth/select-tenant', { tenantId: r.tenantId });
  await post(page, '/api/staff', OWNER);
  await post(page, '/api/devices', { id: randomUUID(), name: 'Till', outletId: r.outletId });
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await page
    .getByRole('list', { name: 'Staff' })
    .getByRole('button', { name: /^Meera/ })
    .click();
  for (const digit of OWNER.pin)
    await page.getByRole('button', { name: digit, exact: true }).click();
  await page.getByRole('button', { name: 'Unlock', exact: true }).click();
  await expect(page.getByRole('navigation', { name: 'Main' })).toBeVisible();
}

interface Sample {
  name: string;
  diet: string;
  paise: number;
  section: number;
  extra?: Record<string, unknown>;
}

/** Sections and dishes, added the way the menu screens add them. */
async function addMenu(page: Page, sections: string[], dishes: Sample[]) {
  const categories = sections.map(() => randomUUID());
  for (const [i, name] of sections.entries()) {
    await post(page, '/api/docks/menu/categories', { id: categories[i], record: { name } });
  }
  const taxId = randomUUID();
  await post(page, '/api/docks/menu/taxes', {
    id: taxId,
    record: { name: 'GST 5%', taxClass: 'gst_5' },
  });
  for (const dish of dishes) {
    await post(page, '/api/docks/menu/items', {
      id: randomUUID(),
      record: {
        categoryId: categories[dish.section],
        taxId,
        photoId: null,
        name: dish.name,
        description: null,
        diet: dish.diet,
        soldBy: 'piece',
        channels: ['dine_in', 'parcel'],
        prices: { pricePaise: dish.paise, parcelPaise: null, deliveryPaise: null },
        variants: [],
        groups: [],
        parts: [],
        ...dish.extra,
      },
    });
  }
}

async function check(page: Page, name: string) {
  const { violations } = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze();
  expect(
    violations.map((v) => `${v.id} ${v.nodes[0]?.html ?? ''}`),
    name,
  ).toEqual([]);
  const sideways = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  expect(sideways, `${name} horizontal overflow`).toBeLessThanOrEqual(0);
  await page.screenshot({ path: `test-results/look/${name}.png` });
}

/** A made-up picture: bands of two colours with a word on them. */
async function picture(page: Page, width: number, height: number, word: string) {
  const url = await page.evaluate(
    ([w, h, text]) => {
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const brush = canvas.getContext('2d');
      if (!brush) return '';
      for (let x = 0; x < w; x += 40) {
        brush.fillStyle = x % 80 === 0 ? '#6b4f3a' : '#7d5f47';
        brush.fillRect(x, 0, 40, h);
      }
      brush.fillStyle = '#fff';
      brush.font = `bold ${Math.round(h / 4)}px sans-serif`;
      brush.textAlign = 'center';
      brush.fillText(text, w / 2, h / 2 + h / 12);
      return canvas.toDataURL('image/png');
    },
    [width, height, word] as const,
  );
  return {
    name: `${word}.png`,
    mimeType: 'image/png',
    buffer: Buffer.from(url.slice(url.indexOf(',') + 1), 'base64'),
  };
}

const loaded = async (page: Page) =>
  expect
    .poll(() => page.evaluate(() => [...document.images].filter((i) => i.naturalWidth > 0).length))
    .toBe(2);

test('the owner chooses a look, and both diner pages wear it', async ({ page, browser }) => {
  test.setTimeout(150_000);
  await setUp(page, 'menu,qr');
  await addMenu(
    page,
    ['Breakfast', 'Drinks'],
    [
      { section: 0, name: 'Masala dosa', diet: 'veg', paise: 14_000 },
      { section: 0, name: 'Idli vada', diet: 'veg', paise: 9000 },
      { section: 1, name: 'Filter coffee', diet: 'veg', paise: 4500 },
    ],
  );
  await page.goto('/#/d/menu/public');
  await page.getByRole('link', { name: /Menu look/ }).click();
  await expect(page.getByRole('heading', { name: 'Menu look' })).toBeVisible();
  const save = page.getByRole('button', { name: 'Save', exact: true });
  await expect(save).toBeDisabled();
  await page.getByLabel('Cover photo file').setInputFiles(await picture(page, 900, 300, 'Cover'));
  await page.getByLabel('Logo file').setInputFiles(await picture(page, 300, 300, 'ST'));
  await expect(page.getByRole('button', { name: 'Change Logo' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Change Cover photo' })).toBeVisible();
  await page.getByRole('button', { name: 'Warm' }).click();
  await expect(page.getByRole('group', { name: 'Preview' })).toContainText('Masala dosa');
  await loaded(page);
  await check(page, '01-owner');
  await save.click();
  await expect(page.getByText('Saved')).toBeVisible();

  await page.goto('/#/d/menu/public');
  const text = await page.getByText(/#\/d\/menu\/view\//).textContent();
  const menuAddress = `${DINER}/${text?.slice(text.indexOf('#')) ?? ''}`;
  const table = (await page.evaluate(async (id) => {
    const res = await fetch('/api/docks/qr/places', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-record-id': id },
      body: JSON.stringify({ id, kind: 'table', name: 'Table 4', section: null }),
    });
    return (await res.json()) as { code: { code: string } };
  }, randomUUID())) as { code: { code: string } };

  for (const scheme of ['light', 'dark'] as const) {
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      colorScheme: scheme,
    });
    const diner = await context.newPage();
    await diner.goto(menuAddress);
    await expect(diner.getByRole('heading', { name: 'Cafe' })).toBeVisible();
    await expect(diner.locator('html')).toHaveAttribute('data-look', 'warm');
    await loaded(diner);
    await check(diner, `02-menu-warm-${scheme}`);
    await diner.goto(`${DINER}/#/d/qr/view/${table.code.code}`);
    await expect(diner.getByRole('button', { name: /Masala dosa/ })).toBeVisible();
    await expect(diner.locator('html')).toHaveAttribute('data-look', 'warm');
    await loaded(diner);
    await check(diner, `03-table-warm-${scheme}`);
    await context.close();
  }

  await page.goto('/#/d/menu/public/look');
  await page.getByRole('button', { name: 'Dark' }).click();
  await check(page, '04-owner-dark-chosen');
  await save.click();
  await expect(page.getByText('Saved')).toBeVisible();
  const context = await browser.newContext({ viewport: { width: 360, height: 740 } });
  const diner = await context.newPage();
  await diner.goto(menuAddress);
  await expect(diner.locator('html')).toHaveAttribute('data-look', 'dark');
  await loaded(diner);
  await check(diner, '05-menu-dark');
  await diner.getByRole('button', { name: /Masala dosa/ }).click();
  await check(diner, '06-dish-dark');
  await context.close();
});
