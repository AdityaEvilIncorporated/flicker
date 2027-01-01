import { randomUUID } from 'node:crypto';
import { discoverDockMigrationDirs } from '@flicker/db';
import { testDatabases, withClient } from '@flicker/db/testing';
import { describe, expect, test, vi } from 'vitest';
import { deleteAgain } from './deleted';

vi.setConfig({ testTimeout: 60_000 });

/** A restore deletes with its own statement. What the punch card holds about them must go too. */
describe('deleting again after a restore', () => {
  const cluster = testDatabases({ extraDataMigrationDirs: discoverDockMigrationDirs() });

  test('empties the birthday and the typed bill numbers, and keeps the stamps', async () => {
    await withClient(cluster.url('postgres', 'data'), async (c) => {
      const stamped = async () => {
        const [tenant, customer, card] = [randomUUID(), randomUUID(), randomUUID()];
        await c.query(`INSERT INTO customers (tenant_id, id, name) VALUES ($1, $2, 'Meera')`, [
          tenant,
          customer,
        ]);
        await c.query(
          `INSERT INTO dk_punch_card_cards (tenant_id, id, customer_id, code, birthday)
           VALUES ($1, $2, $3, '0123456789abcdef', '05-14')`,
          [tenant, card, customer],
        );
        await c.query(
          `INSERT INTO dk_punch_card_stamps
             (tenant_id, id, card_id, customer_id, reference, reference_mark, day, turn, made_offline, given_at)
           VALUES ($1, $2, $3, $4, 'MEERA 12', '0a1b2c3d', '2026-12-28', 1, false, now())`,
          [tenant, randomUUID(), card, customer],
        );
        return [tenant, customer, new Date().toISOString()] as const;
      };
      const [gone, kept] = [await stamped(), await stamped()];
      const list = { version: 1 as const, takenAt: new Date().toISOString(), customers: [gone] };
      expect(await deleteAgain(c, list)).toBe(1);
      const held = async (tenant: string) =>
        (
          await c.query(
            `SELECT k.birthday, s.reference FROM dk_punch_card_cards k
               JOIN dk_punch_card_stamps s ON s.tenant_id = k.tenant_id AND s.card_id = k.id
              WHERE k.tenant_id = $1`,
            [tenant],
          )
        ).rows;
      expect(await held(gone[0])).toEqual([{ birthday: null, reference: null }]);
      expect(await held(kept[0])).toEqual([{ birthday: '05-14', reference: 'MEERA 12' }]);
    });
  });
});
