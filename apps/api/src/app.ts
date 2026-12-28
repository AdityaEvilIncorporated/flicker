import type { Database, TenantSession } from '@flicker/db';
import { mountDocks, type DockDefinition } from '@flicker/dock-sdk';
import {
  createRateLimiter,
  checkDatabases,
  createStationApp,
  type RateLimitOptions,
  type StationEnv,
  type StationOptions,
} from '@flicker/station';
import { AUTH_SKIP_RECORD_ID_ROUTES, type AuthService } from '@flicker/station/auth';
import type { EventDispatcher } from '@flicker/station/events';
import type { Context } from 'hono';

export interface AppOptions extends StationOptions {
  readonly databases: {
    readonly control: Database;
    readonly data: Database;
  };
  readonly auth?: AuthService;
  readonly healthTimeoutMs?: number;
  readonly healthRateLimit?: RateLimitOptions;
  readonly docks?: readonly DockDefinition[];
  /** Told about each change a dock makes, so that its messages leave at once. */
  readonly events?: Pick<EventDispatcher, 'wake'>;
  readonly resolveTenantSession?: (c: Context<StationEnv>) => Promise<TenantSession | undefined>;
  readonly baseCapabilities?: readonly string[];
}

const READ_METHODS = new Set(['GET', 'HEAD']);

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

  if (options.docks && options.docks.length > 0) {
    const { resolveTenantSession, events } = options;
    if (resolveTenantSession === undefined) {
      throw new Error('resolveTenantSession is required when docks are mounted');
    }
    const sessions = new WeakMap<Request, TenantSession>();
    app.use('/api/docks/*', async (c, next) => {
      await next();
      const session = sessions.get(c.req.raw);
      if (session !== undefined && c.res.ok && !READ_METHODS.has(c.req.method)) {
        events?.wake(session.tenantId);
      }
    });
    mountDocks(app, options.docks, {
      controlDb: options.databases.control,
      dataDb: options.databases.data,
      async resolveSession(c) {
        const session = await resolveTenantSession(c);
        if (session !== undefined) sessions.set(c.req.raw, session);
        return session;
      },
      ...(options.baseCapabilities !== undefined
        ? { baseCapabilities: options.baseCapabilities }
        : {}),
    });
  }

  // Register feature routes here (one line per task).
  if (options.auth !== undefined) {
    options.auth.mount(app);
  }

  return app;
}
