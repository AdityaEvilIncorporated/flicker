import type { MiddlewareHandler } from 'hono';
import type { StationEnv } from './app';
import { AppError } from './errors';

/** Default request body limit: 64 KiB. */
export const DEFAULT_MAX_BODY_BYTES = 64 * 1024;

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const DIGITS_ONLY_RE = /^\d+$/;

function concatChunks(chunks: readonly Uint8Array[], totalBytes: number): Uint8Array {
  const combined = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return combined;
}

/**
 * Bounds incoming request bodies for both declared Content-Length and chunked streams.
 * Cancels the stream immediately if bytes exceed maxBytes and caches the bounded body for handlers.
 */
export function bodyLimitMiddleware(
  maxBytes: number = DEFAULT_MAX_BODY_BYTES,
): MiddlewareHandler<StationEnv> {
  if (!Number.isInteger(maxBytes) || maxBytes < 1) {
    throw new Error('maxBodyBytes must be a positive integer');
  }
  return async (c, next) => {
    if (SAFE_METHODS.has(c.req.method.toUpperCase())) {
      await next();
      return;
    }

    const declaredLength = c.req.header('content-length');
    if (declaredLength !== undefined) {
      const trimmed = declaredLength.trim();
      if (!DIGITS_ONLY_RE.test(trimmed)) {
        throw new AppError('BAD_REQUEST');
      }
      if (Number(trimmed) > maxBytes) {
        throw new AppError('PAYLOAD_TOO_LARGE');
      }
    }

    const body = c.req.raw.body;
    if (body !== null) {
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
      const bytes = concatChunks(chunks, totalBytes);
      c.set('rawBody', bytes);
      c.req.raw = new Request(c.req.raw.url, {
        method: c.req.raw.method,
        headers: c.req.raw.headers,
        body: new Uint8Array(bytes),
      });
    }

    await next();
  };
}
