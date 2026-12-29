import { recordId } from '@flicker/schemas';
import type { Context } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { hashToken, sameHash, sign } from '../devices/credentials';
import type { StationEnv } from '../src/app';
import type { DinerVisit } from './visits';

/** One cookie for each visit, so that two restaurants open side by side never mix. */
const PREFIX = 'flicker.visit.';
const FULL_PREFIX = `__Host-${PREFIX}`;
/** Browsers send them all with each request, so the oldest make room. */
const MAX_VISITS = 8;
const COOKIE = {
  prefix: 'host',
  secure: true,
  httpOnly: true,
  sameSite: 'Lax',
  path: '/',
} as const;

export interface VisitCredential extends DinerVisit {
  readonly tokenHash: string;
  readonly expiresAt: number;
}

/**
 * As with a device, the server signed the restaurant's name when it opened the visit, so a browser
 * cannot pick another. Undefined for a visit that is made up, changed or past its time.
 */
export function parseVisitCookieValue(
  value: string | undefined,
  key: Buffer,
  visitId: string,
  now: number,
): VisitCredential | undefined {
  if (!recordId.safeParse(visitId).success) return undefined;
  const cut = value?.lastIndexOf('.') ?? -1;
  if (value === undefined || cut < 0) return undefined;
  const body = value.slice(0, cut);
  if (!sameHash(value.slice(cut + 1), sign(key, body))) return undefined;
  const parts = body.split('.');
  if (parts.length !== 5) return undefined;
  const [tenantId, id, placeId, until, token] = parts as [string, string, string, string, string];
  const expiresAt = Number(until);
  if (id !== visitId || !(expiresAt > now)) return undefined;
  return { tenantId, visitId, placeId, expiresAt, tokenHash: hashToken(token) };
}

export function getVisitCookieValue(c: Context<StationEnv>, visitId: string): string | undefined {
  if (!recordId.safeParse(visitId).success) return undefined;
  return getCookie(c, PREFIX + visitId, 'host');
}

export function readVisitCookie(
  c: Context<StationEnv>,
  key: Buffer,
  visitId: string,
  now: number,
): VisitCredential | undefined {
  return parseVisitCookieValue(getVisitCookieValue(c, visitId), key, visitId, now);
}

/** Every visit this browser holds that the server opened and whose time is not over. */
export function readVisitCookies(
  c: Context<StationEnv>,
  key: Buffer,
  now: number,
): VisitCredential[] {
  return Object.keys(getCookie(c))
    .filter((name) => name.startsWith(FULL_PREFIX))
    .map((name) => readVisitCookie(c, key, name.slice(FULL_PREFIX.length), now))
    .filter((visit) => visit !== undefined);
}

export function setVisitCookie(
  c: Context<StationEnv>,
  key: Buffer,
  visit: DinerVisit & { readonly token: string; readonly expiresAt: number },
  now: number,
): void {
  const older = readVisitCookies(c, key, now).sort((a, b) => b.expiresAt - a.expiresAt);
  for (const { visitId } of older.slice(MAX_VISITS - 1)) {
    deleteCookie(c, PREFIX + visitId, COOKIE);
  }
  const { tenantId, visitId, placeId, expiresAt, token } = visit;
  const body = [tenantId, visitId, placeId, expiresAt, token].join('.');
  setCookie(c, PREFIX + visitId, `${body}.${sign(key, body)}`, {
    ...COOKIE,
    maxAge: Math.max(1, Math.floor((expiresAt - now) / 1000)),
  });
}
