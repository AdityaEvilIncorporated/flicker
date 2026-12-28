import type { MiddlewareHandler } from 'hono';
import type { StationEnv } from './app';
import { AppError } from './errors';

/** Default request body limit: 64 KiB. */
export const DEFAULT_MAX_BODY_BYTES = 64 * 1024;

/** One exact address that may receive more than the default, such as a menu from a file. */
export interface LargerBody {
  readonly path: string;
  readonly maxBytes: number;
}

const SAFE_METHODS = new Set(['GET', 'HEAD']);
const DIGITS_ONLY_RE = /^\d+$/;

function concatChunks(chunks: readonly Uint8Array[], totalBytes: number): Uint8Array<ArrayBuffer> {
  const combined = new Uint8Array(new ArrayBuffer(totalBytes));
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return combined;
}

/**
 * Bounds incoming request bodies for both declared Content-Length and chunked streams.
 * Cancels the stream immediately if bytes exceed maxBytes, rejects mismatched Content-Length,
 * and preserves the request AbortSignal when reconstructing c.req.raw.
 */
export function bodyLimitMiddleware(
  defaultMaxBytes: number = DEFAULT_MAX_BODY_BYTES,
  largerBodies: readonly LargerBody[] = [],
): MiddlewareHandler<StationEnv> {
  const larger = new Map(largerBodies.map(({ path, maxBytes }) => [path, maxBytes]));
  for (const limit of [defaultMaxBytes, ...larger.values()]) {
    if (!Number.isInteger(limit) || limit < 1) {
      throw new Error('maxBodyBytes must be a positive integer');
    }
  }
  return async (c, next) => {
    if (SAFE_METHODS.has(c.req.method.toUpperCase())) {
      await next();
      return;
    }

    const maxBytes = larger.get(c.req.path) ?? defaultMaxBytes;
    const declaredLength = c.req.header('content-length');
    const hasTransferEncoding = c.req.header('transfer-encoding') !== undefined;
    if (declaredLength !== undefined && hasTransferEncoding) {
      // RFC 9112: reject ambiguous framing carrying both headers.
      throw new AppError('BAD_REQUEST');
    }

    let expectedLength: number | undefined;
    if (declaredLength !== undefined) {
      const trimmed = declaredLength.trim();
      if (!DIGITS_ONLY_RE.test(trimmed)) {
        throw new AppError('BAD_REQUEST');
      }
      expectedLength = Number(trimmed);
      if (expectedLength > maxBytes) {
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
      if (expectedLength !== undefined && totalBytes !== expectedLength) {
        throw new AppError('BAD_REQUEST');
      }
      const bytes = concatChunks(chunks, totalBytes);
      c.set('rawBody', bytes);
      c.req.raw = new Request(c.req.raw.url, {
        method: c.req.raw.method,
        headers: c.req.raw.headers,
        body: bytes,
        signal: c.req.raw.signal,
      });
    } else if (expectedLength !== undefined && expectedLength > 0) {
      throw new AppError('BAD_REQUEST');
    }

    await next();
  };
}
