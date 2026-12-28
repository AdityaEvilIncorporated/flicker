import { isIP } from 'node:net';
import type { Context, MiddlewareHandler } from 'hono';
import type { StationEnv } from './app';
import { AppError } from './errors';

export interface RateLimitOptions {
  readonly limit?: number;
  readonly windowMs?: number;
  readonly maxKeys?: number;
  readonly keyPrefix?: string;
  readonly now?: () => number;
  readonly keyGenerator?: (c: Context<StationEnv>) => string | Promise<string>;
  /** A different limit for some keys. Left out, or for undefined, `limit` applies. */
  readonly limitFor?: (key: string) => number | undefined;
  readonly skip?: (c: Context<StationEnv>) => boolean;
}

interface Bucket {
  count: number;
  resetAt: number;
}

const DEFAULT_LIMIT = 120;
const DEFAULT_WINDOW_MS = 60_000;
const DEFAULT_MAX_KEYS = 10_000;
const MAX_ADDRESS_LENGTH = 64;

function parseIpv4Octets(part: string): [number, number] | undefined {
  const octets = part.split('.');
  if (octets.length !== 4) return undefined;
  const nums: number[] = [];
  for (const o of octets) {
    const n = Number(o);
    if (!Number.isInteger(n) || n < 0 || n > 255) return undefined;
    nums.push(n);
  }
  const [a, b, c, d] = nums;
  if (a === undefined || b === undefined || c === undefined || d === undefined) return undefined;
  return [(a << 8) | b, (c << 8) | d];
}

function parseHextetGroup(group: string): number[] | undefined {
  if (group.length === 0) return [];
  const parts = group.split(':');
  const out: number[] = [];
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    if (part === undefined || part.length === 0) return undefined;
    if (part.includes('.')) {
      if (i !== parts.length - 1) return undefined;
      const mapped = parseIpv4Octets(part);
      if (mapped === undefined) return undefined;
      out.push(mapped[0], mapped[1]);
    } else {
      const value = Number.parseInt(part, 16);
      if (!Number.isInteger(value) || value < 0 || value > 0xffff) return undefined;
      out.push(value);
    }
  }
  return out;
}

function expandIpv6(ip: string): readonly number[] | undefined {
  const halves = ip.split('::');
  if (halves.length > 2) return undefined;
  const left = parseHextetGroup(halves[0] ?? '');
  if (left === undefined) return undefined;
  if (halves.length === 1) {
    return left.length === 8 ? left : undefined;
  }
  const right = parseHextetGroup(halves[1] ?? '');
  if (right === undefined) return undefined;
  const zeros = 8 - left.length - right.length;
  if (zeros < 0) return undefined;
  return [...left, ...new Array<number>(zeros).fill(0), ...right];
}

/** Validates a client IP and collapses IPv6 addresses to /64 and IPv4-mapped IPv6 to IPv4. */
export function normalizeClientIp(raw: string): string | undefined {
  const trimmed = raw.trim();
  if (
    trimmed.length === 0 ||
    trimmed.length > MAX_ADDRESS_LENGTH ||
    /\s/.test(trimmed) ||
    trimmed.includes(',')
  ) {
    return undefined;
  }
  const version = isIP(trimmed);
  if (version === 4) return trimmed;
  if (version !== 6) return undefined;

  const hextets = expandIpv6(trimmed);
  if (hextets === undefined || hextets.length !== 8) return undefined;
  const [h0, h1, h2, h3, h4, h5, h6, h7] = hextets;
  if (
    h0 === undefined ||
    h1 === undefined ||
    h2 === undefined ||
    h3 === undefined ||
    h4 === undefined ||
    h5 === undefined ||
    h6 === undefined ||
    h7 === undefined
  ) {
    return undefined;
  }
  // Share one bucket between ::ffff:a.b.c.d and a.b.c.d.
  if (h0 === 0 && h1 === 0 && h2 === 0 && h3 === 0 && h4 === 0 && h5 === 0xffff) {
    return `${h6 >> 8}.${h6 & 0xff}.${h7 >> 8}.${h7 & 0xff}`;
  }
  return `${h0.toString(16)}:${h1.toString(16)}:${h2.toString(16)}:${h3.toString(16)}::/64`;
}

