import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import {
  accessible,
  button,
  call,
  CASHIER,
  go,
  heading,
  KITCHEN,
  link,
  MANAGER,
  OWNER,
  post,
  setUp,
  signIn,
  WAITER,
} from './till';

/** Printers on the real server. The printer is a pretend one: no real one was ever tried. */

test.use({ actionTimeout: 10_000 });
test.setTimeout(150_000);

const PHONE = { width: 360, height: 780 };
const COMPUTER = { width: 1366, height: 768 };
async function checked(page: Page, name: string) {
  await page.setViewportSize(COMPUTER);
  await accessible(page, `printing-${name}-1366`);
  await page.setViewportSize(PHONE);
  await accessible(page, `printing-${name}-360`);
}

interface Pretend {
  /** What came out, slip by slip. */
  papers: string[];
  paper: boolean;
  works: boolean;
  plugged: boolean;
}
const printer = (page: Page) =>
  page.evaluate(() => (window as unknown as { pretend: Pretend }).pretend);
const change = (page: Page, how: Partial<Pretend>) =>
  page.evaluate(
    (to) => void Object.assign((window as unknown as { pretend: Pretend }).pretend, to),
    how,
  );

/** A USB printer that tells how it is, and a print window that somebody closes at once. */
async function plugIn(page: Page) {
  await page.addInitScript(() => {
    const pretend: Pretend = { papers: [], paper: true, works: true, plugged: true };
    let asked = 0;
    const device = {
      ...{ vendorId: 1, productId: 2, serialNumber: 'S' },
      configuration: {
        interfaces: [
          {
            interfaceNumber: 0,
            alternates: [
              {
                ...{ alternateSetting: 0, interfaceClass: 7 },
                endpoints: [
                  { endpointNumber: 1, direction: 'out', type: 'bulk' },
                  { endpointNumber: 2, direction: 'in', type: 'bulk' },
                ],
              },
            ],
          },
        ],
      },
      open: async () => undefined,
      close: async () => undefined,
      claimInterface: async () => undefined,
      transferOut: async (_: number, data: Uint8Array) => {
        if (data.length === 3 && data[0] === 0x10) asked = data[2] ?? 0;
        else if (!pretend.works) throw new Error('gone');
        else pretend.papers.push(new TextDecoder('latin1').decode(data));
        return { status: 'ok' };
      },
      transferIn: async () => ({
        data: new DataView(Uint8Array.of(asked === 4 && !pretend.paper ? 0x72 : 0x12).buffer),
      }),
    };
    const usb = Object.assign(new EventTarget(), {
      getDevices: async () => (pretend.plugged ? [device] : []),
      requestDevice: async () => device,
    });
    Object.defineProperty(navigator, 'usb', { value: usb });
    window.print = () => {
      pretend.papers.push(
        [...document.querySelectorAll('[data-slip] div')].map((l) => l.textContent).join('\n'),
      );
      setTimeout(() => window.dispatchEvent(new Event('afterprint')), 50);
    };
    Object.assign(window, { pretend });
  });
}

const papers = async (page: Page) => (await printer(page)).papers;
const strip = (page: Page) => page.getByRole('region', { name: 'Printing' });

/** Kitchen slips on for the one station there is. */
async function slipsOn(page: Page) {
  const { stations } = (await call(page, '/api/docks/kitchen/stations')) as {
    stations: { id: string }[];
  };
  await page.evaluate(
    async ([id, record]) => {
      await fetch(`/api/docks/kitchen/stations/${id}`, {
        method: 'PATCH',
        headers: { 'content-type': 'application/json', 'x-record-id': record as string },
        body: '{"slip":true}',
      });
    },
    [stations[0]?.id, randomUUID()],
  );
}
const cook = (page: Page, label: string, name = 'Masala dosa') =>
  post(page, '/api/docks/kitchen/tickets', {
    id: randomUUID(),
    to: { label },
    note: null,
    lines: [
      {
        ...{ lineId: randomUUID(), name, amount: { unit: 'piece', count: 1 }, note: null },
        ...{ stationId: null, course: null, hold: false },
      },
    ],
  });

async function addPrinter(page: Page, name: string, how: string) {
  await go(page, '#/d/printing/printers/new');
  await page.getByLabel('Name', { exact: true }).fill(name);
  await button(page, how).click();
  await button(page, 'Save and print a test').click();
  await expect(heading(page, `Did a slip come out of ${name}?`)).toBeVisible();
}

