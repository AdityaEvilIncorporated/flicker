import { randomUUID } from 'node:crypto';
import { openDatabase, type Database } from '@flicker/db';
import { testDatabases, withClient } from '@flicker/db/testing';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { changeSettings, readSettings, withDefaults, type SettingsManifest } from './settings';

const cluster = testDatabases();
const a = { tenantId: randomUUID() };
const b = { tenantId: randomUUID() };
const manifest = {
  id: 'counter',
  name: 'Counter',
  settings: {
    payFirst: { label: 'Take payment first', type: 'boolean', default: true },
    greeting: { label: 'Greeting', type: 'string', default: 'Welcome' },
    minutes: { label: 'Minutes', type: 'number', default: 5 },
  },
} as const satisfies SettingsManifest;
const defaults = { payFirst: true, greeting: 'Welcome', minutes: 5 };

let db: Database;
beforeAll(() => {
  db = openDatabase(cluster.url('flicker_app', 'data'));
});
afterAll(() => db.close());

const read = (session = a) => db.withTenant(session, (tx) => readSettings(tx, session, manifest));
const change = (body: Parameters<typeof changeSettings>[3], session = a) =>
  db.withTenant(session, (tx) => changeSettings(tx, session, manifest, body));

describe('dock settings', () => {
  test('start with the defaults, and one restaurant never changes another', async () => {
    expect(await read()).toEqual(defaults);
    expect(await change({ payFirst: false, greeting: 'नमस्ते "&' })).toEqual({
      ...defaults,
      payFirst: false,
      greeting: 'नमस्ते "&',
    });
    expect(await read()).toMatchObject({ payFirst: false, greeting: 'नमस्ते "&' });
    expect(await read(b)).toEqual(defaults);
  });

  test('two changes at once both stay, and null goes back to the default', async () => {
    await Promise.all([change({ minutes: 9 }, b), change({ greeting: 'Hi' }, b)]);
    expect(await read(b)).toEqual({ payFirst: true, greeting: 'Hi', minutes: 9 });
    expect(await change({ minutes: null, payFirst: false }, b)).toEqual({
      payFirst: false,
      greeting: 'Hi',
      minutes: 5,
    });
    const stored = await withClient(cluster.url('postgres', 'data'), (c) =>
      c.query(`SELECT chosen FROM dock_settings WHERE tenant_id = $1`, [b.tenantId]),
    );
    expect(stored.rows).toEqual([{ chosen: { payFirst: false, greeting: 'Hi' } }]);
  });

  test.each([
    [{ payFirst: 'yes' }],
    [{ minutes: Number.NaN }],
    [{ greeting: 'x'.repeat(1_001) }],
    [{ greeting: 'a\0b' }],
    [{ unknown: true }],
    [{ constructor: true }],
    [{ minutes: 7, unknown: null }],
  ])('refuses %j and changes nothing', async (body) => {
    const before = await read();
    await expect(change(body as never)).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    expect(await read()).toEqual(before);
  });

  test('a stored value of the wrong type gives the default', () => {
    expect(withDefaults(manifest, { minutes: '9', payFirst: null, old: 1 })).toEqual(defaults);
  });
});
