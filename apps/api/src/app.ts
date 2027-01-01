import type { Database } from '@flicker/db';
import { loadTenantDockStates, mountDocks, type DockDefinition } from '@flicker/dock-sdk';
import {
  createLogger,
  createRateLimiter,
  checkDatabases,
  createStationApp,
  type RateLimitOptions,
  type StationEnv,
  type StationOptions,
} from '@flicker/station';
import { logDockSwitch, mountActivity } from '@flicker/station/activity';
import {
  AUTH_SKIP_RECORD_ID_ROUTES,
  type AuthService,
  type EmailAdapter,
} from '@flicker/station/auth';
import { mountCustomers } from '@flicker/station/customers';
import type { EventDispatcher } from '@flicker/station/events';
import { mountExport } from '@flicker/station/export';
import { mountLegal } from '@flicker/station/legal';
import {
  createLiveHub,
  liveMiddleware,
  mountDinerLive,
  mountLive,
  type LiveHub,
} from '@flicker/station/live';
import { DINER_ADDRESS_LIMIT, findVisit, type DinerService } from '@flicker/station/public';
import type { OfflineService } from '@flicker/station/offline/server';
import { mountSettings } from '@flicker/station/settings';
import { getPrincipal, type StaffService } from '@flicker/station/staff';
import type { MiddlewareHandler } from 'hono';
import { mountAdmin } from './admin';
import { mountAgreement } from './agreement';
import { mountPay, PAY_MESSAGES, type PayDesk } from './pay';
import { mountPlan } from './plan';
import { mountSignup } from './signup';
import { createCallerKey, isDinerAddress, isSignedInCaller } from './caller';
import { mountBackupReport } from './backup-report';
import { mountBackupAlarm } from './backups';
import { ENQUIRY_PATH, mountEnquiries } from './enquiries';
import { mountHealthReports, type FaultWatch } from './health';
import { mountSitePages } from './site';
import {
  mountMessageLinks,
  mountWhatsApp,
  WHATSAPP_MESSAGES,
  type WhatsAppDesk,
} from './whatsapp';

export interface AppOptions extends StationOptions {
  readonly databases: {
    readonly control: Database;
    readonly data: Database;
    /** `flicker_admin`. Left out, there is no admin panel. */
    readonly admin?: Database;
    /** `flicker_auth`, for signup. Left out, nobody can ask for a restaurant. */
    readonly signup?: Database;
  };
  /** Sends the answer to a signup request. Left out, the owner only sees it in the app. */
  readonly mail?: EmailAdapter;
  /** The name those emails carry. */
  readonly name?: string;
  readonly auth?: AuthService;
  readonly staff?: StaffService;
  /** Payments through the payment service. Left out, restaurants pay as before. */
  readonly pay?: PayDesk;
  /** The restaurants' own WhatsApp numbers. Left out, nothing goes out by itself. */
  readonly whatsApp?: WhatsAppDesk;
  /** Printed codes and diner visits. */
  readonly diners?: DinerService;
  readonly offline?: OfflineService;
  /** Requests a minute for each signed-in device or person. */
  readonly signedInLimit?: number;
  readonly healthTimeoutMs?: number;
  readonly healthRateLimit?: RateLimitOptions;
  readonly docks?: readonly DockDefinition[];
  /** Told about each change a dock makes, so that its messages leave at once. */
  readonly events?: Pick<EventDispatcher, 'wake'>;
  readonly baseCapabilities?: readonly string[];
  readonly live?: LiveHub;
  /** Its logger must be the one in `logger`, or it counts nothing. */
  readonly faults?: FaultWatch;
  /** The release that runs, so that new sites are only put in front of the server they fit. */
  readonly version?: string;
  /** Where the server's backups note their last good run. Left out, there is no alarm for them. */
  readonly backupStatus?: string;
}

/** The most that WhatsApp puts in one message to us. */
const WHATSAPP_MAX_BYTES = 3 * 1024 * 1024;
const READ_METHODS = new Set(['GET', 'HEAD']);

/** A till sends more than one person browsing: every change makes each open screen load again. */
const SIGNED_IN_LIMIT = 300;
/**
 * Where a PIN is tried or chosen. Requests from a shared device are also counted here by address,
 * however many devices ask.
 */
const PIN_ROUTES = [
  '/api/staff-session',
  '/api/staff-session/pin',
  '/api/staff/owner-pin',
  '/api/approvals',
];

