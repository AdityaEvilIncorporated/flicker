import { createHash } from 'node:crypto';
import { clientAddress, rememberBriefly, type StationEnv } from '@flicker/station';
import { AUTH_COOKIE_NAMES, type AuthService } from '@flicker/station/auth';
import { isDinerPath } from '@flicker/station/public';
import type { StaffService } from '@flicker/station/staff';
import type { Context } from 'hono';
import { getCookie } from 'hono/cookie';

export interface CallerOptions {
  readonly staff?: Pick<StaffService, 'identifyDevice'> | undefined;
  readonly auth?: Pick<AuthService, 'readSession'> | undefined;
  readonly now?: (() => number) | undefined;
}

const SIGNED_IN = ['device:', 'person:'] as const;

/** True for a key that stands for a sign-in the server has checked, and not for an address. */
export const isSignedInCaller = (key: string) => SIGNED_IN.some((s) => key.startsWith(s));

const DINER = 'diner:';
/** True for the count that all diners behind one address share. */
export const isDinerAddress = (key: string) => key.startsWith(DINER);

/**
 * True if the cookie header names this cookie more than once. Hono and Better Auth may then read
 * different ones, and what is remembered for one would not be what is looked up.
 */
function sentTwice(c: Context<StationEnv>, name: string): boolean {
  const pairs = c.req.header('cookie')?.split(';') ?? [];
  return pairs.filter((pair) => pair.split('=', 1)[0]?.trim() === name).length > 1;
}

/**
 * Whose request count this is. All tills and phones in one restaurant share one internet address,
 * so a checked sign-in is counted on its own. Everything else, a made-up or ended sign-in too, is
 * counted by address. So are sign-in attempts, whoever sends them. Diners' phones have a count of
 * their own for each address, so that a full restaurant and its tills do not use up each other's.
 */
export function createCallerKey({ staff, auth, now }: CallerOptions) {
  const knownSessions = rememberBriefly(now ?? (() => Math.trunc(performance.now())));

  async function signedIn(c: Context<StationEnv>): Promise<string | undefined> {
    const device = await staff?.identifyDevice(c);
    if (device !== undefined) return `device:${device}`;
    const cookie = getCookie(c, AUTH_COOKIE_NAMES.sessionToken);
    if (auth === undefined || cookie === undefined) return undefined;
    if (sentTwice(c, AUTH_COOKIE_NAMES.sessionToken)) return undefined;
    const person = await knownSessions(
      createHash('sha256').update(cookie).digest('base64url'),
      // By person, so that signing in many times does not give one person many counts.
      async () => (await auth.readSession(c))?.userId,
    );
    return person === undefined ? undefined : `person:${person}`;
  }

  return async (c: Context<StationEnv>): Promise<string> => {
    if (isDinerPath(c.req.path)) return DINER + clientAddress(c);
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
