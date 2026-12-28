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

  test('collapses IPv6 to /64, normalizes IPv4-mapped IPv6, and isolates invalid headers', async () => {
    const app = createStationApp({
      allowedOrigins: ['https://app.flicker.example.com'],
      logger: createLogger({ write: () => undefined }),
      rateLimit: { limit: 1, windowMs: 60_000 },
    });
    app.get('/api/ping', (c) => c.json({ ok: true }));

    // Same IPv6 /64 shares one bucket.
    expect(
      (await app.request('/api/ping', { headers: { 'cf-connecting-ip': '2001:db8:1:2::1' } }))
        .status,
    ).toBe(200);
    expect(
      (await app.request('/api/ping', { headers: { 'cf-connecting-ip': '2001:db8:1:2::abcd' } }))
        .status,
    ).toBe(429);
    // Different /64 gets its own bucket.
    expect(
      (await app.request('/api/ping', { headers: { 'cf-connecting-ip': '2001:db8:1:3::1' } }))
        .status,
    ).toBe(200);

    // IPv4-mapped IPv6 shares bucket with plain IPv4.
    expect(
      (await app.request('/api/ping', { headers: { 'cf-connecting-ip': '203.0.113.50' } })).status,
    ).toBe(200);
    expect(
      (await app.request('/api/ping', { headers: { 'cf-connecting-ip': '::ffff:203.0.113.50' } }))
        .status,
    ).toBe(429);

    // Invalid/comma-joined header is isolated from missing-header 'local' bucket.
    expect(
      (
        await app.request('/api/ping', {
          headers: { 'cf-connecting-ip': '203.0.113.1, 203.0.113.2' },
        })
      ).status,
    ).toBe(200);
    expect(
      (await app.request('/api/ping', { headers: { 'cf-connecting-ip': 'not-an-ip' } })).status,
    ).toBe(429);
    expect((await app.request('/api/ping')).status).toBe(200);
  });

  test('moves reset buckets to the tail so newer buckets are not evicted first', async () => {
    let clock = 0;
    const app = createStationApp({
      allowedOrigins: ['https://app.flicker.example.com'],
      logger: createLogger({ write: () => undefined }),
      rateLimit: { limit: 1, windowMs: 100, maxKeys: 2, now: () => clock },
    });
    app.get('/api/ping', (c) => c.json({ ok: true }));

    // A inserted at t=0 (expires 100), B inserted at t=50 (expires 150).
    expect(
      (await app.request('/api/ping', { headers: { 'cf-connecting-ip': '203.0.113.1' } })).status,
    ).toBe(200);
    clock = 50;
    expect(
      (await app.request('/api/ping', { headers: { 'cf-connecting-ip': '203.0.113.2' } })).status,
    ).toBe(200);
    // At t=110 A resets (new expiry 210), moving behind B (expiry 150).
    clock = 110;
    expect(
      (await app.request('/api/ping', { headers: { 'cf-connecting-ip': '203.0.113.1' } })).status,
    ).toBe(200);
    // At t=120 C triggers eviction of B (oldest expiry 150), keeping A active.
    clock = 120;
    expect(
      (await app.request('/api/ping', { headers: { 'cf-connecting-ip': '203.0.113.3' } })).status,
    ).toBe(200);
    expect(
      (await app.request('/api/ping', { headers: { 'cf-connecting-ip': '203.0.113.1' } })).status,
    ).toBe(429);
  });
});