test('a printer is set up, tested and prints the kitchen slips by itself', async ({ page }) => {
  await page.setViewportSize(PHONE);
  await plugIn(page);
  await setUp(page, 'kitchen,printing');
  await go(page, '#/d/printing/printers');
  await expect(heading(page, 'No printers yet')).toBeVisible();
  await checked(page, 'none');
  await button(page, 'Add printer').click();
  await page.getByLabel('Name', { exact: true }).fill('Kitchen');
  await button(page, 'USB cable').click();
  await checked(page, 'new');
  await button(page, 'Save and print a test').click();
  await expect(heading(page, 'Did a slip come out of Kitchen?')).toBeVisible();
  expect(await papers(page)).toHaveLength(1);
  await checked(page, 'test');
  await button(page, 'Nothing came out').click();
  await checked(page, 'test-failed');
  await button(page, 'Try again').click();
  await button(page, 'Yes, it works').click();
  await expect(page.getByText('Prints from this device.')).toBeVisible();
  await checked(page, 'list');

  await slipsOn(page);
  await cook(page, 'T4');
  await expect.poll(async () => (await papers(page)).length).toBe(3);
  expect((await papers(page))[2]).toMatch(/T4[\s\S]*Masala dosa/);

  // Out of paper: said at once on any page, and the slip comes out once there is paper.
  await change(page, { paper: false });
  await go(page, '#/');
  await cook(page, 'T5');
  await expect(strip(page)).toContainText(
    'Kitchen: Out of paper. Put in a new roll. 1 slip waits.',
  );
  await checked(page, 'no-paper');
  await change(page, { paper: true });
  await button(page, 'Try now').click();
  await expect(strip(page)).toBeHidden();
  // The printer is well before the slip is out.
  await expect.poll(async () => (await papers(page))[3]).toContain('T5');

  // It broke off in the middle, so some of it may be on paper.
  await change(page, { works: false });
  await cook(page, 'T6');
  await expect(strip(page)).toContainText('Kitchen slip, T6 did not print.');
  await expect(page.getByText('1 slip did not print')).toBeVisible();
  await strip(page).getByRole('link', { name: 'See it' }).click();
  await expect(page.getByText(/look at the printer first/)).toBeVisible();
  await checked(page, 'did-not-print');
  await change(page, { works: true });
  await button(page, 'Print again').click();
  await expect(heading(page, 'Not printed')).toBeHidden();
  await expect(strip(page)).toBeHidden();
  await expect.poll(async () => (await papers(page)).length).toBe(5);

  await link(page, 'Recent slips').click();
  await checked(page, 'recent');
  await button(page, 'Print a copy of Kitchen slip, T6').click();
  await expect.poll(async () => (await papers(page)).at(-1)).toContain('Copy');
});

test('slips wait on a locked device and come out after the PIN', async ({ page }) => {
  await page.setViewportSize(PHONE);
  await plugIn(page);
  await setUp(page, 'kitchen,printing');
  await addPrinter(page, 'Kitchen', 'USB cable');
  await slipsOn(page);
  await change(page, { plugged: false });
  await cook(page, 'T9');
  await expect(strip(page)).toContainText('The printer was not found.');
  await call(page, '/api/staff-session/lock', { id: randomUUID() });
  await page.reload();
  await expect(page.getByText('1 slip waits to be printed.')).toBeVisible();
  await checked(page, 'locked');
  await signIn(page, KITCHEN);
  await expect.poll(async () => (await papers(page)).join()).toContain('T9');
});

test('a bill is asked about first, and the print window asks whether it came out', async ({
  page,
}) => {
  await page.setViewportSize(PHONE);
  await plugIn(page);
  await setUp(page, 'orders,billing,printing');
  await post(page, '/api/docks/billing/tax', {
    ...{ regime: 'regular', typedTaxClass: 'gst_5', roundToRupee: true },
    ...{ discountLimitPercent: 10, serviceCharge: null },
  });
  await addPrinter(page, 'Counter', 'This device’s print window');
  await button(page, 'Yes, it works').click();
  await signIn(page, CASHIER);
  const makeBill = async (item: string) => {
    await go(page, '#/d/billing/bills/new');
    await page.getByLabel('Item', { exact: true }).fill(item);
    await page.getByLabel('Price', { exact: true }).fill('100');
    await button(page, 'Add item').click();
    await button(page, 'Make bill for ₹105').click();
  };
  await makeBill('Cake');
  await expect(strip(page)).toContainText(/Print bill /);
  await checked(page, 'ask');
  await strip(page).getByRole('button', { name: 'Print', exact: true }).click();
  await expect(strip(page)).toContainText('Did it come out?');
  // Only the slip is on the paper.
  await page.emulateMedia({ media: 'print' });
  await expect(page.locator('#root')).toBeHidden();
  await expect(page.locator('[data-slip]')).toBeVisible();
  await expect(page.locator('[data-slip]')).toContainText('Cake');
  await page.locator('[data-slip]').screenshot({ path: 'test-results/orders/printing-paper.png' });
  await page.emulateMedia({ media: null });
  await strip(page).getByRole('button', { name: 'No', exact: true }).click();
  await expect(strip(page)).toContainText('did not print. Nothing came out.');
  await expect(page.locator('[data-slip]')).toHaveCount(0);
  await button(page, 'Print again').click();
  await strip(page).getByRole('button', { name: 'Yes', exact: true }).click();
  await expect(strip(page)).toBeHidden();
  expect(await papers(page)).toHaveLength(3);
  await makeBill('Tea');
  await strip(page).getByRole('button', { name: 'No', exact: true }).click();
  await expect(strip(page)).toBeHidden();
  expect(await papers(page)).toHaveLength(3);
});

