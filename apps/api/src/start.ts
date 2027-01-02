import { control, openDatabase, type Database } from '@flicker/db';
import { createFollowUpsDock } from '@flicker/dock-follow-ups';
import {
  createDockCalls,
  loadTenantDockStates,
  oneTransactionAtATime,
  type DockDefinition,
} from '@flicker/dock-sdk';
import type { SafeLogger } from '@flicker/station';
import { createAuthService, type EmailAdapter } from '@flicker/station/auth';
import type { EventConsumer } from '@flicker/station/events';
import { createLiveHub, type LiveHub, type LiveHubOptions } from '@flicker/station/live';
import {
  createDinerService,
  createVisitCleanup,
  type VisitCleanupOptions,
} from '@flicker/station/public';
import type { SyncKind } from '@flicker/station/offline/server';
import { createStaffService } from '@flicker/station/staff';
import { serve } from '@hono/node-server';
import { ne } from 'drizzle-orm';
import { createApp, type AppOptions } from './app';
import { createDuesJob, type DuesJobOptions } from './dues';
import { createApiEvents, type ApiEventsOptions } from './events';
import { createFaultWatch } from './health';
import { createApiOffline } from './offline';
import { createPayDesk, createPayJob, type PayService } from './pay';
import { createDockTicker, type DockTickerOptions } from './ticker';
import { createWhatsAppDesk, createWhatsAppJob, type MetaService } from './whatsapp';

const SHUTDOWN_TIMEOUT_MS = 10_000;

export interface StartOptions extends Pick<
  AppOptions,
  'allowedOrigins' | 'allowLoopbackHttp' | 'baseCapabilities' | 'backupStatus' | 'version'
> {
  readonly urls: {
    /** `flicker_app` on the control database. */
    readonly control: string;
    /** `flicker_app` on the restaurant data. */
    readonly data: string;
    /** `flicker_auth` on the control database. */
    readonly auth: string;
    /** `flicker_admin` on the control database. Left out, there is no admin panel. */
    readonly admin?: string;
    /** `flicker_jobs` on the control database. */
    readonly jobs: string;
    /** `flicker_jobs` on the restaurant data, for retention clean-up of ended visits. */
    readonly jobsData?: string;
  };
  readonly secret: string;
  readonly baseUrl: string;
  readonly emailAdapter: EmailAdapter;
  /** The name shown in emails and in authenticator apps. */
  readonly name?: string;
  readonly logger: SafeLogger;
  /** 0 takes any free port. */
  readonly port: number;
  readonly docks?: readonly DockDefinition[];
  readonly eventConsumers?: readonly EventConsumer[];
  /** What devices may save without the internet and send later. */
  readonly syncKinds?: readonly SyncKind[];
  readonly eventTiming?: Pick<ApiEventsOptions, 'sweepMs' | 'retryDelayMs' | 'handlerTimeoutMs'>;
  readonly visitCleanup?: Pick<
    VisitCleanupOptions,
    'retentionDays' | 'intervalMs' | 'initialDelayMs' | 'batchSize' | 'maxBatchesPerTenant'
  >;
  readonly live?: LiveHubOptions;
  /** How often docks look for what fell due, and the clock they go by. */
  readonly tick?: Pick<DockTickerOptions, 'everyMs' | 'now'>;
  /** How often it is looked at what restaurants owe, and the clock that goes by. */
  readonly dues?: Pick<DuesJobOptions, 'everyMs' | 'now'>;
  /** The payment service. Left out, nobody can pay online and nothing is charged. */
  readonly pay?: {
    readonly service: PayService;
    /** Never on the real server: made-up money would count. Without it, test keys are refused. */
    readonly allowTestKeys?: boolean;
    readonly everyMs?: number;
    readonly now?: () => number;
  };
  /** Our WhatsApp number, for messages that go out without staff. Left out, none do. */
  readonly whatsApp?: {
    readonly meta: MetaService;
    /** Hides the numbers of guests in the control database. */
    readonly guestKey: string;
    /** The diner app's address. */
    readonly links: string;
    readonly everyMs?: number;
    readonly now?: () => Date;
  };
  /** The server cannot listen any more. */
  readonly onError?: () => void;
}

export interface RunningApi {
  readonly port: number;
  /** Tells open devices and phones what changed. */
  readonly live: LiveHub;
  /** Finishes requests and the delivery in hand. False if something had to be cut off. */
  stop(): Promise<boolean>;
}

