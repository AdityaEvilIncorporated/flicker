import { randomUUID } from 'node:crypto';
import { discoverDockMigrationDirs } from '@flicker/db';
import { testDatabases, withClient } from '@flicker/db/testing';
import { expect, test, vi } from 'vitest';
import { deleteAgain } from './deleted';

vi.setConfig({ testTimeout: 60_000 });

const cluster = testDatabases({ extraDataMigrationDirs: discoverDockMigrationDirs() });

/** A restore deletes with its own statement. What a slip says about them must go too. */
test('deleting again after a restore empties their slips, and none of them prints', async () => {
  await withClient(cluster.url('postgres', 'data'), async (c) => {
    const waiting = async () => {
      const [tenant, customer, outlet] = [randomUUID(), randomUUID(), randomUUID()];
      await c.query(`INSERT INTO customers (tenant_id, id, name) VALUES ($1, $2, 'Meera')`, [
        tenant,
        customer,
      ]);
      await c.query(`INSERT INTO outlets (tenant_id, id, name) VALUES ($1, $2, 'Main')`, [
        tenant,
        outlet,
      ]);
      await c.query(
        `INSERT INTO dk_printing_jobs (tenant_id, id, outlet_id, kind, thing_id, copy, practice,
                                       content, customer_id, state, waiting_since)
         VALUES ($1, $2, $3, 'kitchen', $2, false, false, '{"note": "For Meera"}', $4, 'waiting', now())`,
        [tenant, randomUUID(), outlet, customer],
      );
      return [tenant, customer, new Date().toISOString()] as const;
    };
    const [gone, kept] = [await waiting(), await waiting()];
    const list = { version: 1 as const, takenAt: new Date().toISOString(), customers: [gone] };
    expect(await deleteAgain(c, list)).toBe(1);
    const held = async (tenant: string) =>
      (await c.query(`SELECT content, state FROM dk_printing_jobs WHERE tenant_id = $1`, [tenant]))
        .rows;
    expect(await held(gone[0])).toEqual([{ content: null, state: 'skipped' }]);
    expect(await held(kept[0])).toEqual([{ content: { note: 'For Meera' }, state: 'waiting' }]);
  });
});
