import { randomUUID } from 'node:crypto';
import { discoverDockMigrationDirs } from '@flicker/db';
import { testDatabases, withClient } from '@flicker/db/testing';
import { mountDocks } from '@flicker/dock-sdk';
import { gstinCheckDigit } from '@flicker/station/legal/check';
import { createTestRestaurants } from '@flicker/station/testing';
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { docks } from './docks';

vi.setConfig({ testTimeout: 60_000 });

const cluster = testDatabases({ extraDataMigrationDirs: discoverDockMigrationDirs() });
let world: ReturnType<typeof createTestRestaurants>;
beforeAll(() => {
  world = createTestRestaurants(cluster);
  mountDocks(world.app, docks, {
    controlDb: world.databases.control,
    dataDb: world.dataDb,
    resolveSession: world.staff.resolveTenantSession,
  });
});
afterAll(() => world.close());

/** A restaurant with every dock on, and a till where one dish after another is billed. */
async function restaurant() {
  const shop = await world.restaurant();
  await withClient(cluster.url('postgres', 'control'), async (c) => {
    // Bills need the legal details of the restaurant. Made up; the last letter of the GSTIN fits.
    const start = '08ABCDE1234F1Z';
    await c.query(
      `INSERT INTO tenant_legal (tenant_id, id, legal_name, address, gstin, fssai)
       VALUES ($1, $2, 'Made Up Foods', '1 Test Road, Jaipur 302001', $3, '12345678901234')`,
      [shop.tenantId, randomUUID(), start + gstinCheckDigit(start)],
    );
    for (const { manifest } of docks) {
      await c.query(
        'INSERT INTO tenant_docks (tenant_id, dock_id, approved, enabled) VALUES ($1, $2, true, true)',
        [shop.tenantId, manifest.id],
      );
    }
  });
  const ask = async (
    by: typeof shop.owner,
    method: 'GET' | 'POST',
    path: string,
    body?: object,
  ) => {
    const res = await by.send(method, `/api/docks/${path}`, body);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const answer = (await res.json()) as any;
    expect(res.status, `${path} ${JSON.stringify(answer)}`).toBeLessThan(300);
    return answer;
  };
  await ask(shop.owner, 'POST', 'billing/tax', {
    ...{ regime: 'regular', typedTaxClass: 'gst_5', roundToRupee: false },
    ...{ discountLimitPercent: 10, serviceCharge: null },
  });
  const till = await shop.till('manager');
  const { series, financialYear, last } = await ask(till, 'POST', 'billing/numbers/mine', {
    known: null,
  });
  let sequence = last;
  const sell = (name: string, unitPaise: number) =>
    ask(till, 'POST', 'billing/bills', {
      id: randomUUID(),
      lines: [{ name, unitPaise, amount: { unit: 'piece', count: 1 }, taxClass: null }],
      number: { series, financialYear, sequence: ++sequence },
      totalPaise: unitPaise * 1.05,
    });
  return { sell, read: (path: string) => ask(till, 'GET', `reports/${path}`) };
}

test('two restaurants, with all the real docks: each sees its own figures and no others', async () => {
  const [one, other, empty] = [await restaurant(), await restaurant(), await restaurant()];
  await one.sell('Thali', 10_000);
  await one.sell('Kheer', 4_000);
  await other.sell('Dosa', 20_000);

  const day = new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 10);
  const from = new Date(Date.parse(day) - 86_400_000).toISOString().slice(0, 10);
  const days = `fromDay=${from}&toDay=${day}`;
  const seen = async ({ read }: typeof one) => {
    const [summary, items, hours, tax] = [
      await read(`summary?${days}`),
      await read(`items?${days}`),
      await read(`hours?${days}`),
      await read(`taxes?${days}`),
    ];
    return {
      total: summary.bills.all.totalPaise,
      names: items.items.map((i: { name: string }) => i.name).sort(),
      bills: hours.hours.reduce((all: number, h: { count: number }) => all + h.count, 0),
      tax: tax.taxes.all.cgstPaise + tax.taxes.all.sgstPaise,
    };
  };
  expect(await seen(one)).toEqual({ total: 14_700, names: ['Kheer', 'Thali'], bills: 2, tax: 700 });
  expect(await seen(other)).toEqual({ total: 21_000, names: ['Dosa'], bills: 1, tax: 1_000 });
  expect(await seen(empty)).toEqual({ total: 0, names: [], bills: 0, tax: 0 });
});
