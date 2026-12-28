import { describe, expect, test } from 'vitest';
import { createStationApp } from './app';
import { createLogger } from './logger';

describe('createRateLimiter', () => {
  test('enforces window limit and resets after windowMs', async () => {
    let clock = 1_000;
    const app = createStationApp({
      allowedOrigins: ['https://app.flicker.example.com'],
      logger: createLogger({ write: () => undefined }),
      rateLimit: { limit: 2, windowMs: 10_000, now: () => clock },
    });
    app.get('/api/ping', (c) => c.json({ ok: true }));

    const r1 = await app.request('/api/ping', { headers: { 'cf-connecting-ip': '203.0.113.10' } });
    const r2 = await app.request('/api/ping', { headers: { 'cf-connecting-ip': '203.0.113.10' } });
    const r3 = await app.request('/api/ping', { headers: { 'cf-connecting-ip': '203.0.113.10' } });
    expect(r1.status).toBe(200);
    expect(r2.status).toBe(200);
    expect(r3.status).toBe(429);
    expect(r3.headers.get('retry-after')).toBe('10');

    // Different cf-connecting-ip has its own bucket.
    const other = await app.request('/api/ping', {
      headers: { 'cf-connecting-ip': '203.0.113.11' },
    });
    expect(other.status).toBe(200);

    clock += 10_000;
    const after = await app.request('/api/ping', {
      headers: { 'cf-connecting-ip': '203.0.113.10' },
    });
    expect(after.status).toBe(200);
  });

  test('ignores x-forwarded-for so rotating it cannot bypass the limit (L-132)', async () => {
    const app = createStationApp({
      allowedOrigins: ['https://app.flicker.example.com'],
      logger: createLogger({ write: () => undefined }),
      rateLimit: { limit: 2, windowMs: 60_000 },
    });
    app.get('/api/ping', (c) => c.json({ ok: true }));

    expect(
      (await app.request('/api/ping', { headers: { 'x-forwarded-for': '198.51.100.1' } })).status,
    ).toBe(200);
    expect(
      (await app.request('/api/ping', { headers: { 'x-forwarded-for': '198.51.100.2' } })).status,
    ).toBe(200);
    expect(
      (await app.request('/api/ping', { headers: { 'x-forwarded-for': '198.51.100.3' } })).status,
    ).toBe(429);
  });

  test('bounds memory by evicting oldest entries when maxKeys is reached', async () => {
    const app = createStationApp({
      allowedOrigins: ['https://app.flicker.example.com'],
      logger: createLogger({ write: () => undefined }),
      rateLimit: { limit: 1, windowMs: 60_000, maxKeys: 2 },
    });
    app.get('/api/ping', (c) => c.json({ ok: true }));

    expect(
      (await app.request('/api/ping', { headers: { 'cf-connecting-ip': '203.0.113.1' } })).status,
    ).toBe(200);
    expect(
      (await app.request('/api/ping', { headers: { 'cf-connecting-ip': '203.0.113.2' } })).status,
    ).toBe(200);
    // Triggers eviction of 203.0.113.1
    expect(
      (await app.request('/api/ping', { headers: { 'cf-connecting-ip': '203.0.113.3' } })).status,
    ).toBe(200);
    // 203.0.113.2 is still tracked and limited.
    expect(
      (await app.request('/api/ping', { headers: { 'cf-connecting-ip': '203.0.113.2' } })).status,
    ).toBe(429);
  });
});
