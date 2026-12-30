import { Hono, type MiddlewareHandler } from 'hono';
import { getPublicPlace, getVisit, type DinerService } from '../public';
import type { StationEnv } from '../src/app';
import { AppError } from '../src/errors';
import type { SafeLogger } from '../src/logger';
import { clientAddress } from '../src/rate-limit';
import { getPrincipal, type LockedScreen, type Principal } from '../staff/access';
import type { StaffService } from '../staff/service';
import type { LiveHub } from './hub';
import { withNotices } from './notices';

const READ_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

const SSE_HEADERS = {
  'Content-Type': 'text/event-stream; charset=utf-8',
  // Nothing on the way may collect or repack it.
  'Cache-Control': 'no-store, no-transform',
  'X-Accel-Buffering': 'no',
} as const;

const cookiesOf = (header: string): ReadonlySet<string> =>
  new Set(
    header
      .split(';')
      .map((cookie) => cookie.trim())
      .filter((cookie) => cookie.length > 0),
  );

/** The same as long as this sign-in, here or by email, is the one that connected, in this role. */
const signInOf = (principal: Principal): string =>
  principal.kind === 'staff'
    ? `staff:${principal.tenantId}:${principal.sessionId}:${principal.role}`
    : `owner:${principal.tenantId}:${principal.userId}`;

const lockedSignIn = ({ tenantId, deviceId, sessionId }: LockedScreen): string =>
  `locked:${tenantId}:${deviceId}:${sessionId}`;

/** Before every other route: passes on what they tell screens and visits, and notices changed sign-ins. */
export function liveMiddleware(hub: LiveHub): MiddlewareHandler<StationEnv> {
  return async (c, next) => {
    await withNotices(
      next,
      (notices) => {
        for (const { tenantId, notice } of notices) hub.publish(tenantId, notice);
      },
      {
        publishVisit: (notices) => {
          for (const { tenantId, visitId, notice } of notices) {
            hub.publishVisit(tenantId, visitId, notice);
          }
        },
        publishPublic: (notices) => {
          for (const { tenantId, notice } of notices) hub.publishPublic(tenantId, notice);
        },
        visitsEnded: (ended) => {
          for (const { tenantId, visitIds } of ended) hub.recheckVisits(tenantId, visitIds);
        },
      },
    );
    if (READ_METHODS.has(c.req.method) || !c.res.ok) return;
    const { path } = c.req;
    if (/^\/api\/(staff|devices)(\/|$)/.test(path)) {
      const principal = getPrincipal(c);
      if (principal !== undefined) hub.recheck({ tenantId: principal.tenantId });
    } else if (/^\/api\/(auth|staff-session)(\/|$)/.test(path)) {
      hub.recheck({ cookies: cookiesOf(c.req.header('cookie') ?? '') });
    }
  };
}

export interface LiveOptions {
  readonly hub: LiveHub;
  readonly staff: Pick<StaffService, 'requireStaff' | 'requireLockedScreen'>;
  /** Docks with something to show on a locked kitchen screen. */
  readonly lockedDocks?: readonly string[];
  readonly logger: SafeLogger;
}

/** `GET /api/live`: one long answer (server-sent events) for as long as the staff screen is open. */
export function mountLive(
  app: Hono<StationEnv>,
  { hub, staff, logger, lockedDocks = [] }: LiveOptions,
): void {
  // An open screen is not a person using the device, so it must not keep it unlocked.
  const signedIn = staff.requireStaff(undefined, { activity: false });

  // A long answer outlives the check that let it start. This asks the same question again, as a new
  // request with the same cookies.
  const again = new Hono<StationEnv>();
  again.use(async (c, next) => {
    c.set('logger', logger);
    await next();
  });
  again.get('/', signedIn, (c) => {
    const principal = getPrincipal(c);
    return principal === undefined ? c.body(null, 401) : c.text(signInOf(principal));
  });
  again.get('/locked', async (c) => c.text(lockedSignIn(await staff.requireLockedScreen(c))));
  again.onError((_, c) => c.body(null, 401));

  app.get('/api/live', signedIn, (c) => {
    const principal = getPrincipal(c);
    if (principal === undefined) throw new AppError('UNAUTHORIZED');
    // Nobody would read or close the long answer to a HEAD request.
    if (c.req.raw.method === 'HEAD') return c.body(null, 204);
    const cookie = c.req.header('cookie') ?? '';
    const signIn = signInOf(principal);
    const stream = hub.open({
      tenantId: principal.tenantId,
      signIn,
      after: c.req.header('last-event-id'),
      cookies: cookiesOf(cookie),
      async stillAllowed() {
        const res = await again.request('/', { headers: { cookie } });
        return res.ok && (await res.text()) === signIn;
      },
    });
    return c.body(stream, 200, SSE_HEADERS);
  });

  /** For a kitchen screen that is locked: only that this one dock changed. */
  app.get('/api/locked/live/:dockId', async (c) => {
    const screen = await staff.requireLockedScreen(c);
    const dockId = c.req.param('dockId');
    if (!lockedDocks.includes(dockId)) throw new AppError('NOT_FOUND');
    if (c.req.raw.method === 'HEAD') return c.body(null, 204);
    const cookie = c.req.header('cookie') ?? '';
    const signIn = lockedSignIn(screen);
    const stream = hub.open({
      tenantId: screen.tenantId,
      dockId,
      signIn,
      after: c.req.header('last-event-id'),
      cookies: cookiesOf(cookie),
      async stillAllowed() {
        const res = await again.request('/locked', { headers: { cookie } });
        return res.ok && (await res.text()) === signIn;
      },
    });
    return c.body(stream, 200, SSE_HEADERS);
  });
}

export interface DinerLiveOptions {
  readonly hub: LiveHub;
  readonly diners: Pick<
    DinerService,
    'openVisit' | 'captureVisitCheck' | 'openPlace' | 'placeCheck'
  >;
}

/**
 * `GET /api/visits/:visitId/live`: one long answer bound strictly to that diner visit.
 * `GET /api/public/:code/live`: one for a page that anyone with the printed code may read. It says
 * only that something on such a page changed.
 */
export function mountDinerLive(app: Hono<StationEnv>, { hub, diners }: DinerLiveOptions): void {
  app.get('/api/visits/:visitId/live', diners.openVisit, (c) => {
    const visit = getVisit(c);
    if (c.req.raw.method === 'HEAD') return c.body(null, 204);
    const stillAllowed = diners.captureVisitCheck(c, visit.visitId);
    const stream = hub.openVisit({
      tenantId: visit.tenantId,
      visitId: visit.visitId,
      address: clientAddress(c),
      after: c.req.header('last-event-id'),
      jitter: true,
      stillAllowed,
    });
    return c.body(stream, 200, SSE_HEADERS);
  });

  const neverKept: MiddlewareHandler<StationEnv> = async (c, next) => {
    await next();
    // `openPlace` lets phones keep an answer for a minute. This one is never finished.
    if (c.res.ok) c.res.headers.set('Cache-Control', SSE_HEADERS['Cache-Control']);
  };
  app.get('/api/public/:code/live', neverKept, diners.openPlace, (c) => {
    const { tenantId } = getPublicPlace(c);
    if (c.req.raw.method === 'HEAD') return c.body(null, 204);
    const stream = hub.openPublic({
      tenantId,
      address: clientAddress(c),
      after: c.req.header('last-event-id'),
      jitter: true,
      stillAllowed: diners.placeCheck(c),
    });
    return c.body(stream, 200, SSE_HEADERS);
  });
}
