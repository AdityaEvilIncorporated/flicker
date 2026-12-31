import { createHash, createHmac, hkdfSync, randomBytes, timingSafeEqual } from 'node:crypto';
import { recordId } from '@flicker/schemas';
import type { Context } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import type { StationEnv } from '../src/app';

const DEVICE_COOKIE = 'flicker.device';
const STAFF_COOKIE = 'flicker.staff';
// Browsers keep a cookie for 400 days at most. Each PIN sign-in starts the count again.
const DEVICE_COOKIE_SECONDS = 400 * 24 * 60 * 60;
const COOKIE = {
  prefix: 'host',
  secure: true,
  httpOnly: true,
  sameSite: 'Lax',
  path: '/',
} as const;

export interface DeviceCredential {
  readonly tenantId: string;
  readonly deviceId: string;
  readonly tokenHash: string;
}
export interface StaffCredential {
  readonly sessionId: string;
  readonly tokenHash: string;
}

type KeyUse =
  'device-cookie' | 'device-code' | 'staff-pin' | 'email-code' | 'recovery-code' | 'diner-visit';

/** A separate key for each use, so that one kind of value can never stand in for another. */
export function deriveKey(secret: string, use: KeyUse): Buffer {
  return Buffer.from(hkdfSync('sha256', secret, '', `flicker/${use}/v1`, 32));
}

export const newToken = () => randomBytes(32).toString('base64url');
export const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');

export function sameHash(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

export const sign = (key: Buffer, body: string) =>
  createHmac('sha256', key).update(body).digest('base64url');

/**
 * The cookie names the restaurant, because without one the database shows no device at all. The
 * server signed that name when the device was set up, so a browser cannot pick another.
 */
export function setDeviceCookie(
  c: Context<StationEnv>,
  key: Buffer,
  device: { tenantId: string; deviceId: string; token: string },
): void {
  const body = `${device.tenantId}.${device.deviceId}.${device.token}`;
  setCookie(c, DEVICE_COOKIE, `${body}.${sign(key, body)}`, {
    ...COOKIE,
    maxAge: DEVICE_COOKIE_SECONDS,
  });
}

/** Sends the same device cookie again, so that a device in daily use never runs out. */
export function renewDeviceCookie(c: Context<StationEnv>): void {
  const value = getCookie(c, DEVICE_COOKIE, 'host');
  if (value !== undefined) {
    setCookie(c, DEVICE_COOKIE, value, { ...COOKIE, maxAge: DEVICE_COOKIE_SECONDS });
  }
}

export function readDeviceCookie(
  c: Context<StationEnv>,
  key: Buffer,
): DeviceCredential | undefined {
  const parts = getCookie(c, DEVICE_COOKIE, 'host')?.split('.');
  if (parts?.length !== 4) return undefined;
  const [tenantId, deviceId, token, signature] = parts as [string, string, string, string];
  if (!sameHash(signature, sign(key, `${tenantId}.${deviceId}.${token}`))) return undefined;
  if (!recordId.safeParse(tenantId).success || !recordId.safeParse(deviceId).success) {
    return undefined;
  }
  return { tenantId, deviceId, tokenHash: hashToken(token) };
}

/** Lasts until the browser closes; the server ends it sooner when the device sits idle. */
export function setStaffCookie(c: Context<StationEnv>, sessionId: string, token: string): void {
  setCookie(c, STAFF_COOKIE, `${sessionId}.${token}`, COOKIE);
}

export function readStaffCookie(c: Context<StationEnv>): StaffCredential | undefined {
  const parts = getCookie(c, STAFF_COOKIE, 'host')?.split('.');
  if (parts?.length !== 2) return undefined;
  const [sessionId, token] = parts as [string, string];
  if (!recordId.safeParse(sessionId).success) return undefined;
  return { sessionId, tokenHash: hashToken(token) };
}

export function clearStaffCookie(c: Context<StationEnv>): void {
  deleteCookie(c, STAFF_COOKIE, COOKIE);
}

export function clearDeviceCookies(c: Context<StationEnv>): void {
  deleteCookie(c, DEVICE_COOKIE, COOKIE);
  clearStaffCookie(c);
}
