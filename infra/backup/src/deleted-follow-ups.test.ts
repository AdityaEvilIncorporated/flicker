import { randomUUID } from 'node:crypto';
import { discoverDockMigrationDirs } from '@flicker/db';
import { testDatabases, withClient } from '@flicker/db/testing';
import { describe, expect, test, vi } from 'vitest';
import { deleteAgain } from './deleted';

vi.setConfig({ testTimeout: 60_000 });

/** A restore deletes with its own statement. What Follow-ups holds about them must go too. */
describe('deleting again after a restore', () => {
  const cluster = testDatabases({ extraDataMigrationDirs: discoverDockMigrationDirs() });

  test('empties the birthday and what the guest wrote, and keeps the rating', async () => {
    await withClient(cluster.url('postgres', 'data'), async (c) => {
      const answered = async () => {
        const [tenant, customer, guest] = [randomUUID(), randomUUID(), randomUUID()];
        await c.query(`INSERT INTO customers (tenant_id, id, name) VALUES ($1, $2, 'Meera')`, [
          tenant,
          customer,
        ]);
        await c.query(
          `INSERT INTO dk_follow_ups_guests (tenant_id, id, customer_id, code, birthday)
           VALUES ($1, $2, $3, '0123456789abcdef', '05-14')`,
          [tenant, guest, customer],
        );
        await c.query(
          `INSERT INTO dk_follow_ups_feedback (tenant_id, id, guest_id, customer_id, day, rating, comment)
           VALUES ($1, $2, $3, $4, '2026-12-28', 2, 'Meera waited an hour')`,
          [tenant, randomUUID(), guest, customer],
        );
        return [tenant, customer, new Date().toISOString()] as const;
      };
      const [gone, kept] = [await answered(), await answered()];
      const list = { version: 1 as const, takenAt: new Date().toISOString(), customers: [gone] };
      expect(await deleteAgain(c, list)).toBe(1);
      const held = async (tenant: string) =>
        (
          await c.query(
            `SELECT g.birthday, f.comment, f.rating FROM dk_follow_ups_guests g
               JOIN dk_follow_ups_feedback f ON f.tenant_id = g.tenant_id AND f.guest_id = g.id
              WHERE g.tenant_id = $1`,
            [tenant],
          )
        ).rows;
      expect(await held(gone[0])).toEqual([{ birthday: null, comment: null, rating: 2 }]);
      expect(await held(kept[0])).toEqual([
        { birthday: '05-14', comment: 'Meera waited an hour', rating: 2 },
      ]);
    });
  });
});
