import { describe, expect, test } from 'vitest';
import { createStationApp } from './app';
import { createLogger } from './logger';

const ALLOWED = ['https://app.flicker.example.com', 'https://order.flicker.example.com'];
const RECORD_ID = '33333333-3333-4333-8333-333333333333';

describe('originCheckMiddleware', () => {
  const makeApp = () => {
    const app = createStationApp({
      allowedOrigins: ALLOWED,
      logger: createLogger({ write: () => undefined }),
    });
    app.get('/api/ping', (c) => c.json({ ok: true }));
    app.post('/api/mutate', (c) => c.json({ ok: true }));
    app.put('/api/mutate', (c) => c.json({ ok: true }));
    app.patch('/api/mutate', (c) => c.json({ ok: true }));
    app.delete('/api/mutate', (c) => c.json({ ok: true }));
    return app;
  };

  test('allows GET without Origin', async () => {
    const res = await makeApp().request('/api/ping');
    expect(res.status).toBe(200);
  });

  test('allows exact Origin on all changing methods', async () => {
    const app = makeApp();
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      const res = await app.request('/api/mutate', {
        method,
        headers: {
          origin: 'https://app.flicker.example.com',
          'x-record-id': RECORD_ID,
        },
      });
      expect(res.status).toBe(200);
    }
  });

  test('blocks sister addresses, spoofs, null, missing, wrong scheme/port, and trailing slash', async () => {
    const app = makeApp();
    const badOrigins: (string | undefined)[] = [
      undefined,
      'null',
      'https://soma.example.com',
      'https://api.example.com',
      'https://sister.flicker.example.com',
      'https://app.flicker.example.com.evil.test',
      'http://app.flicker.example.com',
      'https://app.flicker.example.com:8443',
      'https://app.flicker.example.com/',
    ];
    for (const origin of badOrigins) {
      const headers: Record<string, string> = { 'x-record-id': RECORD_ID };
      if (origin !== undefined) headers['origin'] = origin;
      const res = await app.request('/api/mutate', { method: 'POST', headers });
      expect(res.status).toBe(403);
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe('INVALID_ORIGIN');
    }
  });

  test('rejects invalid allowedOrigins at startup', () => {
    const invalid = [
      ['*'],
      ['https://*.example.com'],
      ['https://app.example.com/'],
      ['https://app.example.com/path'],
      ['https://app.example.com.'],
      ['https://app.example.com:0'],
      ['http://app.example.com'],
      ['not-a-url'],
    ];
    for (const list of invalid) {
      expect(() => createStationApp({ allowedOrigins: list })).toThrow();
    }
    expect(() => createStationApp({ allowedOrigins: ['http://localhost:5173'] })).not.toThrow();
    expect(() =>
      createStationApp({
        allowedOrigins: ['http://localhost:5173'],
        allowLoopbackHttp: false,
      }),
    ).toThrow();
  });
});
