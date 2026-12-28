import type { MiddlewareHandler } from 'hono';
import { AppError } from './errors';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

export interface ParseOriginsOptions {
  readonly allowLoopbackHttp?: boolean;
}

/**
 * Validates configured browser origins and returns a canonical exact-match set.
 * Rejects wildcards, paths, trailing slashes, queries, hashes, trailing dots, port 0,
 * and non-loopback http:// origins (loopback http:// can be disabled in production).
 */
export function parseAllowedOrigins(
  origins: readonly string[],
  options: ParseOriginsOptions = {},
): ReadonlySet<string> {
  const allowLoopbackHttp = options.allowLoopbackHttp ?? true;
  const set = new Set<string>();
  for (const raw of origins) {
    if (raw.length === 0 || /\s/.test(raw) || raw.includes('*')) {
      throw new Error('Invalid allowed origin configuration');
    }
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      throw new Error('Invalid allowed origin configuration');
    }
    if (url.origin !== raw || url.hostname.endsWith('.') || url.port === '0') {
      throw new Error('Invalid allowed origin configuration');
    }
    const isHttps = url.protocol === 'https:';
    const isLocalHttp =
      allowLoopbackHttp && url.protocol === 'http:' && LOOPBACK_HOSTS.has(url.hostname);
    if (!isHttps && !isLocalHttp) {
      throw new Error('Invalid allowed origin configuration');
    }
    set.add(url.origin);
  }
  return set;
}

/** Splits a comma-separated environment value into validated allowed origin strings. */
export function parseAllowedOriginsEnv(
  raw: string | undefined,
  options: ParseOriginsOptions = {},
): readonly string[] {
  if (raw === undefined) return [];
  const list = raw
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
  // Validate upfront so bad config fails at startup.
  return [...parseAllowedOrigins(list, options)];
}

/**
 * Enforces an exact Origin header match on every state-changing request.
 * SameSite cookies alone are insufficient when sibling apps share a registrable domain (D-005).
 */
export function originCheckMiddleware(allowedOrigins: ReadonlySet<string>): MiddlewareHandler {
  return async (c, next) => {
    if (SAFE_METHODS.has(c.req.method.toUpperCase())) {
      await next();
      return;
    }
    const origin = c.req.header('origin');
    if (origin === undefined || origin === 'null' || !allowedOrigins.has(origin)) {
      throw new AppError('INVALID_ORIGIN');
    }
    await next();
  };
}
