import { recordId } from '@flicker/schemas';
import type { Context, MiddlewareHandler } from 'hono';
import type { z } from 'zod';
import type { StationEnv } from './app';
import { AppError } from './errors';
import { DEFAULT_MAX_BODY_BYTES } from './limits';

export const RECORD_ID_HEADER = 'x-record-id';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const JSON_CONTENT_TYPE_RE = /^application\/(?:[a-z0-9.+-]+\+)?json(?:\s*;|$)/i;
const UTF8_DECODER = new TextDecoder('utf-8', { fatal: true });

export interface RecordIdSkipRoute {
  readonly method: string;
  readonly path: string;
}

export interface RecordIdOptions {
  readonly skipRoutes?: readonly RecordIdSkipRoute[];
}

export function isListed(
  routes: readonly RecordIdSkipRoute[],
  method: string,
  path: string,
): boolean {
  return routes.some((route) => route.method.toUpperCase() === method && route.path === path);
}

/**
 * Requires a valid UUID X-Record-Id header on every state-changing request and normalizes it
 * to lowercase so UUID casing differences cannot bypass idempotency checks.
 */
export function recordIdMiddleware(options: RecordIdOptions = {}): MiddlewareHandler<StationEnv> {
  const skipRoutes = options.skipRoutes ?? [];
  return async (c, next) => {
    const method = c.req.method.toUpperCase();
    if (SAFE_METHODS.has(method) || isListed(skipRoutes, method, c.req.path)) {
      await next();
      return;
    }
    const raw = c.req.header(RECORD_ID_HEADER);
    if (raw === undefined || raw.trim().length === 0) {
      throw new AppError('RECORD_ID_REQUIRED');
    }
    const parsed = recordId.safeParse(raw.trim());
    if (!parsed.success) {
      throw new AppError('INVALID_RECORD_ID');
    }
    const normalized = parsed.data.toLowerCase();
    c.set('recordId', normalized);
    c.header('X-Record-Id', normalized);
    await next();
  };
}

async function readBoundedBytes(c: Context<StationEnv>, maxBytes: number): Promise<Uint8Array> {
  const cached = c.get('rawBody');
  if (cached !== undefined) return cached;

  const body = c.req.raw.body;
  if (body === null) return new Uint8Array(0);

  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    totalBytes += value.byteLength;
    if (totalBytes > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw new AppError('PAYLOAD_TOO_LARGE');
    }
    chunks.push(value);
  }
  const combined = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return combined;
}

/**
 * Reads and validates a strict UTF-8 JSON request body within maxBytes.
 * Verifies body.id matches X-Record-Id case-insensitively when both are present.
 */
export async function readJson<T extends z.ZodType>(
  c: Context<StationEnv>,
  schema: T,
  maxBytes: number = DEFAULT_MAX_BODY_BYTES,
): Promise<z.output<T>> {
  const contentType = c.req.header('content-type') ?? '';
  if (!JSON_CONTENT_TYPE_RE.test(contentType.trim())) {
    throw new AppError('UNSUPPORTED_MEDIA_TYPE');
  }

  const bytes = await readBoundedBytes(c, maxBytes);
  let text: string;
  try {
    text = UTF8_DECODER.decode(bytes);
  } catch {
    throw new AppError('INVALID_JSON');
  }

  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new AppError('INVALID_JSON');
  }

  const parsed = schema.parse(json);
  const headerRecordId = c.get('recordId');
  if (
    headerRecordId !== undefined &&
    parsed !== null &&
    typeof parsed === 'object' &&
    'id' in parsed &&
    typeof parsed.id === 'string' &&
    parsed.id.toLowerCase() !== headerRecordId.toLowerCase()
  ) {
    throw new AppError('RECORD_ID_MISMATCH');
  }
  return parsed;
}
