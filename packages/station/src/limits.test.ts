import { describe, expect, test } from 'vitest';
import { z } from 'zod';
import { createStationApp } from './app';
import type { LargerBody } from './limits';
import { createLogger } from './logger';
import { readJson } from './record-id';

const ALLOWED = ['https://app.flicker.example.com'];
const RECORD_ID = '22222222-2222-4222-8222-222222222222';

function makeApp(maxBodyBytes: number, largerBodies: readonly LargerBody[] = []) {
  const app = createStationApp({
    allowedOrigins: ALLOWED,
    logger: createLogger({ write: () => undefined }),
    maxBodyBytes,
    largerBodies,
  });
  app.post('/api/echo', async (c) => {
    const body = await readJson(c, z.strictObject({ text: z.string() }));
    return c.json({ size: body.text.length });
  });
  return app;
}

describe('bodyLimitMiddleware', () => {
  test('accepts body within limit', async () => {
    const app = makeApp(64);
    const res = await app.request('/api/echo', {
      method: 'POST',
      headers: {
        origin: 'https://app.flicker.example.com',
        'content-type': 'application/json',
        'x-record-id': RECORD_ID,
      },
      body: JSON.stringify({ text: 'hello' }),
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ size: 5 });
  });

  test('rejects declared Content-Length above limit', async () => {
    const app = makeApp(16);
    const res = await app.request('/api/echo', {
      method: 'POST',
      headers: {
        origin: 'https://app.flicker.example.com',
        'content-type': 'application/json',
        'content-length': '100',
        'x-record-id': RECORD_ID,
      },
      body: JSON.stringify({ text: 'x'.repeat(80) }),
    });
    expect(res.status).toBe(413);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe(
      'PAYLOAD_TOO_LARGE',
    );
  });

  test('one exact address may take more, and no other', async () => {
    const larger = (maxBytes: number) => makeApp(20, [{ path: '/api/import', maxBytes }]);
    const app = larger(40);
    app.post('/api/import', (c) => c.json({ ok: true }));
    const status = async (path: string, size: number) => {
      const headers = { origin: 'https://app.flicker.example.com', 'x-record-id': RECORD_ID };
      const body = 'x'.repeat(size);
      return (await app.request(path, { method: 'POST', headers, body })).status;
    };
    expect(await status('/api/import', 40)).toBe(200);
    expect(await status('/api/import', 41)).toBe(413);
    expect(await status('/api/import/', 21)).toBe(413);
    expect(await status('/api/echo', 21)).toBe(413);
    expect(() => larger(0)).toThrow();
  });

  test('rejects non-numeric Content-Length', async () => {
    const app = makeApp(64);
    const res = await app.request('/api/echo', {
      method: 'POST',
      headers: {
        origin: 'https://app.flicker.example.com',
        'content-type': 'application/json',
        'content-length': 'abc',
        'x-record-id': RECORD_ID,
      },
      body: '{}',
    });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('BAD_REQUEST');
  });

  test('rejects chunked ReadableStream without Content-Length when exceeding limit', async () => {
    const app = makeApp(20);
    let cancelled = false;
    const encoder = new TextEncoder();
    const chunks = ['{"text":"', '1234567890', '1234567890', '"}'];
    let idx = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        const next = chunks[idx++];
        if (next === undefined) {
          controller.close();
        } else {
          controller.enqueue(encoder.encode(next));
        }
      },
      cancel() {
        cancelled = true;
      },
    });
    const req = new Request('http://127.0.0.1/api/echo', {
      method: 'POST',
      headers: {
        origin: 'https://app.flicker.example.com',
        'content-type': 'application/json',
        'x-record-id': RECORD_ID,
      },
      body: stream,
      // Required by Node fetch for streaming request bodies.
      duplex: 'half',
    } as RequestInit);

    const res = await app.request(req);
    expect(res.status).toBe(413);
    expect(cancelled).toBe(true);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe(
      'PAYLOAD_TOO_LARGE',
    );
  });

  test('rejects oversized OPTIONS body', async () => {
    const app = makeApp(10);
    const res = await app.request('/api/echo', {
      method: 'OPTIONS',
      headers: {
        origin: 'https://app.flicker.example.com',
        'x-record-id': RECORD_ID,
      },
      body: '12345678901234567890',
    });
    expect(res.status).toBe(413);
  });

  test('rejects conflicting Content-Length and Transfer-Encoding headers', async () => {
    const app = makeApp(64);
    const res = await app.request('/api/echo', {
      method: 'POST',
      headers: {
        origin: 'https://app.flicker.example.com',
        'content-type': 'application/json',
        'content-length': '2',
        'transfer-encoding': 'chunked',
        'x-record-id': RECORD_ID,
      },
      body: '{}',
    });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('BAD_REQUEST');
  });

  test('rejects lying Content-Length that disagrees with actual bytes', async () => {
    const app = makeApp(64);
    const res = await app.request('/api/echo', {
      method: 'POST',
      headers: {
        origin: 'https://app.flicker.example.com',
        'content-type': 'application/json',
        'content-length': '5',
        'x-record-id': RECORD_ID,
      },
      body: JSON.stringify({ text: 'actual body longer' }),
    });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('BAD_REQUEST');
  });

  test('preserves AbortSignal when reconstructing c.req.raw', async () => {
    const controller = new AbortController();
    let seenSignal: AbortSignal | undefined;
    const app = createStationApp({
      allowedOrigins: ALLOWED,
      logger: createLogger({ write: () => undefined }),
      maxBodyBytes: 64,
    });
    app.post('/api/sig', (c) => {
      seenSignal = c.req.raw.signal;
      return c.json({ ok: true });
    });
    const req = new Request('http://127.0.0.1/api/sig', {
      method: 'POST',
      headers: {
        origin: 'https://app.flicker.example.com',
        'content-type': 'application/json',
        'x-record-id': RECORD_ID,
      },
      body: '{}',
      signal: controller.signal,
    });
    expect((await app.request(req)).status).toBe(200);
    expect(seenSignal).toBeDefined();
    controller.abort();
    expect(seenSignal?.aborted).toBe(true);
  });

  test('checks X-Record-Id before reading an oversized streaming body', async () => {
    const app = makeApp(10);
    let readCalled = false;
    const stream = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          readCalled = true;
          controller.enqueue(new Uint8Array(64));
          controller.close();
        },
      },
      { highWaterMark: 0 },
    );
    const req = new Request('http://127.0.0.1/api/echo', {
      method: 'POST',
      headers: {
        origin: 'https://app.flicker.example.com',
        'content-type': 'application/json',
      },
      body: stream,
      duplex: 'half',
    } as RequestInit);
    const res = await app.request(req);
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe(
      'RECORD_ID_REQUIRED',
    );
    expect(readCalled).toBe(false);
    expect(req.bodyUsed).toBe(false);
  });
});
