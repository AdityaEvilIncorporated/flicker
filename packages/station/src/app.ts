import { randomUUID } from 'node:crypto';
import { Hono, type Context } from 'hono';
import { matchedRoutes } from 'hono/route';
import { classifyError, ERROR_CATALOG } from './errors';
import { bodyLimitMiddleware, type LargerBody } from './limits';
import { createLogger, safeMethod, type SafeLogger } from './logger';
import { originCheckMiddleware, parseAllowedOrigins } from './origin';
import { createRateLimiter, type RateLimitOptions } from './rate-limit';
import { isListed, recordIdMiddleware, type RecordIdSkipRoute } from './record-id';

export interface StationVariables {
  requestId: string;
  recordId?: string;
  rawBody?: Uint8Array;
  logger: SafeLogger;
}

export type StationEnv = { Variables: StationVariables };

export interface StationOptions {
  readonly allowedOrigins: readonly string[];
  readonly allowLoopbackHttp?: boolean;
  readonly logger?: SafeLogger;
  readonly maxBodyBytes?: number;
  readonly largerBodies?: readonly LargerBody[];
  readonly rateLimit?: RateLimitOptions;
  readonly skipRecordIdRoutes?: readonly RecordIdSkipRoute[];
  /**
   * Called by another server, which signs what it sends, and not by a browser. They need no Origin
   * and no record id, so each must check the signature itself and never read a cookie.
   */
  readonly signedRoutes?: readonly RecordIdSkipRoute[];
  readonly now?: () => number;
}

function setSecurityHeaders(c: Context<StationEnv>, requestId: string): void {
  c.header('X-Request-Id', requestId);
  c.header('X-Content-Type-Options', 'nosniff');
  c.header('Referrer-Policy', 'no-referrer');
  c.header('Cache-Control', 'no-store');
}

function ensureSecurityHeaders(c: Context<StationEnv>, requestId: string): void {
  const entries: readonly (readonly [string, string])[] = [
    ['X-Request-Id', requestId],
    ['X-Content-Type-Options', 'nosniff'],
    ['Referrer-Policy', 'no-referrer'],
    ['Cache-Control', 'no-store'],
  ];
  const missing = entries.filter(([name]) => !c.res.headers.has(name));
  if (missing.length === 0) return;
  try {
    for (const [name, value] of missing) {
      c.res.headers.set(name, value);
    }
  } catch {
    // Handle immutable Response headers once without 4x cloning.
    const headers = new Headers(c.res.headers);
    for (const [name, value] of missing) {
      headers.set(name, value);
    }
    c.res = new Response(c.res.body, {
      status: c.res.status,
      statusText: c.res.statusText,
      headers,
    });
  }
}

function matchedRouteTemplate(c: Context<StationEnv>): string {
  const routes = matchedRoutes(c);
  for (let i = routes.length - 1; i >= 0; i--) {
    const entry = routes[i];
    if (entry === undefined) continue;
    if (!entry.path.includes('*') && entry.method !== 'ALL') {
      return entry.path;
    }
  }
  return 'unmatched';
}

/**
 * Builds the hardened Hono base app: request ids, safe structured logging, closed error catalog,
 * rate limiting, exact Origin verification, permanent X-Record-Id checks, and streaming body limits.
 */
export function createStationApp(options: StationOptions): Hono<StationEnv> {
  const originOptions =
    options.allowLoopbackHttp !== undefined
      ? { allowLoopbackHttp: options.allowLoopbackHttp }
      : undefined;
  const allowedOriginSet = parseAllowedOrigins(options.allowedOrigins, originOptions);
  const logger = options.logger ?? createLogger();
  const now = options.now ?? (() => Date.now());
  const app = new Hono<StationEnv>();

  app.use('*', async (c, next) => {
    const requestId = randomUUID();
    const start = now();
    c.set('requestId', requestId);
    c.set('logger', logger);
    await next();
    ensureSecurityHeaders(c, requestId);
    logger.info('http.request', {
      requestId,
      method: safeMethod(c.req.method),
      route: matchedRouteTemplate(c),
      status: c.res.status,
      durationMs: Math.max(0, now() - start),
    });
  });

  app.notFound((c) => {
    const requestId = c.get('requestId');
    setSecurityHeaders(c, requestId);
    const spec = ERROR_CATALOG.NOT_FOUND;
    return c.json({ error: { code: 'NOT_FOUND', message: spec.message, requestId } }, spec.status);
  });

  app.onError((err, c) => {
    const requestId = c.get('requestId') ?? randomUUID();
    setSecurityHeaders(c, requestId);
    const classified = classifyError(err);
    if (classified.retryAfterSeconds !== undefined) {
      c.header('Retry-After', String(classified.retryAfterSeconds));
    }
    const logFields: {
      requestId: string;
      method: ReturnType<typeof safeMethod>;
      route: string;
      status: number;
      errorCode: typeof classified.code;
      pgCode?: string;
      issueCodes?: readonly string[];
    } = {
      requestId,
      method: safeMethod(c.req.method),
      route: matchedRouteTemplate(c),
      status: classified.status,
      errorCode: classified.code,
    };
    if (classified.pgCode !== undefined) logFields.pgCode = classified.pgCode;
    if (classified.issueCodes !== undefined) logFields.issueCodes = classified.issueCodes;
    logger.error('http.error', logFields);
    return c.json(
      {
        error: {
          code: classified.code,
          message: classified.message,
          requestId,
        },
      },
      classified.status,
    );
  });

  app.use('*', createRateLimiter(options.rateLimit));
  const signed = options.signedRoutes ?? [];
  const checkOrigin = originCheckMiddleware(allowedOriginSet);
  app.use('*', (c, next) =>
    isListed(signed, c.req.method.toUpperCase(), c.req.path) ? next() : checkOrigin(c, next),
  );
  // Validate X-Record-Id before buffering up to maxBodyBytes.
  app.use(
    '*',
    recordIdMiddleware({ skipRoutes: [...(options.skipRecordIdRoutes ?? []), ...signed] }),
  );
  app.use('*', bodyLimitMiddleware(options.maxBodyBytes, options.largerBodies));

  return app;
}