/** The whole server: databases, sign-in, docks, the web server and message delivery. */
export async function startApi(options: StartOptions): Promise<RunningApi> {
  const { urls, whatsApp } = options;
  const faults = createFaultWatch(options.logger);
  const { logger } = faults;
  const live = createLiveHub(options.live);
  const opened: { close(): Promise<void> }[] = [];
  const open = (url: string, max?: number): Database => {
    const db = openDatabase(url, max !== undefined ? { max } : {});
    opened.push(db);
    return db;
  };
  const closeDatabases = async () => {
    const results = await Promise.allSettled(opened.map((o) => o.close()));
    return results.every((r) => r.status === 'fulfilled');
  };

  try {
    const databases = {
      control: open(urls.control),
      data: open(urls.data),
      ...(urls.admin !== undefined ? { admin: open(urls.admin, 2) } : {}),
      signup: open(urls.auth, 2),
    };
    const given = options.docks ?? [];
    const calls = createDockCalls(given);
    const numbers =
      whatsApp !== undefined
        ? createWhatsAppDesk({
            // Of its own, so that a slow answer from Meta never holds up the other jobs.
            jobs: open(urls.jobs, 2),
            control: databases.control,
            dataDb: oneTransactionAtATime(databases.data),
            meta: whatsApp.meta,
            guestKey: whatsApp.guestKey,
            links: whatsApp.links,
            async dockOf(tenantId) {
              const session = { tenantId };
              const { states } = await loadTenantDockStates(databases.control, session, given, {
                ...(options.baseCapabilities !== undefined
                  ? { baseCapabilities: options.baseCapabilities }
                  : {}),
              });
              if (states['follow-ups'] !== 'on') return undefined;
              return (tx) =>
                calls.from('follow-ups', { session, states, caller: { kind: 'event' }, tx });
            },
            logger,
            ...(whatsApp.now !== undefined ? { now: whatsApp.now } : {}),
          })
        : undefined;
    const numbersJob =
      numbers !== undefined
        ? createWhatsAppJob({
            desk: numbers,
            logger,
            ...(whatsApp?.everyMs !== undefined ? { everyMs: whatsApp.everyMs } : {}),
          })
        : undefined;
    const docks =
      numbers === undefined
        ? given
        : given.map((dock) =>
            dock.manifest.id === 'follow-ups'
              ? createFollowUpsDock({
                  whatsApp: numbers.view,
                  answer: numbers.answer,
                  ...(whatsApp?.now !== undefined ? { now: whatsApp.now } : {}),
                })
              : dock,
          );
    const auth = createAuthService({
      authDatabaseUrl: urls.auth,
      dataDb: databases.data,
      secret: options.secret,
      baseUrl: options.baseUrl,
      trustedOrigins: options.allowedOrigins,
      ...(options.allowLoopbackHttp !== undefined
        ? { allowLoopbackHttp: options.allowLoopbackHttp }
        : {}),
      emailAdapter: options.emailAdapter,
      ...(options.name !== undefined ? { issuer: options.name } : {}),
      logger,
    });
    opened.push(auth);
    const staff = createStaffService({
      databases,
      auth,
      secret: options.secret,
    });
    const diners = createDinerService({ databases, secret: options.secret });
    const jobsControl =
      docks.length > 0 || urls.jobsData !== undefined ? open(urls.jobs, 1) : undefined;
    const events =
      docks.length > 0 && jobsControl !== undefined
        ? createApiEvents({
            databases: { ...databases, jobs: jobsControl },
            docks,
            consumers: options.eventConsumers ?? [],
            ...(options.baseCapabilities !== undefined
              ? { baseCapabilities: options.baseCapabilities }
              : {}),
            live,
            logger,
            ...options.eventTiming,
          })
        : undefined;
    const visitCleanup =
      urls.jobsData !== undefined && jobsControl !== undefined
        ? createVisitCleanup({
            dataDb: open(urls.jobsData, 1),
            async listTenants() {
              const rows = await jobsControl.withoutTenant((tx) =>
                tx.select({ id: control.tenants.id }).from(control.tenants),
              );
              return rows.map((r) => r.id);
            },
            logger,
            ...options.visitCleanup,
          })
        : undefined;
    const ticker =
      docks.some((d) => d.onTick !== undefined) && jobsControl !== undefined
        ? createDockTicker({
            dataDb: databases.data,
            docks,
            async listTenants() {
              const rows = await jobsControl.withoutTenant((tx) =>
                tx
                  .select({ id: control.tenants.id })
                  .from(control.tenants)
                  .where(ne(control.tenants.status, 'closed')),
              );
              return rows.map((r) => r.id);
            },
            live,
            logger,
            ...options.tick,
          })
        : undefined;
    const dues =
      jobsControl !== undefined
        ? createDuesJob({
            jobs: jobsControl,
            dataDb: databases.data,
            mail: options.emailAdapter,
            name: options.name ?? 'Flicker',
            live,
            logger,
            ...options.dues,
          })
        : undefined;
    const { pay } = options;
    const desk =
      pay !== undefined
        ? createPayDesk({
            // Of its own, so that a payment never waits for the other jobs.
            jobs: open(urls.jobs, 2),
            service: pay.service,
            ...(pay.allowTestKeys !== undefined ? { allowTestKeys: pay.allowTestKeys } : {}),
            mail: options.emailAdapter,
            name: options.name ?? 'Flicker',
            live,
            logger,
            ...(pay.now !== undefined ? { now: pay.now } : {}),
          })
        : undefined;
    const payJob =
      desk !== undefined
        ? createPayJob({
            desk,
            logger,
            ...(pay?.everyMs !== undefined ? { everyMs: pay.everyMs } : {}),
          })
        : undefined;
    const offline = createApiOffline({
      databases,
      auth,
      secret: options.secret,
      docks,
      kinds: options.syncKinds ?? [],
      ...(options.baseCapabilities !== undefined
        ? { baseCapabilities: options.baseCapabilities }
        : {}),
      ...(events !== undefined ? { events } : {}),
    });
    const app = createApp({
      databases,
      auth,
      staff,
      diners,
      offline,
      ...(desk !== undefined ? { pay: desk } : {}),
      ...(numbers !== undefined ? { whatsApp: numbers } : {}),
      docks,
      mail: options.emailAdapter,
      ...(options.name !== undefined ? { name: options.name } : {}),
      ...(events !== undefined ? { events } : {}),
      allowedOrigins: options.allowedOrigins,
      ...(options.allowLoopbackHttp !== undefined
        ? { allowLoopbackHttp: options.allowLoopbackHttp }
        : {}),
      ...(options.baseCapabilities !== undefined
        ? { baseCapabilities: options.baseCapabilities }
        : {}),
      live,
      faults,
      ...(options.backupStatus !== undefined ? { backupStatus: options.backupStatus } : {}),
      ...(options.version !== undefined ? { version: options.version } : {}),
      logger,
    });

    // Local only: in production the tunnel reaches it on this machine.
    const server = serve({ fetch: app.fetch, port: options.port, hostname: '127.0.0.1' });
    if ('requestTimeout' in server) server.requestTimeout = 30_000;
    if ('headersTimeout' in server) server.headersTimeout = 10_000;
    if ('keepAliveTimeout' in server) server.keepAliveTimeout = 65_000;
    await new Promise<void>((resolve, reject) => {
      server.once('listening', resolve);
      server.once('error', reject);
    });
    server.on('error', () => options.onError?.());
    const address = server.address();
    const port = typeof address === 'object' && address !== null ? address.port : options.port;
    logger.info('server.started', { port });
    events?.start();
    visitCleanup?.start();
    ticker?.start();
    dues?.start();
    payJob?.start();
    numbersJob?.start();

    const finish = async (): Promise<boolean> => {
      // Their answers never end by themselves, so the server would wait for them.
      live.stop();
      // Node closes only the connections that are idle at this moment. One that was still answering
      // would stay open for another request, and keep the server from stopping.
      const idle = setInterval(() => {
        if ('closeIdleConnections' in server) server.closeIdleConnections();
      }, 50);
      let timer: ReturnType<typeof setTimeout> | undefined;
      const tooLate = new Promise<false>((resolve) => {
        timer = setTimeout(() => {
          if ('closeAllConnections' in server) server.closeAllConnections();
          resolve(false);
        }, SHUTDOWN_TIMEOUT_MS);
      });
      const finished = Promise.all([
        new Promise<void>((resolve) => server.close(() => resolve())),
        events?.stop(),
        visitCleanup?.stop(),
        ticker?.stop(),
        dues?.stop(),
        payJob?.stop(),
        numbersJob?.stop(),
      ]).then(() => true);
      const inTime = await Promise.race([finished, tooLate]);
      clearTimeout(timer);
      clearInterval(idle);
      return (await closeDatabases()) && inTime;
    };
    let stopped: Promise<boolean> | undefined;
    return { port, live, stop: () => (stopped ??= finish()) };
  } catch (err) {
    await closeDatabases();
    throw err;
  }
}
