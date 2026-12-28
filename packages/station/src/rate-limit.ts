import type { Context, MiddlewareHandler } from 'hono';
import type { StationEnv } from './app';
import { AppError } from './errors';

export interface RateLimitOptions {
  readonly limit?: number;
  readonly windowMs?: number;
  readonly maxKeys?: number;
  readonly keyPrefix?: string;
  readonly now?: () => number;
  readonly keyGenerator?: (c: Context<StationEnv>) => string;
}

interface Bucket {
  count: number;
  resetAt: number;
}

const DEFAULT_LIMIT = 120;
const DEFAULT_WINDOW_MS = 60_000;
const DEFAULT_MAX_KEYS = 10_000;
const MAX_ADDRESS_LENGTH = 64;

/**
 * Returns the caller address from Cloudflare's cf-connecting-ip header only (L-132).
 * Never reads x-forwarded-for or forwarded headers that a client can spoof.
 */
export function clientAddress(c: Context<StationEnv>): string {
  const cfIp = c.req.header('cf-connecting-ip');
  if (cfIp === undefined) return 'local';
  const trimmed = cfIp.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_ADDRESS_LENGTH) return 'local';
  return trimmed;
}

/** Fixed-window in-memory rate limiter with bounded key storage. */
export function createRateLimiter(options: RateLimitOptions = {}): MiddlewareHandler<StationEnv> {
  const limit = options.limit ?? DEFAULT_LIMIT;
  const windowMs = options.windowMs ?? DEFAULT_WINDOW_MS;
  const maxKeys = options.maxKeys ?? DEFAULT_MAX_KEYS;
  const keyPrefix = options.keyPrefix ?? 'global';
  const now = options.now ?? (() => Date.now());
  const keyGenerator = options.keyGenerator ?? clientAddress;

  if (!Number.isInteger(limit) || limit < 1) throw new Error('rate limit must be positive');
  if (!Number.isInteger(windowMs) || windowMs < 1) throw new Error('windowMs must be positive');
  if (!Number.isInteger(maxKeys) || maxKeys < 1) throw new Error('maxKeys must be positive');

  const buckets = new Map<string, Bucket>();

  const makeRoom = (timestamp: number) => {
    if (buckets.size < maxKeys) return;
    for (const [k, bucket] of buckets) {
      if (bucket.resetAt <= timestamp) buckets.delete(k);
    }
    while (buckets.size >= maxKeys) {
      const oldest = buckets.keys().next().value;
      if (oldest === undefined) break;
      buckets.delete(oldest);
    }
  };

  return async (c, next) => {
    const timestamp = now();
    const key = `${keyPrefix}:${keyGenerator(c)}`;
    let bucket = buckets.get(key);
    if (bucket === undefined || timestamp >= bucket.resetAt) {
      if (bucket === undefined) makeRoom(timestamp);
      bucket = { count: 0, resetAt: timestamp + windowMs };
      buckets.set(key, bucket);
    }
    bucket.count += 1;

    const remaining = Math.max(0, limit - bucket.count);
    c.header('X-RateLimit-Limit', String(limit));
    c.header('X-RateLimit-Remaining', String(remaining));
    c.header('X-RateLimit-Reset', String(Math.ceil(bucket.resetAt / 1000)));

    if (bucket.count > limit) {
      const retryAfterSeconds = Math.max(1, Math.ceil((bucket.resetAt - timestamp) / 1000));
      throw new AppError('RATE_LIMITED', { retryAfterSeconds });
    }

    await next();
  };
}
