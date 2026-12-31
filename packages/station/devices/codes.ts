import { data } from '@flicker/db';
import { recordId } from '@flicker/schemas';
import { and, eq, gt, isNull, sql } from 'drizzle-orm';
import type { Hono } from 'hono';
import { z } from 'zod';
import type { StationEnv } from '../src/app';
import { AppError } from '../src/errors';
import { createRateLimiter } from '../src/rate-limit';
import { readJson } from '../src/record-id';
import type { Access } from '../staff/access';
import { hasActiveOwner } from '../staff/routes';
import {
  clearStaffCookie,
  hashToken,
  newToken,
  sameHash,
  setDeviceCookie,
  sign,
  type DeviceCredential,
} from './credentials';
import { registerDevice } from './register';
import { deviceName, deviceView } from './routes';

/** How long a code on the owner's screen can add its device. */
export const DEVICE_CODE_MINUTES = 5;
/** Tries in that time, for one address and for one restaurant. All phones of a cafe share one address. */
export const DEVICE_CODE_TRIES = 30;

const makeBody = z.strictObject({
  id: recordId,
  name: deviceName,
  outletId: recordId,
  kitchenScreen: z.boolean().optional(),
});
const joinBody = z.strictObject({ id: recordId, code: z.string().min(1).max(200) });

const SIGNATURE_LENGTH = 22;
const signatureOf = (key: Buffer, body: string) => sign(key, body).slice(0, SIGNATURE_LENGTH);

/**
 * It names the restaurant, because without one the database shows no code at all. It is signed, so
 * that only codes this server made reach the database or count against a restaurant.
 */
function writeCode(key: Buffer, tenantId: string, token: string): string {
  const body = `${Buffer.from(tenantId.replaceAll('-', ''), 'hex').toString('base64url')}.${token}`;
  return `${body}.${signatureOf(key, body)}`;
}

function readCode(key: Buffer, code: string): Omit<DeviceCredential, 'deviceId'> {
  const [tenant = '', token = '', signature = '', ...more] = code.split('.');
  if (more.length > 0 || !sameHash(signature, signatureOf(key, `${tenant}.${token}`))) {
    throw new AppError('DEVICE_CODE_ENDED');
  }
  const hex = Buffer.from(tenant, 'base64url').toString('hex');
  const tenantId = hex.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');
  return { tenantId, tokenHash: hashToken(token) };
}

