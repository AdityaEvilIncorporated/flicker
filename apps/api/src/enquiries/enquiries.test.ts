import { randomUUID } from 'node:crypto';
import { openDatabase, type Database } from '@flicker/db';
import { testDatabases, withClient } from '@flicker/db/testing';
import { createLogger } from '@flicker/station';
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { createApp } from '../app';

const cluster = testDatabases();
const ORIGIN = 'https://www.flicker.example.com';
let controlDb: Database;
let dataDb: Database;
let app: ReturnType<typeof createApp>;
let logged: string[];
let clock: number;

const sql = (text: string, values: unknown[] = []) =>
  withClient(cluster.url('postgres', 'control'), async (c) => (await c.query(text, values)).rows);

beforeAll(() => {
  controlDb = openDatabase(cluster.url('flicker_app', 'control'));
  dataDb = openDatabase(cluster.url('flicker_app', 'data'));
});
afterAll(async () => {
  await controlDb.close();
  await dataDb.close();
});
beforeEach(async () => {
  await sql('DELETE FROM enquiries');
  logged = [];
  clock = Date.now();
  app = createApp({
    allowedOrigins: [ORIGIN],
    databases: { control: controlDb, data: dataDb },
    logger: createLogger({ write: (line: string) => void logged.push(line) }),
    now: () => clock,
  });
});

const FILLED = {
  about: 'contact',
  name: 'Asha Rao',
  reach: '+91 98000 00000',
  restaurant: 'Test Cafe, Pune',
  message: 'Do you print bills?\r\nThank you',
  website: '',
};
const send = (
  fields: Record<string, string>,
  { ip = '203.0.113.1', origin = ORIGIN }: { ip?: string; origin?: string } = {},
) =>
  app.request('/api/enquiries', {
    method: 'POST',
    headers: {
      origin,
      'cf-connecting-ip': ip,
      'content-type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams(fields).toString(),
  });

describe('the forms of the public site', () => {
  test('a message is saved, and the visitor sees that it arrived', async () => {
    const res = await send(FILLED);
    expect([res.status, res.headers.get('location')]).toEqual([303, '/message-sent']);
    expect(
      await sql('SELECT about, name, reach, restaurant, message, done_at FROM enquiries'),
    ).toEqual([
      {
        about: 'contact',
        name: 'Asha Rao',
        reach: '+91 98000 00000',
        restaurant: 'Test Cafe, Pune',
        message: 'Do you print bills?\nThank you',
        done_at: null,
      },
    ]);
  });

  test('sent twice it is one message, and the boxes that may stay empty may', async () => {
    const short = { ...FILLED, about: 'demo', restaurant: '', message: ' ' };
    expect((await send(short)).status).toBe(303);
    expect((await send(short)).status).toBe(303);
    expect(await sql('SELECT restaurant, message FROM enquiries')).toEqual([
      { restaurant: null, message: null },
    ]);
  });

  test('what cannot be answered or is not from the site is refused', async () => {
    for (const wrong of [
      { reach: 'call me' },
      { reach: '12' },
      { reach: '- - - - - - -' },
      { name: ' ' },
      { about: 'other' },
      { message: 'x'.repeat(2001) },
      { extra: '1' },
    ]) {
      const ip = `203.0.113.${10 + Object.keys(wrong).length + Math.floor(Math.random() * 200)}`;
      expect((await send({ ...FILLED, ...wrong }, { ip })).status, JSON.stringify(wrong)).toBe(400);
    }
    expect((await send(FILLED, { origin: 'https://elsewhere.example' })).status).toBe(403);
    expect(await sql('SELECT 1 FROM enquiries')).toEqual([]);
  });

  test('a program that fills in the hidden box is told nothing, and nothing is saved', async () => {
    const res = await send({ ...FILLED, website: 'https://spam.example' });
    expect(res.headers.get('location')).toBe('/message-sent');
    expect(await sql('SELECT 1 FROM enquiries')).toEqual([]);
  });

  test('five an hour from one address, and 300 a day from all together', async () => {
    const from = async (ip: string, n: number) =>
      (await send({ ...FILLED, message: `Message ${ip} ${n}` }, { ip })).status;
    for (let n = 0; n < 5; n++) expect(await from('203.0.113.1', n)).toBe(303);
    expect(await from('203.0.113.1', 5)).toBe(429);
    for (let n = 5; n < 300; n++) await from(`198.51.100.${Math.floor(n / 5)}`, n);
    expect(await from('192.0.2.1', 0)).toBe(429);
    expect(await sql('SELECT count(*)::int AS n FROM enquiries')).toEqual([{ n: 300 }]);
    clock += 25 * 60 * 60_000;
    expect(await from('192.0.2.1', 1)).toBe(303);
  });

  test('no word of it is in the log, also when it is refused', async () => {
    await send(FILLED);
    await send({ ...FILLED, about: 'other' });
    expect(logged.length).toBeGreaterThan(0);
    expect(logged.join('\n')).not.toMatch(/Asha|98000|Test Cafe|print bills/);
  });

  test('the server cannot read them back, and an owner has no way to them', async () => {
    await send(FILLED);
    for (const role of ['flicker_app', 'flicker_auth', 'flicker_jobs'] as const) {
      await withClient(cluster.url(role, 'control'), async (c) => {
        await expect(c.query('SELECT name FROM enquiries')).rejects.toThrow(/permission denied/);
      });
    }
    await withClient(cluster.url('flicker_admin', 'control'), async (c) => {
      // Nobody of the team, and someone who is not on it.
      expect((await c.query('SELECT name FROM enquiries')).rows).toEqual([]);
      await c.query(`SELECT set_config('app.user_id', $1, false)`, [randomUUID()]);
      expect((await c.query('SELECT name FROM enquiries')).rows).toEqual([]);
    });
  });
});
