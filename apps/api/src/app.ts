import type { Database } from '@flicker/db';
import {
  createRateLimiter,
  checkDatabases,
  createStationApp,
  type RateLimitOptions,
  type StationOptions,
} from '@flicker/station';
import { AUTH_SKIP_RECORD_ID_ROUTES, type AuthService } from '@flicker/station/auth';
import type { StaffService } from '@flicker/station/staff';

export interface AppOptions extends StationOptions {
  readonly databases: {
    readonly control: Database;
    readonly data: Database;
  };
  readonly auth?: AuthService;
  readonly staff?: StaffService;
  readonly healthTimeoutMs?: number;
  readonly healthRateLimit?: RateLimitOptions;
}

/** The API without a port, so tests can call it directly. */
export function createApp(options: AppOptions) {
  const userSkip = options.rateLimit?.skip;
  const globalRateLimit: RateLimitOptions = {
    ...options.rateLimit,
    skip: (c) =>
      (c.req.method.toUpperCase() === 'GET' && c.req.path === '/api/health') ||
      (userSkip !== undefined && userSkip(c)),
  };
  const skipRecordIdRoutes =
    options.auth !== undefined
      ? [...(options.skipRecordIdRoutes ?? []), ...AUTH_SKIP_RECORD_ID_ROUTES]
      : (options.skipRecordIdRoutes ?? []);
  const app = createStationApp({ ...options, skipRecordIdRoutes, rateLimit: globalRateLimit });

  const healthRateLimit: RateLimitOptions = {
    keyPrefix: 'health',
    limit: 60,
    windowMs: 60_000,
    ...options.healthRateLimit,
    ...(options.now !== undefined ? { now: options.now } : {}),
  };

  app.get('/api/health', createRateLimiter(healthRateLimit), async (c) => {
    const result = await checkDatabases(
      options.databases,
      c.get('logger'),
      options.healthTimeoutMs,
    );
    return c.json(result, result.ok ? 200 : 503);
  });

  // Register feature routes here (one line per task).
  if (options.auth !== undefined) {
    options.auth.mount(app);
  }
  options.staff?.mount(app);

  return app;
}
