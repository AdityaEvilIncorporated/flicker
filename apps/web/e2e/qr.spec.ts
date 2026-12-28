import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, expect, test, type BrowserContext, type Page } from '@playwright/test';
import { cameraArgs, filmCodes } from './camera';
import {
  CASHIER,
  lookUp,
  OWNER,
  sales,
  setUpSecondDevice,
  setUpTill,
  signIn,
  type Restaurant,
  type WithClient,
} from './restaurant';

/** Two devices of one restaurant that see each other only through a camera. */
let folder: string;
const open: BrowserContext[] = [];

async function openBrowser(name: string, args: string[] = []): Promise<Page> {
  const context = await chromium.launchPersistentContext(join(folder, name), {
    baseURL: 'http://localhost:4173',
    args,
  });
  open.push(context);
  const page = context.pages()[0] ?? (await context.newPage());
  await page.goto('/');
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined));
  return page;
}
test.beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), 'flicker-qr-'));
});
test.afterEach(async () => {
  for (const context of open.splice(0)) await context.close();
  await rm(folder, { recursive: true, force: true });
});

const saleKind = `{
  kind: 'shop.sale.add',
  body: { parse: (body) => body },
  view: (body) => ({ title: 'Sale', lines: [{ text: body.item.slice(0, 10) }] }),
}`;

test('records cross from one phone to another by camera, offline, and arrive once', async () => {
  const r = await lookUp<Restaurant>('/restaurant');
  const waiter = await openBrowser('waiter');
  await setUpTill(waiter, r);
  await signIn(waiter, CASHIER);
  await waiter.context().setOffline(true);
  const codes = await waiter.evaluate(async (kind) => {
    const { flickerOffline: offline, flickerQr } = window as unknown as WithClient;
    const { createQr } = await flickerQr;
    const ids: string[] = [];
    for (const item of ['dosa', 'coffee', 'vada']) {
      ids.push(
        (await offline.save('shop.sale.add', { item: `${item} ${crypto.randomUUID()}` })).id,
      );
    }
    const kinds = [(0, eval)(`(${kind})`)];
    return [...(await createQr({ offline, kinds }).send(ids))];
  }, saleKind);
  expect(codes.length).toBeGreaterThan(1);

  const film = join(folder, 'film.y4m');
  await filmCodes(film, codes);
  const till = await openBrowser('till', cameraArgs(film));
  await setUpSecondDevice(till, r);
  await signIn(till, OWNER);
  await till.context().setOffline(true);
  // Also after a cold start: the reader is a file that is only fetched when it is needed.
  const seen = await till.evaluate(async (kind) => {
    const { flickerOffline: offline, flickerQr } = window as unknown as WithClient;
    const { createCollector, createQr, openCamera } = await flickerQr;
    const kinds = [(0, eval)(`(${kind})`)];
    const qr = createQr({ offline, kinds });
    const video = document.createElement('video');
    video.muted = true;
    document.body.append(video);
    const ending = new AbortController();
    const add = createCollector();
    const scanned = await new Promise<Parameters<typeof qr.read>[0]>((resolve, reject) => {
      const onText = async (text: string) => {
        const step = await add(text);
        if (step.state === 'done') resolve(step.scanned);
      };
      openCamera({ video, onText, signal: ending.signal }).catch(reject);
    });
    const stream = video.srcObject as MediaStream;
    ending.abort();
    const preview = await qr.read(scanned);
    const { added } = await qr.accept(preview);
    const twice = await qr.accept(await qr.read(scanned));
    return {
      from: preview.from,
      lines: preview.items.map((i) => i.view.lines[0]?.text.split(' ')[0]),
      added: added.length,
      twice: twice.added.length,
      camera: stream.getTracks().map((t) => t.readyState),
    };
  }, saleKind);
  expect(seen).toEqual({
    from: CASHIER.name,
    lines: ['dosa', 'coffee', 'vada'],
    added: 3,
    twice: 0,
    camera: ['ended'],
  });

  const arrived = async () => (await sales(r)).map((s) => [s.item.split(' ')[0], s.staff_id]);
  const expected = ['coffee', 'dosa', 'vada'].map((item) => [item, CASHIER.id]);
  await till.context().setOffline(false);
  await expect.poll(arrived).toEqual(expected);
  await waiter.context().setOffline(false);
  const unsent = () =>
    waiter.evaluate(() => (window as unknown as WithClient).flickerOffline.status().waiting);
  await expect.poll(unsent).toBe(0);
  expect(await arrived()).toEqual(expected);
});

test('the trial page shows codes and reads them', async () => {
  const phone = await openBrowser('phone');
  await phone.goto('/#gallery/qr');
  await phone.getByRole('button', { name: 'Show small record' }).click();
  await expect(phone.getByRole('img', { name: 'Made-up record' })).toBeVisible();
  const codes = await phone.evaluate(async () => {
    const { requestCodes } = await (window as unknown as WithClient).flickerQr;
    const body = Array.from({ length: 30 }, () => crypto.randomUUID()).join('');
    return [...(await requestCodes({ id: crypto.randomUUID(), kind: 'gallery.trial', body }))];
  });

  const film = join(folder, 'film.y4m');
  await filmCodes(film, codes);
  const other = await openBrowser('other', cameraArgs(film));
  await other.goto('/#gallery/qr');
  await other.getByRole('button', { name: 'Scan codes' }).click();
  await expect(other.getByRole('list', { name: 'Results' })).toContainText('Correct', {
    timeout: 20_000,
  });
  await other.getByRole('button', { name: 'Back' }).click();
  await expect(other.getByRole('button', { name: 'Scan codes' })).toBeVisible();
});

test('without a camera the trial page says so', async () => {
  const page = await openBrowser('none');
  await page.goto('/#gallery/qr');
  await page.getByRole('button', { name: 'Scan codes' }).click();
  await expect(page.getByRole('alert')).toContainText('The camera does not work');
});