test('a slip that printed while the internet went is not printed twice', async ({ page }) => {
  await page.setViewportSize(PHONE);
  await plugIn(page);
  await setUp(page, 'kitchen,printing');
  await addPrinter(page, 'Kitchen', 'USB cable');
  await slipsOn(page);
  await page.route(/\/jobs\/[^/]+\/result$/, (route) => route.abort());
  await cook(page, 'T7');
  await expect.poll(async () => (await papers(page)).length).toBe(2);
  const state = async () =>
    ((await call(page, '/api/docks/printing/jobs?show=all')) as { jobs: { state: string }[] })
      .jobs[0]?.state;
  // The device keeps that it printed, and sends it as a record.
  await expect.poll(state, { timeout: 60_000 }).toBe('printed');
  await page.unroute(/\/jobs\/[^/]+\/result$/);
  await page.context().setOffline(true);
  await go(page, '#/d/printing/printers');
  await expect(page.getByText('No internet. Slips print once it is back.')).toBeVisible();
  await checked(page, 'offline');
  await page.context().setOffline(false);
  await expect(page.getByText('No internet.')).toBeHidden({ timeout: 40_000 });
  expect(await papers(page)).toHaveLength(2);
});

test('what prints and the logo are the owner’s and managers’, and everyone sees the printers', async ({
  page,
}) => {
  await page.setViewportSize(PHONE);
  await plugIn(page);
  await setUp(page, 'kitchen,printing');
  await addPrinter(page, 'Kitchen', 'USB cable');
  await signIn(page, MANAGER);
  await go(page, '#/d/printing/printers/what-prints');
  const bills = page.getByRole('group', { name: 'Bills', exact: true });
  await expect(bills.getByRole('button', { name: 'Ask' })).toHaveAttribute('aria-pressed', 'true');
  await bills.getByRole('button', { name: 'Always' }).click();
  await page.getByLabel('Words at the end of a bill').fill('See you again');
  await button(page, 'Save').click();
  await expect(page.getByText('Saved.')).toBeVisible();
  const dot = await page.evaluate(() => {
    const canvas = Object.assign(document.createElement('canvas'), { width: 200, height: 100 });
    canvas.getContext('2d')?.fillRect(40, 20, 120, 60);
    return canvas.toDataURL('image/png').split(',')[1] ?? '';
  });
  await page
    .getByLabel('Picture for the logo')
    .setInputFiles({ name: 'logo.png', mimeType: 'image/png', buffer: Buffer.from(dot, 'base64') });
  await expect(page.getByRole('img', { name: 'Your logo as it prints' })).toBeVisible();
  await expect(button(page, 'Change logo')).toBeVisible();
  await checked(page, 'what-prints');
  await page
    .getByLabel('Picture for the logo')
    .setInputFiles({ name: 'x.png', mimeType: 'image/png', buffer: Buffer.from('no picture') });
  await expect(page.getByText(/not a picture/)).toBeVisible();

  for (const who of [WAITER, CASHIER, KITCHEN]) {
    await signIn(page, who);
    await go(page, '#/d/printing/printers');
    await expect(button(page, 'Test print on Kitchen')).toBeVisible();
    await expect(button(page, 'Add printer')).toBeHidden();
    await expect(link(page, 'What prints')).toBeHidden();
    await go(page, '#/d/printing/printers/new');
    await expect(page.getByLabel('Name', { exact: true })).toBeHidden();
  }
  await signIn(page, OWNER);
  await go(page, '#/d/printing/printers');
  await link(page, 'Change Kitchen').click();
  await checked(page, 'change');
  await button(page, 'Remove printer').click();
  await button(page, 'Remove').click();
  await expect(heading(page, 'No printers yet')).toBeVisible();
});

test('an owner on their own computer sets up a printer for another device', async ({ page }) => {
  await page.setViewportSize(PHONE);
  await setUp(page, 'printing', { till: false });
  await go(page, '#/d/printing/printers/new');
  await page.getByLabel('Name', { exact: true }).fill('Counter');
  await button(page, 'Save').click();
  await expect(page.getByText(/open this page on the device/)).toBeVisible();
  await expect(button(page, /Test print/)).toBeHidden();
  await checked(page, 'own-computer');
});
