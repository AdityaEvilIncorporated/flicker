import type { Database } from '@flicker/db';
import { mountDocks, type DockDefinition } from '@flicker/dock-sdk';
import {
  createRateLimiter,
  checkDatabases,
  createStationApp,
  type RateLimitOptions,
  type StationOptions,
} from '@flicker/station';
import { logDockSwitch, mountActivity } from '@flicker/station/activity';
import { AUTH_SKIP_RECORD_ID_ROUTES, type AuthService } from '@flicker/station/auth';
import type { EventDispatcher } from '@flicker/station/events';
import { mountExport } from '@flicker/station/export';
import type { OfflineService } from '@flicker/station/offline/server';
import { getPrincipal, type StaffService } from '@flicker/station/staff';

export interface AppOptions extends StationOptions {
  readonly databases: {
    readonly control: Database;
    readonly data: Database;
  };
  readonly auth?: AuthService;
  readonly staff?: StaffService;
  readonly offline?: OfflineService;
  readonly healthTimeoutMs?: number;
  readonly healthRateLimit?: RateLimitOptions;
  readonly docks?: readonly DockDefinition[];
  /** Told about each change a dock makes, so that its messages leave at once. */
  readonly events?: Pick<EventDispatcher, 'wake'>;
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
    const { staff } = options;
    if (staff === undefined) throw new Error('staff is required when docks are mounted');
    // Screens ask for the switches by themselves, so that does not keep a device unlocked.
    app.get('/api/docks/switches', staff.requireStaff(undefined, { activity: false }));
    const dockIds = options.docks.map((d) => d.manifest.id);
    for (const change of ['enable', 'disable']) {
      app.post(
        `/api/docks/:dockId/${change}`,
        staff.requireStaff('docks.manage'),
        logDockSwitch(options.databases.data, dockIds, change === 'enable'),
      );
    }
    app.use('/api/docks/*', async (c, next) => {
      await next();
      const principal = getPrincipal(c);
      if (principal !== undefined && c.res.ok && !READ_METHODS.has(c.req.method)) {
        options.events?.wake(principal.tenantId);
      }
    });
    mountDocks(app, options.docks, {
      controlDb: options.databases.control,
      dataDb: options.databases.data,
      resolveSession: staff.resolveTenantSession,
      ...(options.baseCapabilities !== undefined
        ? { baseCapabilities: options.baseCapabilities }
        : {}),
    });
  }

  // Register feature routes here (one line per task).
  if (options.auth !== undefined) {
    options.auth.mount(app);
  }
  if (options.staff !== undefined) {
    const { staff } = options;
    staff.mount(app);
    mountActivity(app, { dataDb: options.databases.data, staff });
    mountExport(app, { databases: options.databases, staff });
  }
  options.offline?.mount(app);

  return app;
}
