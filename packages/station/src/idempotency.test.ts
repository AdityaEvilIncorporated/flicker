import { describe, expect, test } from 'vitest';
import { z } from 'zod';
import { createStationApp } from './app';
import { createMemoryIdempotencyStore, insertIdempotent, runIdempotent } from './idempotency';
import { createLogger } from './logger';
import { readJson } from './record-id';

const ALLOWED = ['https://app.flicker.example.com'];
const ID_1 = '44444444-4444-4444-8444-444444444444';
const ID_2 = '55555555-5555-4555-8555-555555555555';
const TENANT_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const TENANT_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

describe('record id and idempotency', () => {
  test('requires valid X-Record-Id on changing methods and verifies body.id matches', async () => {
    const app = createStationApp({
      allowedOrigins: ALLOWED,
      logger: createLogger({ write: () => undefined }),
    });
    const schema = z.strictObject({ id: z.uuid(), name: z.string() });
    app.post('/api/things', async (c) => c.json(await readJson(c, schema), 201));
    app.put('/api/things', (c) => c.json({ ok: true }));
    app.patch('/api/things', (c) => c.json({ ok: true }));
    app.delete('/api/things', (c) => c.json({ ok: true }));

    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      const missing = await app.request('/api/things', {
        method,
        headers: { origin: 'https://app.flicker.example.com' },
      });
      expect(missing.status).toBe(400);
      expect(((await missing.json()) as { error: { code: string } }).error.code).toBe(
        'RECORD_ID_REQUIRED',
      );
    }

    const mismatch = await app.request('/api/things', {
      method: 'POST',
      headers: {
        origin: 'https://app.flicker.example.com',
        'content-type': 'application/json',
        'x-record-id': ID_1,
      },
      body: JSON.stringify({ id: ID_2, name: 'Mismatch' }),
    });
    expect(mismatch.status).toBe(400);
    expect(((await mismatch.json()) as { error: { code: string } }).error.code).toBe(
      'RECORD_ID_MISMATCH',
    );
  });

  test('runIdempotent replays once, coalesces concurrent sends, and isolates tenants', async () => {
    const store = createMemoryIdempotencyStore();
    const calls: string[] = [];
    const app = createStationApp({
      allowedOrigins: ALLOWED,
      logger: createLogger({ write: () => undefined }),
    });
    app.post('/api/orders', async (c) => {
      const tenant = c.req.header('x-test-tenant') ?? TENANT_A;
      return runIdempotent(c, {
        scope: tenant,
        store,
        run: async () => {
          calls.push(`${tenant}:${c.get('recordId')}`);
          await new Promise((r) => setTimeout(r, 15));
          return { status: 201, body: { tenant, id: c.get('recordId'), seq: calls.length } };
        },
      });
    });

    const send = (tenant: string, id: string) =>
      app.request('/api/orders', {
        method: 'POST',
        headers: {
          origin: 'https://app.flicker.example.com',
          'x-record-id': id,
          'x-test-tenant': tenant,
        },
      });

    // Two concurrent requests for Tenant A with the same record id run once.
    const [a1, a2] = await Promise.all([send(TENANT_A, ID_1), send(TENANT_A, ID_1)]);
    expect([a1.status, a2.status].sort()).toEqual([200, 201]);
    const a1Body = (await a1.json()) as { tenant: string; seq: number };
    const a2Body = (await a2.json()) as { tenant: string; seq: number };
    expect(a1Body).toEqual(a2Body);
    expect(calls).toEqual([`${TENANT_A}:${ID_1}`]);

    // Sequential replay returns 200 with X-Idempotent-Replay: true.
    const a3 = await send(TENANT_A, ID_1);
    expect(a3.status).toBe(200);
    expect(a3.headers.get('x-idempotent-replay')).toBe('true');
    expect(await a3.json()).toEqual(a1Body);
    expect(calls).toHaveLength(1);

    // Tenant B sending the exact same record id is isolated and executes independently.
    const b1 = await send(TENANT_B, ID_1);
    expect(b1.status).toBe(201);
    expect(b1.headers.get('x-idempotent-replay')).toBeNull();
    expect(((await b1.json()) as { tenant: string; seq: number }).tenant).toBe(TENANT_B);
    expect(calls).toHaveLength(2);
  });

  test('insertIdempotent handles insert, replay, and missing conflict row', async () => {
    const first = await insertIdempotent({
      insert: async () => [{ id: ID_1, name: 'Main' }],
      find: async () => undefined,
    });
    expect(first).toEqual({ record: { id: ID_1, name: 'Main' }, replay: false });

    const second = await insertIdempotent({
      insert: async () => [],
      find: async () => ({ id: ID_1, name: 'Main' }),
    });
    expect(second).toEqual({ record: { id: ID_1, name: 'Main' }, replay: true });

    await expect(
      insertIdempotent({ insert: async () => [], find: async () => undefined }),
    ).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  test('normalizes UUID case and keeps parameterized and middleware paths distinct', async () => {
    const store = createMemoryIdempotencyStore();
    let count = 0;
    const app = createStationApp({
      allowedOrigins: ALLOWED,
      logger: createLogger({ write: () => undefined }),
    });
    const schema = z.strictObject({ id: z.uuid() });
    app.post('/api/items/:target', async (c) => {
      const body = await readJson(c, schema);
      return runIdempotent(c, {
        scope: TENANT_A,
        store,
        run: async () => ({
          status: 201,
          body: { target: c.req.param('target'), id: body.id.toLowerCase(), n: ++count },
        }),
      });
    });

    let mwCount = 0;
    app.use('/api/mw/*', async (c) =>
      runIdempotent(c, {
        scope: TENANT_A,
        store,
        run: async () => ({ status: 201, body: { path: c.req.path, n: ++mwCount } }),
      }),
    );

    const upper = ID_1.toUpperCase();
    const first = await app.request('/api/items/one', {
      method: 'POST',
      headers: {
        origin: 'https://app.flicker.example.com',
        'content-type': 'application/json',
        'x-record-id': upper,
      },
      body: JSON.stringify({ id: ID_1 }),
    });
    expect(first.status).toBe(201);
    expect(first.headers.get('x-record-id')).toBe(ID_1);

    const replay = await app.request('/api/items/one', {
      method: 'POST',
      headers: {
        origin: 'https://app.flicker.example.com',
        'content-type': 'application/json',
        'x-record-id': ID_1,
      },
      body: JSON.stringify({ id: upper }),
    });
    expect(replay.status).toBe(200);
    expect(replay.headers.get('x-idempotent-replay')).toBe('true');
    expect(count).toBe(1);

    // Different resolved path with the same record id must not collide.
    const otherTarget = await app.request('/api/items/two', {
      method: 'POST',
      headers: {
        origin: 'https://app.flicker.example.com',
        'content-type': 'application/json',
        'x-record-id': ID_1,
      },
      body: JSON.stringify({ id: ID_1 }),
    });
    expect(otherTarget.status).toBe(201);
    expect(count).toBe(2);
    expect(((await otherTarget.json()) as { target: string }).target).toBe('two');

    // Middleware pattern routes must also use c.req.path instead of wildcard routePath.
    const mwA = await app.request('/api/mw/a', {
      method: 'POST',
      headers: { origin: 'https://app.flicker.example.com', 'x-record-id': ID_2 },
    });
    const mwB = await app.request('/api/mw/b', {
      method: 'POST',
      headers: { origin: 'https://app.flicker.example.com', 'x-record-id': ID_2 },
    });
    expect(mwA.status).toBe(201);
    expect(mwB.status).toBe(201);
    expect(mwCount).toBe(2);
  });

  test('does not mark concurrent non-2xx responses as replays and validates scope', async () => {
    const store = createMemoryIdempotencyStore();
    const app = createStationApp({
      allowedOrigins: ALLOWED,
      logger: createLogger({ write: () => undefined }),
    });
    let calls = 0;
    app.post('/api/fail', async (c) =>
      runIdempotent(c, {
        scope: TENANT_A,
        store,
        run: async () => {
          calls += 1;
          await new Promise((r) => setTimeout(r, 15));
          return { status: 409, body: { error: { code: 'CONFLICT' } } };
        },
      }),
    );
    app.post('/api/bad-scope', async (c) =>
      runIdempotent(c, {
        scope: 'bad\0scope',
        store,
        run: async () => ({ status: 201, body: { ok: true } }),
      }),
    );
    const sendFail = () =>
      app.request('/api/fail', {
        method: 'POST',
        headers: { origin: 'https://app.flicker.example.com', 'x-record-id': ID_1 },
      });
    const [r1, r2] = await Promise.all([sendFail(), sendFail()]);
    expect(r1.status).toBe(409);
    expect(r2.status).toBe(409);
    expect(r1.headers.get('x-idempotent-replay')).toBeNull();
    expect(r2.headers.get('x-idempotent-replay')).toBeNull();
    expect(calls).toBe(1);

    const retry = await sendFail();
    expect(retry.status).toBe(409);
    expect(calls).toBe(2);

    const badScope = await app.request('/api/bad-scope', {
      method: 'POST',
      headers: { origin: 'https://app.flicker.example.com', 'x-record-id': ID_1 },
    });
    expect(badScope.status).toBe(500);
  });

  test('memory store enforces maxEntryBytes and maxTotalBytes', () => {
    const store = createMemoryIdempotencyStore({
      maxEntries: 10,
      maxEntryBytes: 30,
      maxTotalBytes: 40,
    });
    store.set('huge', { status: 201, body: { text: 'x'.repeat(50) } });
    expect(store.get('huge')).toBeUndefined();

    store.set('a', { status: 201, body: { v: '123456789012345' } });
    store.set('b', { status: 201, body: { v: '123456789012345' } });
    // Second entry evicts the first to stay within 40 bytes.
    expect(store.get('a')).toBeUndefined();
    expect(store.get('b')).toBeDefined();
  });
});
