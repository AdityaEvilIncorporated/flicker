import { openDatabase, type Database } from '@flicker/db';
import type { DockDefinition } from '@flicker/dock-sdk';
import type { SafeLogger } from '@flicker/station';
import { createAuthService, type EmailAdapter } from '@flicker/station/auth';
import type { EventConsumer } from '@flicker/station/events';
import { createLiveHub, type LiveHubOptions } from '@flicker/station/live';
import { createDinerService } from '@flicker/station/public';
import type { SyncKind } from '@flicker/station/offline/server';
import { createStaffService } from '@flicker/station/staff';
import { serve } from '@hono/node-server';
import { createApp, type AppOptions } from './app';
import { createApiEvents, type ApiEventsOptions } from './events';
import { createFaultWatch } from './health';
import { createApiOffline } from './offline';

const SHUTDOWN_TIMEOUT_MS = 10_000;

export interface StartOptions extends Pick<
  AppOptions,
  'allowedOrigins' | 'allowLoopbackHttp' | 'baseCapabilities'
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
  readonly live?: LiveHubOptions;
  /** The server cannot listen any more. */
  readonly onError?: () => void;
}

export interface RunningApi {
  readonly port: number;
  /** Finishes requests and the delivery in hand. False if something had to be cut off. */
  stop(): Promise<boolean>;
}

/** The whole server: databases, sign-in, docks, the web server and message delivery. */
export async function startApi(options: StartOptions): Promise<RunningApi> {
  const { urls, docks = [] } = options;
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
    const staff = createStaffService({ databases, auth, secret: options.secret });
    const diners = createDinerService({ databases, secret: options.secret });
    const events =
      docks.length > 0
        ? createApiEvents({
            databases: { ...databases, jobs: open(urls.jobs, 1) },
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
      ]).then(() => true);
      const inTime = await Promise.race([finished, tooLate]);
      clearTimeout(timer);
      clearInterval(idle);
      return (await closeDatabases()) && inTime;
    };
    let stopped: Promise<boolean> | undefined;
    return { port, stop: () => (stopped ??= finish()) };
  } catch (err) {
    await closeDatabases();
    throw err;
  }
}