/** The API without a port, so tests can call it directly. */
export function createApp(options: AppOptions) {
  const userSkip = options.rateLimit?.skip;
  const globalRateLimit: RateLimitOptions = {
    keyGenerator: createCallerKey(options),
    limitFor: (key) => {
      if (isSignedInCaller(key)) return options.signedInLimit ?? SIGNED_IN_LIMIT;
      return isDinerAddress(key) ? DINER_ADDRESS_LIMIT : undefined;
    },
    ...options.rateLimit,
    skip: (c) =>
      (c.req.method.toUpperCase() === 'GET' && c.req.path === '/api/health') ||
      // Every message makes some reports, all from a few addresses. Each has to be signed.
      (options.whatsApp !== undefined && c.req.path === WHATSAPP_MESSAGES.path) ||
      (userSkip !== undefined && userSkip(c)),
  };
  const skipRecordIdRoutes = [
    ...(options.skipRecordIdRoutes ?? []),
    { method: 'POST', path: ENQUIRY_PATH },
    ...(options.auth !== undefined ? AUTH_SKIP_RECORD_ID_ROUTES : []),
  ];
  const largerBodies = (options.docks ?? []).flatMap(({ manifest, largerBodies: own = [] }) =>
    own.map(({ path, maxBytes }) => ({ path: `/api/docks/${manifest.id}${path}`, maxBytes })),
  );
  const app = createStationApp({
    ...options,
    skipRecordIdRoutes,
    signedRoutes: [
      ...(options.pay !== undefined ? [PAY_MESSAGES] : []),
      ...(options.whatsApp !== undefined ? [WHATSAPP_MESSAGES] : []),
    ],
    rateLimit: globalRateLimit,
    largerBodies: [
      ...(options.largerBodies ?? []),
      ...largerBodies,
      ...(options.whatsApp !== undefined
        ? [{ path: WHATSAPP_MESSAGES.path, maxBytes: WHATSAPP_MAX_BYTES }]
        : []),
    ],
  });

  const live = options.live ?? createLiveHub();
  app.use('/api/*', liveMiddleware(live));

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

  const { version } = options;
  if (version !== undefined) {
    app.get('/api/version', (c) => c.json({ version }));
  }

  if (options.faults !== undefined) {
    mountHealthReports(app, {
      watch: options.faults,
      staff: options.staff,
      docks: options.docks ?? [],
      ...(options.now !== undefined ? { now: options.now } : {}),
    });
  }

  if (options.backupStatus !== undefined) mountBackupAlarm(app, options.backupStatus, options.now);
  if (options.staff !== undefined) {
    mountBackupReport(app, {
      staff: options.staff,
      directory: options.backupStatus,
      ...(options.now !== undefined ? { now: options.now } : {}),
    });
  }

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
        // Inside the log, so that pages hear of a switch even if logging its result fails.
        async (c, next) => {
          await next();
          const principal = getPrincipal(c);
          if (principal !== undefined && c.res.ok) {
            live.publish(principal.tenantId, { kind: 'switches' });
          }
        },
      );
    }
    const wakeEvents: MiddlewareHandler<StationEnv> = async (c, next) => {
      await next();
      const tenantId = (getPrincipal(c) ?? findVisit(c))?.tenantId;
      if (tenantId !== undefined && c.res.ok && !READ_METHODS.has(c.req.method)) {
        options.events?.wake(tenantId);
      }
    };
    app.use('/api/docks/*', wakeEvents);
    app.use('/api/visits/*', wakeEvents);
    mountDocks(app, options.docks, {
      controlDb: options.databases.control,
      dataDb: options.databases.data,
      resolveSession: staff.resolveTenantSession,
      resolveLockedScreen: async (c) => {
        const { tenantId, outletId } = await staff.requireLockedScreen(c);
        return { tenantId, outletId };
      },
      resolveLockedDevice: staff.requireLockedDevice,
      ...(options.diners !== undefined ? { diners: options.diners } : {}),
      ...(options.baseCapabilities !== undefined
        ? { baseCapabilities: options.baseCapabilities }
        : {}),
    });
  }

  const pinRateLimit = createRateLimiter({
    ...(options.now !== undefined ? { now: options.now } : {}),
    ...options.rateLimit,
    keyPrefix: 'pin',
  });
  const { staff: known } = options;
  // Only a device can try a PIN, so a guest on the same Wi-Fi cannot use up the tills' count.
  const pinLimit: typeof pinRateLimit = async (c, next) => {
    let fromDevice = true;
    try {
      fromDevice = known === undefined || (await known.identifyDevice(c)) !== undefined;
    } catch {
      // Still counted if the database does not answer.
    }
    if (!fromDevice) return next();
    return pinRateLimit(c, next);
  };
  for (const path of PIN_ROUTES) app.post(path, pinLimit);

  // Register feature routes here (one line per task).
  mountSitePages(app, options.databases.control);
  mountMessageLinks(app);
  mountEnquiries(app, {
    controlDb: options.databases.control,
    ...(options.now !== undefined ? { now: options.now } : {}),
  });
  if (options.auth !== undefined) {
    options.auth.mount(app);
    const { admin } = options.databases;
    if (admin !== undefined) {
      mountAdmin(app, {
        databases: { ...options.databases, admin },
        auth: options.auth,
        live,
        faults: options.faults,
        ...(options.backupStatus !== undefined ? { backupStatus: options.backupStatus } : {}),
        docks: options.docks ?? [],
        pay: options.pay,
        logger: options.logger ?? createLogger(),
        ...(options.mail !== undefined ? { mail: options.mail } : {}),
        ...(options.name !== undefined ? { name: options.name } : {}),
        ...(options.now !== undefined ? { now: options.now } : {}),
      });
    }
    const { signup } = options.databases;
    const { staff, auth, docks = [], databases, baseCapabilities } = options;
    if (signup !== undefined && staff !== undefined) {
      mountSignup(app, {
        databases: { signup, data: databases.data },
        auth,
        staff,
        docks,
        switches: ({ tenantId }) =>
          loadTenantDockStates(databases.control, { tenantId }, docks, {
            ...(baseCapabilities !== undefined ? { baseCapabilities } : {}),
          }),
        ...(options.now !== undefined ? { now: options.now } : {}),
      });
      mountAgreement(app, {
        databases: { signup, control: databases.control, data: databases.data },
        staff,
        live,
        ...(options.mail !== undefined ? { mail: options.mail } : {}),
        ...(options.name !== undefined ? { name: options.name } : {}),
        ...(options.now !== undefined ? { now: options.now } : {}),
      });
    }
  }
  if (options.diners !== undefined) {
    const { docks = [], databases, baseCapabilities } = options;
    options.diners.mount(app, {
      async openDocks(session) {
        const { states } = await loadTenantDockStates(
          databases.control,
          session,
          docks,
          baseCapabilities !== undefined ? { baseCapabilities } : {},
        );
        return docks
          .filter(
            (d) => d.registerPublicRoutes !== undefined || d.registerDinerRoutes !== undefined,
          )
          .map((d) => d.manifest.id)
          .filter((id) => states[id] === 'on');
      },
    });
    mountDinerLive(app, { hub: live, diners: options.diners });
  }
  if (options.staff !== undefined) {
    const { staff, docks = [], databases, baseCapabilities } = options;
    staff.mount(app);
    mountLive(app, {
      hub: live,
      staff,
      logger: options.logger ?? createLogger(),
      lockedDocks: docks
        .filter((d) => d.registerLockedRoutes !== undefined)
        .map((d) => d.manifest.id),
    });
    mountSettings(app, {
      dataDb: databases.data,
      staff,
      manifests: docks.map((d) => d.manifest),
      async approvedDocks(principal) {
        const session = { tenantId: principal.tenantId };
        const found = await loadTenantDockStates(databases.control, session, docks, {
          ...(baseCapabilities !== undefined ? { baseCapabilities } : {}),
        });
        return new Set(found.docks.filter((d) => d.approved).map((d) => d.dockId));
      },
      onChange: (tenantId, dockId) => live.publish(tenantId, { kind: 'settings', dockId }),
    });
    mountActivity(app, { dataDb: databases.data, staff });
    mountCustomers(app, { dataDb: databases.data, staff });
    mountExport(app, { databases, staff });
    mountLegal(app, { databases, staff });
    if (options.pay !== undefined) mountPay(app, { desk: options.pay, staff });
    if (options.whatsApp !== undefined) {
      mountWhatsApp(app, {
        ...{ desk: options.whatsApp, staff },
        ...(options.now !== undefined ? { now: options.now } : {}),
      });
    }
    if (databases.signup !== undefined) {
      mountPlan(app, {
        databases: { control: databases.control, signup: databases.signup },
        staff,
        ...(options.now !== undefined ? { now: options.now } : {}),
      });
    }
  }
  options.offline?.mount(app);

  return app;
}
