import { HTTPException } from 'hono/http-exception';
import { describe, expect, test } from 'vitest';
import { z } from 'zod';
import { createStationApp } from './app';
import { AppError, classifyError, extractPgCode } from './errors';
import { createLogger } from './logger';
import { readJson } from './record-id';

const ALLOWED = ['https://app.flicker.example.com'];
const MARKER = 'FLICKER_MARKER_99182';
const SAMPLE_NAME = 'Rohan Sharma';
const SAMPLE_PHONE = '+919000012345';
const SAMPLE_CODE = '839204';
const QUERY_MARKER = 'QUERY_LEAK_7741';
const SECRETS = [MARKER, SAMPLE_NAME, SAMPLE_PHONE, SAMPLE_CODE, QUERY_MARKER];

function assertNoLeak(value: string) {
  for (const s of SECRETS) {
    expect(value).not.toContain(s);
  }
}

describe('classifyError', () => {
  test('walks cause chain for SQLSTATE codes and handles cycles', () => {
    const inner = { code: '23505', detail: MARKER };
    expect(extractPgCode(new Error(MARKER, { cause: inner }))).toBe('23505');

    const cycle: { cause?: unknown } = {};
    cycle.cause = cycle;
    expect(extractPgCode(cycle)).toBeUndefined();
  });

  test('a full queue for the database is busy, however it is wrapped, and says when to try again', () => {
    const busy = {
      ...{ code: 'SERVICE_UNAVAILABLE', status: 503 },
      ...{ message: 'Service temporarily unavailable', retryAfterSeconds: 2 },
    };
    const full = new Error('timeout exceeded when trying to connect');
    expect(classifyError(full)).toEqual(busy);
    expect(classifyError(new Error(MARKER, { cause: full }))).toEqual(busy);
    expect(classifyError({ code: '53300' })).toEqual({ ...busy, pgCode: '53300' });
    expect(classifyError(new Error('Nothing was saved'))).toMatchObject({ status: 500 });
  });

  test('maps known SQLSTATE codes without leaking messages or details', () => {
    const wrapped = (code: string) =>
      Object.assign(new Error(`${MARKER} ${SAMPLE_PHONE}`), {
        cause: { code, detail: SAMPLE_NAME, hint: SAMPLE_CODE },
      });

    expect(classifyError(wrapped('23505'))).toEqual({
      code: 'CONFLICT',
      status: 409,
      message: 'Record already exists',
      pgCode: '23505',
    });
    expect(classifyError(wrapped('23503'))).toEqual({
      code: 'REFERENCE_INVALID',
      status: 409,
      message: 'Referenced record not found',
      pgCode: '23503',
    });
    expect(classifyError(wrapped('23514'))).toEqual({
      code: 'VALIDATION_FAILED',
      status: 400,
      message: 'Invalid request data',
      pgCode: '23514',
    });
    expect(classifyError(wrapped('42501'))).toEqual({
      code: 'FORBIDDEN',
      status: 403,
      message: 'Action not allowed',
      pgCode: '42501',
    });
    expect(classifyError(wrapped('08006'))).toEqual({
      code: 'SERVICE_UNAVAILABLE',
      status: 503,
      message: 'Service temporarily unavailable',
      pgCode: '08006',
    });
    // Stopped by Postgres because two requests waited for each other: it can be sent again.
    for (const pgCode of ['40P01', '40001']) {
      expect(classifyError(wrapped(pgCode))).toMatchObject({ status: 503, pgCode });
    }
    expect(classifyError(wrapped('42P01'))).toEqual({
      code: 'DATABASE_ERROR',
      status: 500,
      message: 'Internal server error',
      pgCode: '42P01',
    });
    expect(classifyError(Object.assign(new Error(MARKER), { code: 'EPIPE' }))).toEqual({
      code: 'INTERNAL_ERROR',
      status: 500,
      message: 'Internal server error',
    });
    expect(classifyError(new SyntaxError(`bad regexp ${MARKER}`))).toEqual({
      code: 'INTERNAL_ERROR',
      status: 500,
      message: 'Internal server error',
    });
  });

  test('strips HTTPException messages and Zod paths/keys', () => {
    const httpErr = new HTTPException(400, {
      message: `${MARKER} ${SAMPLE_NAME} ${SAMPLE_PHONE}`,
    });
    expect(classifyError(httpErr)).toEqual({
      code: 'BAD_REQUEST',
      status: 400,
      message: 'Bad request',
    });

    const schema = z.strictObject({ phone: z.string().min(10) });
    const parsed = schema.safeParse({ phone: '1', [MARKER]: SAMPLE_PHONE });
    expect(parsed.success).toBe(false);
    const result = classifyError(parsed.error);
    expect(result.code).toBe('VALIDATION_FAILED');
    expect(result.status).toBe(400);
    assertNoLeak(JSON.stringify(result));
  });
});

