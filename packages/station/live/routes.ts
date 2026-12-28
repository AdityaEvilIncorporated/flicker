import { Hono, type MiddlewareHandler } from 'hono';
import type { StationEnv } from '../src/app';
import { AppError } from '../src/errors';
import type { SafeLogger } from '../src/logger';
import { getPrincipal, type Principal } from '../staff/access';
import type { StaffService } from '../staff/service';
import type { LiveHub } from './hub';
import { withNotices } from './notices';

const READ_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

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

/** Before every other route: passes on what they tell screens, and notices changed sign-ins. */
export function liveMiddleware(hub: LiveHub): MiddlewareHandler<StationEnv> {
  return async (c, next) => {
    await withNotices(next, (notices) => {
      for (const { tenantId, notice } of notices) hub.publish(tenantId, notice);
    });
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
  readonly staff: Pick<StaffService, 'requireStaff'>;
  readonly logger: SafeLogger;
}

/** `GET /api/live`: one long answer (server-sent events) for as long as the screen is open. */
export function mountLive(app: Hono<StationEnv>, { hub, staff, logger }: LiveOptions): void {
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
    return c.body(stream, 200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      // Nothing on the way may collect or repack it.
      'Cache-Control': 'no-store, no-transform',
      'X-Accel-Buffering': 'no',
    });
  });
}
