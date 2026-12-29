import { randomUUID } from 'node:crypto';
import { discoverDockMigrationDirs } from '@flicker/db';
import { testDatabases, withClient } from '@flicker/db/testing';
import { describe, expect, test, vi } from 'vitest';
import { deleteAgain } from './deleted';

vi.setConfig({ testTimeout: 60_000 });

/** A restore deletes with its own statement. What docks wrote about those people must go too. */
describe('deleting again after a restore', () => {
  const cluster = testDatabases({ extraDataMigrationDirs: discoverDockMigrationDirs() });

  test('empties the notes of everybody deleted, and of nobody else', async () => {
    await withClient(cluster.url('postgres', 'data'), async (c) => {
      const booked = async () => {
        const [tenant, customer] = [randomUUID(), randomUUID()];
        await c.query(`INSERT INTO customers (tenant_id, id, name) VALUES ($1, $2, 'Meera')`, [
          tenant,
          customer,
        ]);
        for (let i = 0; i < 2; i++) {
          await c.query(
            `INSERT INTO dk_tables_guests (tenant_id, id, customer_id, guests, note, arrived_at)
             VALUES ($1, $2, $3, 2, 'Allergic to nuts', now())`,
            [tenant, randomUUID(), customer],
          );
        }
        return [tenant, customer, new Date().toISOString()] as const;
      };
      const [a, b, kept] = [await booked(), await booked(), await booked()];
      const list = { version: 1 as const, takenAt: new Date().toISOString(), customers: [a, b] };
      expect(await deleteAgain(c, list)).toBe(2);
      const notes = async (tenant: string) =>
        (await c.query('SELECT note FROM dk_tables_guests WHERE tenant_id = $1', [tenant])).rows;
      expect([...(await notes(a[0])), ...(await notes(b[0]))]).toEqual(
        Array(4).fill({ note: null }),
      );
      expect(await notes(kept[0])).toEqual(Array(2).fill({ note: 'Allergic to nuts' }));
    });
  });
});
