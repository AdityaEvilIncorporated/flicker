import { describe, expect, test } from 'vitest';
import { z } from 'zod';
import { createStationApp } from './app';
import { createLogger } from './logger';
import { readJson } from './record-id';

const ALLOWED = ['https://app.flicker.example.com'];
const RECORD_ID = '22222222-2222-4222-8222-222222222222';

function makeApp(maxBodyBytes: number) {
  const app = createStationApp({
    allowedOrigins: ALLOWED,
    logger: createLogger({ write: () => undefined }),
    maxBodyBytes,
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
});
