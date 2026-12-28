import { recordId } from '@flicker/schemas';
import type { Context, MiddlewareHandler } from 'hono';
import type { z } from 'zod';
import type { StationEnv } from './app';
import { AppError } from './errors';

export const RECORD_ID_HEADER = 'x-record-id';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const JSON_CONTENT_TYPE_RE = /^application\/(?:[a-z0-9.+-]+\+)?json(?:\s*;|$)/i;

export interface RecordIdOptions {
  readonly skipPaths?: readonly string[];
}

/**
 * Requires a valid UUID X-Record-Id header on every state-changing request.
 * Devices generate this id permanently so retries never create duplicates.
 */
export function recordIdMiddleware(options: RecordIdOptions = {}): MiddlewareHandler<StationEnv> {
  const skip = new Set(options.skipPaths ?? []);
  return async (c, next) => {
    if (SAFE_METHODS.has(c.req.method.toUpperCase()) || skip.has(c.req.path)) {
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
    c.set('recordId', parsed.data);
    c.header('X-Record-Id', parsed.data);
    await next();
  };
}

/**
 * Reads and validates a JSON request body using the bounded bytes captured by bodyLimitMiddleware.
 * Verifies body.id matches X-Record-Id when both are present.
 */
export async function readJson<T extends z.ZodType>(
  c: Context<StationEnv>,
  schema: T,
): Promise<z.output<T>> {
  const contentType = c.req.header('content-type') ?? '';
  if (!JSON_CONTENT_TYPE_RE.test(contentType.trim())) {
    throw new AppError('UNSUPPORTED_MEDIA_TYPE');
  }

  const rawBytes = c.get('rawBody');
  const text = rawBytes !== undefined ? new TextDecoder().decode(rawBytes) : await c.req.text();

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
    parsed.id !== headerRecordId
  ) {
    throw new AppError('RECORD_ID_MISMATCH');
  }
  return parsed;
}
