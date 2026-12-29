import { randomUUID } from 'node:crypto';
import type { OfflineClient } from '@flicker/station/offline';
import { expect, type Page } from '@playwright/test';

// Setting up a restaurant and its devices, for the tests with the real server.
/** What the build for browser tests adds to the page: apps/web/src/offline/client.ts. */
export type WithClient = Window & {
  flickerOffline: OfflineClient;
  flickerQr: Promise<typeof import('@flicker/station/qr')>;
};

export interface Restaurant {
  tenantId: string;
  outletId: string;
  email: string;
}
export const lookUp = async <T>(path: string) =>
  (await (await fetch(`http://127.0.0.1:3001${path}`)).json()) as T;
export const sales = (r: Restaurant) =>
  lookUp<{ id: string; item: string; staff_id: string }[]>(`/sales?tenant=${r.tenantId}`);

export const OWNER = { id: randomUUID(), name: 'Owner', role: 'owner', pin: '2580' };
export const CASHIER = { id: randomUUID(), name: 'Asha', role: 'cashier', pin: '4826' };

export async function post(page: Page, path: string, body: Record<string, unknown>) {
  const status = await page.evaluate(
    async ([to, json, id]) => {
      const res = await fetch(to, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-record-id': id,
          // All tests come from one address, which would soon have asked for too many codes.
          'cf-connecting-ip': `192.0.2.${Math.ceil(Math.random() * 250)}`,
        },
        body: json,
      });
      return res.status;
    },
    [path, JSON.stringify(body), String(body['id'] ?? randomUUID())] as const,
  );
  expect([200, 201], path).toContain(status);
}

/** The owner's real sign-in, two staff, and this browser as the till. */
export async function setUpTill(page: Page, r: Restaurant) {
  await signInOwner(page, r);
  await post(page, '/api/staff', OWNER);
  await post(page, '/api/staff', CASHIER);
  await addDevice(page, r);
}
async function signInOwner(page: Page, r: Restaurant) {
  const newest = () => lookUp<string | null>(`/otp?email=${r.email}`);
  const before = await newest();
  await post(page, '/api/auth/email-otp/send', { email: r.email });
  let otp: string | null = null;
  await expect.poll(async () => (otp = await newest()) !== null && otp !== before).toBe(true);
  await post(page, '/api/auth/email-otp/verify', { email: r.email, otp });
  await post(page, '/api/auth/select-tenant', { tenantId: r.tenantId });
}
/** One more device of a restaurant that has its staff. Setting one up ends the owner's sign-in. */
export async function setUpSecondDevice(page: Page, r: Restaurant) {
  await signInOwner(page, r);
  await addDevice(page, r);
}
async function addDevice(page: Page, r: Restaurant) {
  const id = randomUUID();
  await post(page, '/api/devices', { id, name: `Till ${id}`, outletId: r.outletId });
}
export async function signIn(page: Page, person: typeof CASHIER) {
  const input = { staffId: person.id, pin: person.pin };
  await post(page, '/api/staff-session', input);
  await page.evaluate((i) => (window as unknown as WithClient).flickerOffline.signedIn(i), input);
}