describe('safe error responses and logs', () => {
  test('never leaks markers across responses, headers, or logs', async () => {
    const logs: string[] = [];
    const app = createStationApp({
      allowedOrigins: ALLOWED,
      logger: createLogger({ write: (line) => logs.push(line) }),
      maxBodyBytes: 256,
      rateLimit: { limit: 10, windowMs: 60_000 },
    });

    const schema = z.strictObject({
      id: z.uuid(),
      name: z.string().min(3),
      phone: z.string().regex(/^\+91\d{10}$/),
    });

    app.post('/api/items', async (c) => {
      const body = await readJson(c, schema);
      return c.json({ ok: true, id: body.id });
    });
    app.get('/api/boom/:id', () => {
      throw new Error(`boom ${MARKER} ${SAMPLE_NAME} ${SAMPLE_PHONE} ${SAMPLE_CODE}`);
    });
    app.get('/api/http-boom', () => {
      throw new HTTPException(400, { message: `${MARKER} ${QUERY_MARKER}` });
    });
    app.get('/api/app-boom', () => {
      throw new AppError('FORBIDDEN', { cause: new Error(`${MARKER} ${SAMPLE_PHONE}`) });
    });

    const headers = {
      origin: 'https://app.flicker.example.com',
      'content-type': 'application/json',
      'x-record-id': '11111111-1111-4111-8111-111111111111',
    };

    const responses = [
      // Malformed JSON containing markers
      await app.request(`/api/items?q=${QUERY_MARKER}`, {
        method: 'POST',
        headers,
        body: `{"name":"${SAMPLE_NAME}","phone":"${SAMPLE_PHONE}","code":"${SAMPLE_CODE}","m":"${MARKER}`,
      }),
      // Zod validation error with unknown key marker
      await app.request(`/api/items?code=${SAMPLE_CODE}`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          id: '11111111-1111-4111-8111-111111111111',
          name: 'x',
          phone: SAMPLE_PHONE,
          [MARKER]: SAMPLE_NAME,
        }),
      }),
      // Uncaught error with markers
      await app.request(`/api/boom/${MARKER}?q=${QUERY_MARKER}`),
      // HTTPException with markers
      await app.request(`/api/http-boom?q=${QUERY_MARKER}`),
      // AppError with sensitive cause
      await app.request('/api/app-boom'),
      // Unknown route with markers in path and query
      await app.request(
        `/api/unknown/${MARKER}/${SAMPLE_PHONE}?q=${QUERY_MARKER}&c=${SAMPLE_CODE}`,
      ),
      // Invalid X-Record-Id
      await app.request('/api/items', {
        method: 'POST',
        headers: { ...headers, 'x-record-id': MARKER },
        body: '{}',
      }),
      // Disallowed Origin
      await app.request('/api/items', {
        method: 'POST',
        headers: { ...headers, origin: `https://${MARKER}.example.com` },
        body: '{}',
      }),
      // Oversized body filled with marker
      await app.request('/api/items', {
        method: 'POST',
        headers,
        body: JSON.stringify({ note: MARKER.repeat(20) }),
      }),
      // Unsupported media type
      await app.request('/api/items', {
        method: 'POST',
        headers: { ...headers, 'content-type': 'text/plain' },
        body: `${MARKER} ${SAMPLE_PHONE}`,
      }),
      // Rate limited (11th request from same caller)
      await app.request(`/api/app-boom?q=${QUERY_MARKER}&code=${SAMPLE_CODE}`),
    ];

    const expectedStatuses = [400, 400, 500, 400, 403, 404, 400, 403, 413, 415, 429];
    const expectedCodes = [
      'INVALID_JSON',
      'VALIDATION_FAILED',
      'INTERNAL_ERROR',
      'BAD_REQUEST',
      'FORBIDDEN',
      'NOT_FOUND',
      'INVALID_RECORD_ID',
      'INVALID_ORIGIN',
      'PAYLOAD_TOO_LARGE',
      'UNSUPPORTED_MEDIA_TYPE',
      'RATE_LIMITED',
    ];

    for (let i = 0; i < responses.length; i++) {
      const res = responses[i];
      if (res === undefined) throw new Error('missing response');
      expect(res.status).toBe(expectedStatuses[i]);
      const requestId = res.headers.get('x-request-id');
      expect(requestId).toMatch(/^[0-9a-f-]{36}$/i);
      expect(res.headers.get('x-content-type-options')).toBe('nosniff');
      expect(res.headers.get('referrer-policy')).toBe('no-referrer');
      expect(res.headers.get('cache-control')).toBe('no-store');
      for (const [headerName, headerVal] of res.headers.entries()) {
        assertNoLeak(`${headerName}: ${headerVal}`);
      }
      const rawBody = await res.text();
      assertNoLeak(rawBody);
      const parsed = JSON.parse(rawBody) as {
        error: { code: string; message: string; requestId: string };
      };
      expect(parsed.error.code).toBe(expectedCodes[i]);
      expect(parsed.error.requestId).toBe(requestId);
    }

    expect(logs.length).toBeGreaterThanOrEqual(responses.length);
    for (const line of logs) {
      assertNoLeak(line);
      const entry = JSON.parse(line) as { route?: string };
      if (entry.route !== undefined) {
        expect(entry.route).not.toContain('?');
      }
    }
    expect(logs.some((l) => l.includes('"route":"unmatched"'))).toBe(true);
    expect(logs.some((l) => l.includes('"route":"/api/boom/:id"'))).toBe(true);
  });

  test('safe logger drops disallowed route strings, pg codes, issue codes, errorCode, and replay', () => {
    const logs: string[] = [];
    const logger = createLogger({
      write: (line) => logs.push(line),
      now: () => new Date('2026-12-28T00:00:00.000Z'),
    });
    logger.info('http.request', {
      requestId: MARKER,
      route: `/api/foo?phone=${SAMPLE_PHONE}`,
      pgCode: MARKER,
      issueCodes: ['invalid_type', MARKER],
      errorCode: MARKER as 'INTERNAL_ERROR',
      replay: MARKER as unknown as boolean,
      status: 200,
    });
    expect(logs).toHaveLength(1);
    const first = logs[0] ?? '';
    const parsed = JSON.parse(first) as Record<string, unknown>;
    expect(parsed['requestId']).toBeUndefined();
    expect(parsed['route']).toBe('/api/foo');
    expect(parsed['pgCode']).toBeUndefined();
    expect(parsed['issueCodes']).toEqual(['invalid_type']);
    expect(parsed['errorCode']).toBeUndefined();
    expect(parsed['replay']).toBeUndefined();
    assertNoLeak(first);
  });

  test('readJson rejects invalid UTF-8 bytes as INVALID_JSON', async () => {
    const app = createStationApp({
      allowedOrigins: ALLOWED,
      logger: createLogger({ write: () => undefined }),
    });
    app.post('/api/utf8', async (c) =>
      c.json(await readJson(c, z.strictObject({ ok: z.boolean() }))),
    );
    const res = await app.request('/api/utf8', {
      method: 'POST',
      headers: {
        origin: 'https://app.flicker.example.com',
        'content-type': 'application/json',
        'x-record-id': '11111111-1111-4111-8111-111111111111',
      },
      body: new Uint8Array([0x7b, 0xff, 0x7d]),
    });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('INVALID_JSON');
  });
});
