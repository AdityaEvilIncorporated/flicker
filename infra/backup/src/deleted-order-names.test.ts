import { randomUUID } from 'node:crypto';
import { discoverDockMigrationDirs } from '@flicker/db';
import { testDatabases, withClient } from '@flicker/db/testing';
import { describe, expect, test, vi } from 'vitest';
import { deleteAgain } from './deleted';

vi.setConfig({ testTimeout: 60_000 });

/** A restore deletes with its own statement. The name kept on an order must go too. */
describe('deleting again after a restore', () => {
  const cluster = testDatabases({ extraDataMigrationDirs: discoverDockMigrationDirs() });

  test('empties the names typed with orders, of the deleted and of nobody else', async () => {
    await withClient(cluster.url('postgres', 'data'), async (c) => {
      const ordered = async () => {
        const [tenant, customer] = [randomUUID(), randomUUID()];
        await c.query(`INSERT INTO customers (tenant_id, id, name) VALUES ($1, $2, 'Meera')`, [
          tenant,
          customer,
        ]);
        await c.query(
          `INSERT INTO dk_orders_orders
             (tenant_id, id, channel, customer_id, guest_name, stage, source, placed_at)
           VALUES ($1, $2, 'parcel', $3, 'Meera R', 'draft', 'diner', now())`,
          [tenant, randomUUID(), customer],
        );
        return [tenant, customer, new Date().toISOString()] as const;
      };
      const [gone, kept] = [await ordered(), await ordered()];
      const list = { version: 1 as const, takenAt: new Date().toISOString(), customers: [gone] };
      expect(await deleteAgain(c, list)).toBe(1);
      const name = async (tenant: string) =>
        (await c.query('SELECT guest_name FROM dk_orders_orders WHERE tenant_id = $1', [tenant]))
          .rows;
      expect(await name(gone[0])).toEqual([{ guest_name: null }]);
      expect(await name(kept[0])).toEqual([{ guest_name: 'Meera R' }]);
    });
  });
});
