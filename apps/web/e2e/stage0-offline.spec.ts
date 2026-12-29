import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, expect, test, type BrowserContext, type Page } from '@playwright/test';
import {
  CASHIER,
  lookUp,
  OWNER,
  sales,
  setUpTill,
  signIn,
  type Restaurant,
  type WithClient,
} from './restaurant';

/**
 * Stage 0 offline browser tests:
 * 1. A full disk (T-011), pretended. A really full disk fails in other ways: docs/STAGE-0-REPORT.md.
 * 2. Cross-restaurant IndexedDB encryption & isolation at rest.
 */
const save = (page: Page, item: string) =>
  page.evaluate(
    (i) => (window as unknown as WithClient).flickerOffline.save('shop.sale.add', { item: i }),
    item,
  );
const badge = (page: Page) => page.getByRole('status', { name: 'Sync' });

let profile: string;
let context: BrowserContext;

async function openBrowser(offline = false): Promise<Page> {
  context = await chromium.launchPersistentContext(profile, {
    baseURL: 'http://localhost:4173',
    viewport: { width: 390, height: 844 },
    offline,
  });
  const page = context.pages()[0] ?? (await context.newPage());
  await page.goto('/');
  return page;
}

test.beforeEach(async () => {
  profile = await mkdtemp(join(tmpdir(), 'flicker-stage0-offline-'));
});
test.afterEach(async () => {
  await context.close();
  await rm(profile, { recursive: true, force: true });
});

test('full disk (QuotaExceededError) refuses new records with STORAGE_FULL and preserves older ones', async () => {
  const r = await lookUp<Restaurant>('/restaurant');
  const page = await openBrowser();
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined));
  await setUpTill(page, r);
  await signIn(page, CASHIER);
  await expect(badge(page)).toHaveText('Synced');

  await context.setOffline(true);
  await save(page, 'before-full-1');
  await save(page, 'before-full-2');
  await expect(badge(page)).toHaveText('Offline, 2 waiting');

  // Simulate full disk inside IndexedDB while preserving the existing rows.
  await page.evaluate(() => {
    const win = window as unknown as Record<string, unknown>;
    win['__origPut'] = IDBObjectStore.prototype.put;
    win['__origAdd'] = IDBObjectStore.prototype.add;
    const fail = () => {
      throw new DOMException('Quota exceeded', 'QuotaExceededError');
    };
    IDBObjectStore.prototype.put = fail;
    IDBObjectStore.prototype.add = fail;
  });

  const result = await page.evaluate(async () => {
    try {
      await (window as unknown as WithClient).flickerOffline.save('shop.sale.add', {
        item: 'during-full',
      });
      return 'saved';
    } catch (error) {
      return String((error as { code?: string }).code ?? error);
    }
  });
  expect(result).toBe('STORAGE_FULL');

  const waitingDuringFull = await page.evaluate(
    () => (window as unknown as WithClient).flickerOffline.status().waiting,
  );
  expect(waitingDuringFull).toBe(2);
  await page.screenshot({ path: 'test-results/stage0/offline-quota-full.png' });

  // Restore storage and reconnect: only the two saved records arrive, once each.
  await page.evaluate(() => {
    const win = window as unknown as Record<string, unknown>;
    IDBObjectStore.prototype.put = win['__origPut'] as typeof IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.add = win['__origAdd'] as typeof IDBObjectStore.prototype.add;
  });
  await context.setOffline(false);
  await expect(badge(page)).toHaveText('Synced');
  expect((await sales(r)).map((s) => s.item)).toEqual(['before-full-1', 'before-full-2']);

  // Recovery: new records save and sync normally again.
  await save(page, 'after-full');
  await expect
    .poll(async () => (await sales(r)).map((s) => s.item))
    .toEqual(['after-full', 'before-full-1', 'before-full-2']);
});

test('raw IndexedDB stores ciphertext only, and restaurant B cannot read restaurant A records', async () => {
  const [a, b] = [await lookUp<Restaurant>('/restaurant'), await lookUp<Restaurant>('/restaurant')];
  const marker = 'SECRET-ALPHA-9941';
  const page = await openBrowser();
  await setUpTill(page, a);
  await signIn(page, CASHIER);
  await context.setOffline(true);
  await save(page, marker);

  // Inspect raw IndexedDB directly: no plaintext marker, staff name, or PIN anywhere.
  const rawDump = await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open('flicker-offline');
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    const out: Record<string, unknown[]> = {};
    for (const storeName of ['outbox', 'people', 'copies']) {
      const rows = await new Promise<unknown[]>((resolve, reject) => {
        const tx = db.transaction(storeName, 'readonly');
        const req = tx.objectStore(storeName).getAll();
        req.onsuccess = () => resolve(req.result as unknown[]);
        req.onerror = () => reject(req.error);
      });
      out[storeName] = rows.map((row) => {
        const r = row as Record<string, unknown>;
        return {
          ...r,
          ...(r['sealed'] ? { sealedBytes: '[binary]' } : {}),
        };
      });
    }
    const textBytes = await new Promise<string[]>((resolve, reject) => {
      const tx = db.transaction(['outbox', 'people', 'copies'], 'readonly');
      const decoder = new TextDecoder();
      const strings: string[] = [];
      let remaining = 3;
      for (const storeName of ['outbox', 'people', 'copies']) {
        const req = tx.objectStore(storeName).getAll();
        req.onsuccess = () => {
          for (const row of req.result as { sealed?: { data?: ArrayBuffer } }[]) {
            if (row.sealed?.data) strings.push(decoder.decode(row.sealed.data));
          }
          if (--remaining === 0) resolve(strings);
        };
        req.onerror = () => reject(req.error);
      }
    });
    db.close();
    return { meta: JSON.stringify(out), rawCiphertextText: textBytes.join('\n') };
  });
  expect(rawDump.meta).not.toContain(marker);
  expect(rawDump.meta).not.toContain(CASHIER.name);
  expect(rawDump.meta).not.toContain(CASHIER.pin);
  expect(rawDump.rawCiphertextText).not.toContain(marker);
  expect(rawDump.rawCiphertextText).not.toContain(CASHIER.name);

  // Hand device to restaurant B while A's row stays unsent in IndexedDB.
  await context.route('**/api/sync', (route) => route.abort());
  await context.setOffline(false);
  await context.clearCookies();
  await setUpTill(page, b);
  await signIn(page, OWNER);
  await context.unroute('**/api/sync');

  const seenByB = await page.evaluate(async () => {
    const client = (window as unknown as WithClient).flickerOffline;
    return { records: await client.records(), people: await client.people() };
  });
  expect(seenByB.records).toEqual([]);
  expect(seenByB.people.map((p) => p.name)).not.toContain(CASHIER.name);
  expect(await sales(b)).toEqual([]);
  expect(await sales(a)).toEqual([]);
});