/** The owner's screen shows a code; whoever scans it gets a device of this restaurant, no more. */
export function mountDeviceCodes(app: Hono<StationEnv>, access: Access): void {
  const { dataDb, codeKey } = access;
  const t = data.deviceCodes;
  const limits = {
    limit: DEVICE_CODE_TRIES,
    windowMs: DEVICE_CODE_MINUTES * 60_000,
    now: access.now,
  };

  app.post('/api/device-codes', access.requireStaff('devices.manage'), async (c) => {
    const owner = await access.resolvePrincipal(c);
    // Not with a PIN: four digits seen over a shoulder would be enough to add a stranger's phone.
    if (owner.kind !== 'owner') throw new AppError('FORBIDDEN');
    const body = await readJson(c, makeBody);
    const { tenantId, userId } = owner;
    const token = newToken();
    const now = new Date(access.now());
    const expiresAt = new Date(now.getTime() + DEVICE_CODE_MINUTES * 60_000);
    await dataDb.withTenant({ tenantId }, async (tx) => {
      if (!(await hasActiveOwner(tx, tenantId))) throw new AppError('OWNER_PIN_REQUIRED');
      const d = data.devices;
      const [sameName] = await tx
        .select({ id: d.id })
        .from(d)
        .where(
          and(
            eq(d.tenantId, tenantId),
            isNull(d.revokedAt),
            sql`lower(btrim(${d.name})) = lower(btrim(${body.name}))`,
          ),
        );
      if (sameName !== undefined) throw new AppError('CONFLICT');
      // The screen shows one code at a time, so the one before it ends here.
      await tx
        .update(t)
        .set({ expiresAt: now })
        .where(
          and(
            eq(t.tenantId, tenantId),
            eq(t.createdBy, userId),
            isNull(t.usedAt),
            gt(t.expiresAt, now),
          ),
        );
      await tx.insert(t).values({
        tenantId,
        id: body.id,
        tokenHash: hashToken(token),
        createdBy: userId,
        name: body.name,
        outletId: body.outletId,
        ...(body.kitchenScreen !== undefined ? { kitchenScreen: body.kitchenScreen } : {}),
        expiresAt,
      });
    });
    const code = writeCode(codeKey, tenantId, token);
    return c.json({ id: body.id, code, expiresAt: expiresAt.toISOString() }, 201);
  });

  /** The owner's screen asks whether its code was used. */
  app.get('/api/device-codes/:id', access.requireStaff('devices.manage'), async (c) => {
    const { tenantId } = await access.resolvePrincipal(c);
    const id = recordId.parse(c.req.param('id'));
    const [found] = await dataDb.withTenant({ tenantId }, (tx) =>
      tx
        .select({ usedAt: t.usedAt, expiresAt: t.expiresAt })
        .from(t)
        .where(and(eq(t.tenantId, tenantId), eq(t.id, id))),
    );
    if (found === undefined) throw new AppError('NOT_FOUND');
    const ended = found.expiresAt.getTime() <= access.now();
    return c.json({ state: found.usedAt !== null ? 'used' : ended ? 'ended' : 'waiting' });
  });

  /** The new phone sends what it scanned. Nobody is signed in on it, before or after. */
  app.post(
    '/api/devices/join',
    createRateLimiter({ ...limits, keyPrefix: 'device-code-address' }),
    // Counted only for codes this server made, so a stranger cannot use up a restaurant's tries.
    createRateLimiter({
      ...limits,
      keyPrefix: 'device-code-restaurant',
      keyGenerator: async (c) => readCode(codeKey, (await readJson(c, joinBody)).code).tenantId,
    }),
    async (c) => {
      const { id, code } = await readJson(c, joinBody);
      const { tenantId, tokenHash } = readCode(codeKey, code);
      const current = await access.findDevice(c).catch((error: unknown) => {
        // This is how a phone that was taken off the list comes back.
        if (error instanceof AppError && error.code === 'DEVICE_REMOVED') return undefined;
        throw error;
      });
      // It is a till already, with its own bill series and perhaps records that wait.
      if (current !== undefined) {
        if (current.id !== id.toLowerCase()) throw new AppError('CONFLICT');
        c.header('X-Idempotent-Replay', 'true');
        return c.json(deviceView(current));
      }
      if (!(await access.tenantIsActive(tenantId))) throw new AppError('DEVICE_CODE_ENDED');

      const token = newToken();
      const now = new Date(access.now());
      const device = await dataDb.withTenant({ tenantId }, async (tx) => {
        const thisCode = and(eq(t.tenantId, tenantId), eq(t.tokenHash, tokenHash));
        const inTime = gt(t.expiresAt, now);
        // Checked and used up in one statement: of two phones at once, the second finds nothing.
        const [fresh] = await tx
          .update(t)
          .set({ usedAt: now, deviceId: id })
          .where(and(thisCode, inTime, isNull(t.usedAt)))
          .returning();
        // The same phone again, because the first answer got lost on the way.
        const [again] = fresh
          ? []
          : await tx
              .select()
              .from(t)
              .where(and(thisCode, inTime, eq(t.deviceId, id)));
        const made = fresh ?? again;
        if (made === undefined) throw new AppError('DEVICE_CODE_ENDED');
        if (fresh !== undefined) {
          // A new code adds a device. It never takes over one that is there.
          const d = data.devices;
          const [taken] = await tx
            .select({ id: d.id })
            .from(d)
            .where(and(eq(d.tenantId, tenantId), eq(d.id, id)));
          if (taken !== undefined) throw new AppError('CONFLICT');
        }
        const { name, outletId, kitchenScreen, createdBy: userId } = made;
        return registerDevice(
          tx,
          { kind: 'owner', role: 'owner', tenantId, userId },
          { id, name, outletId, kitchenScreen },
          token,
          { byCode: true },
        );
      });

      // Staff use it next, so an email sign-in on it ends, as when an owner names a device.
      await access.auth.endSession(c);
      clearStaffCookie(c);
      setDeviceCookie(c, access.cookieKey, { tenantId, deviceId: device.id, token });
      c.get('logger').info('device.registered', { requestId: c.get('requestId') });
      return c.json(deviceView(device), 201);
    },
  );
}
