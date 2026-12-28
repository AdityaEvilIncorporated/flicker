import { createHash } from 'node:crypto';
import { clientAddress, rememberBriefly, type StationEnv } from '@flicker/station';
import { AUTH_COOKIE_NAMES, type AuthService } from '@flicker/station/auth';
import type { StaffService } from '@flicker/station/staff';
import type { Context } from 'hono';
import { getCookie } from 'hono/cookie';

export interface CallerOptions {
  readonly staff?: Pick<StaffService, 'identifyDevice'> | undefined;
  readonly auth?: Pick<AuthService, 'readSession'> | undefined;
  readonly now?: (() => number) | undefined;
}

const SIGNED_IN = ['device:', 'session:'] as const;

/** True for a key that stands for a sign-in the server has checked, and not for an address. */
export const isSignedInCaller = (key: string) => SIGNED_IN.some((s) => key.startsWith(s));

/**
 * Whose request count this is. All tills and phones in one restaurant share one internet address,
 * so a checked sign-in is counted on its own. Everything else, a made-up or ended sign-in too, is
 * counted by address. So are sign-in attempts, whoever sends them.
 */
export function createCallerKey({ staff, auth, now }: CallerOptions) {
  const knownSessions = rememberBriefly(now ?? (() => Math.trunc(performance.now())));

  async function signedIn(c: Context<StationEnv>): Promise<string | undefined> {
    const device = await staff?.identifyDevice(c);
    if (device !== undefined) return `device:${device}`;
    const cookie = getCookie(c, AUTH_COOKIE_NAMES.sessionToken);
    if (auth === undefined || cookie === undefined) return undefined;
    const session = await knownSessions(
      createHash('sha256').update(cookie).digest('base64url'),
      async () => (await auth.readSession(c))?.sessionId,
    );
    return session === undefined ? undefined : `session:${session}`;
  }

  return async (c: Context<StationEnv>): Promise<string> => {
    const signingIn = c.req.method === 'POST' && c.req.path.startsWith('/api/auth/');
    if (!signingIn) {
      try {
        const key = await signedIn(c);
        if (key !== undefined) return key;
      } catch {
        // A database that does not answer must not stop the count.
      }
    }
    return clientAddress(c);
  };
}