/**
 * Returns the caller address from Cloudflare's cf-connecting-ip header only (L-132).
 * Never reads x-forwarded-for or forwarded headers that a client can spoof.
 * Note: behind Cloudflare Workers VPC (D-005), the Worker must forward cf-connecting-ip.
 */
export function clientAddress(c: Context<StationEnv>): string {
  const cfIp = c.req.header('cf-connecting-ip');
  if (cfIp === undefined) return 'local';
  return normalizeClientIp(cfIp) ?? 'invalid';
}

/** Fixed-window in-memory rate limiter with O(1) expiry-ordered bounded key storage. */
export function createRateLimiter(options: RateLimitOptions = {}): MiddlewareHandler<StationEnv> {
  const defaultLimit = options.limit ?? DEFAULT_LIMIT;
  const windowMs = options.windowMs ?? DEFAULT_WINDOW_MS;
  const maxKeys = options.maxKeys ?? DEFAULT_MAX_KEYS;
  const keyPrefix = options.keyPrefix ?? 'global';
  const hasCustomClock = options.now !== undefined;
  const now = options.now ?? (() => Math.trunc(performance.now()));
  const keyGenerator = options.keyGenerator ?? clientAddress;
  const skip = options.skip;

  if (!Number.isInteger(defaultLimit) || defaultLimit < 1)
    throw new Error('rate limit must be positive');
  if (!Number.isInteger(windowMs) || windowMs < 1) throw new Error('windowMs must be positive');
  if (!Number.isInteger(maxKeys) || maxKeys < 1) throw new Error('maxKeys must be positive');

  // Kept ordered by ascending resetAt by deleting before re-inserting on window reset.
  const buckets = new Map<string, Bucket>();

  const makeRoom = (timestamp: number) => {
    while (buckets.size >= maxKeys) {
      const oldestEntry = buckets.entries().next();
      if (oldestEntry.done) break;
      const [oldestKey, oldestBucket] = oldestEntry.value;
      buckets.delete(oldestKey);
      if (oldestBucket.resetAt > timestamp) break;
    }
    // Also prune any remaining expired entries at the head in amortized O(1).
    for (const [k, b] of buckets) {
      if (b.resetAt <= timestamp) {
        buckets.delete(k);
      } else {
        break;
      }
    }
  };

  return async (c, next) => {
    if (skip !== undefined && skip(c)) {
      await next();
      return;
    }

    const caller = await keyGenerator(c);
    const limit = options.limitFor?.(caller) ?? defaultLimit;
    const timestamp = now();
    const key = `${keyPrefix}:${caller}`;
    let bucket = buckets.get(key);
    if (bucket === undefined || timestamp >= bucket.resetAt) {
      if (bucket !== undefined) {
        buckets.delete(key);
      } else {
        makeRoom(timestamp);
      }
      bucket = { count: 0, resetAt: timestamp + windowMs };
      buckets.set(key, bucket);
    }
    bucket.count += 1;

    const remaining = Math.max(0, limit - bucket.count);
    const msUntilReset = Math.max(0, bucket.resetAt - timestamp);
    const resetEpochMs = (hasCustomClock ? timestamp : Date.now()) + msUntilReset;
    c.header('X-RateLimit-Limit', String(limit));
    c.header('X-RateLimit-Remaining', String(remaining));
    c.header('X-RateLimit-Reset', String(Math.ceil(resetEpochMs / 1000)));

    if (bucket.count > limit) {
      const retryAfterSeconds = Math.max(1, Math.ceil(msUntilReset / 1000));
      throw new AppError('RATE_LIMITED', { retryAfterSeconds });
    }

    await next();
  };
}
