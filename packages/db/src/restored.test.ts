import { expect, test } from 'vitest';
import { testDatabases, withClient } from './testing';

const cluster = testDatabases();

/** Bill numbers depend on this: after a restore the server may not know what is on paper already. */
test('a database knows that it was put back from a backup, as the app too can ask', async () => {
  const restored = (url: string) =>
    withClient(url, async (c) => (await c.query('SELECT app.was_restored() AS yes')).rows[0]?.yes);
  const url = cluster.url('flicker_app', 'data');
  expect(await restored(url)).toBe(false);
  // As a restore does: a new database with everything of the old one in it.
  await withClient(cluster.url('postgres', 'postgres'), async (c) => {
    await c.query('CREATE DATABASE put_back TEMPLATE flicker_data');
    await c.query('GRANT CONNECT ON DATABASE put_back TO flicker_app');
  });
  expect(await restored(url.replace('flicker_data', 'put_back'))).toBe(true);
  expect(await restored(url)).toBe(false);
});
