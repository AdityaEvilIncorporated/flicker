import { data } from '@flicker/db';
import { recordId, NOT_STORABLE, storable } from '@flicker/schemas';
import { and, asc, count, eq, isNull, max } from 'drizzle-orm';
import type { Hono } from 'hono';
import { z } from 'zod';
import { recordActivity } from '../activity/record';
import type { StationEnv } from '../src/app';
import { AppError } from '../src/errors';
import { readJson } from '../src/record-id';
import { confirmActor, lockTenant, type Access } from '../staff/access';
import { hasActiveOwner } from '../staff/routes';
import { clearStaffCookie, hashToken, newToken, setDeviceCookie } from './credentials';
import { billSeries } from './series';

const deviceName = z.string().trim().min(1).max(60).refine(storable, NOT_STORABLE);
const idleLockMinutes = z.int().min(1).max(720);
const registerBody = z.strictObject({
  id: recordId,
  name: deviceName,
  outletId: recordId,
  idleLockMinutes: idleLockMinutes.optional(),
  kitchenScreen: z.boolean().optional(),
});
const changeBody = z
  .strictObject({ name: deviceName, idleLockMinutes, kitchenScreen: z.boolean() })
  .partial()
  .refine((body) => Object.keys(body).length > 0);

type DeviceView = Pick<
  typeof data.devices.$inferSelect,
  'id' | 'name' | 'outletId' | 'billSeries' | 'idleLockMinutes' | 'kitchenScreen'
>;
const view = (d: DeviceView) => ({
  id: d.id,
  name: d.name,
  outletId: d.outletId,
  billSeries: d.billSeries,
  idleLockMinutes: d.idleLockMinutes,
  kitchenScreen: d.kitchenScreen,
});

export function mountDevices(app: Hono<StationEnv>, access: Access): void {
  const { dataDb } = access;
  const d = data.devices;
  const s = data.staffSessions;

  /** What the PIN screen needs: this device, and the people who can sign in on it. */
  app.get('/api/device', async (c) => {
    const device = await access.requireDevice(c);
    const { tenantId } = device;
    const people = await dataDb.withTenant({ tenantId }, (tx) =>
      tx
        .select({ id: data.staff.id, name: data.staff.name, role: data.staff.role })
        .from(data.staff)
        .where(and(eq(data.staff.tenantId, tenantId), data.staff.active))
        .orderBy(asc(data.staff.name), asc(data.staff.id)),
    );
    // Whether the board may stay on while the names wait for a PIN.
    const lockedScreen = (await access.lockedScreenOf(device)) !== undefined;
    return c.json({ device: view(device), staff: people, lockedScreen });
  });

  /** Where a new device can be: asked while naming it, when it is not a device yet. */
  app.get('/api/outlets', async (c) => {
    const owner = await access.findOwnerAway(c);
    if (owner === undefined) throw new AppError('UNAUTHORIZED');
    const tenantId = owner.activeTenantId;
    const o = data.outlets;
    const outlets = await dataDb.withTenant({ tenantId }, (tx) =>
      tx
        .select({ id: o.id, name: o.name })
        .from(o)
        .where(eq(o.tenantId, tenantId))
        .orderBy(asc(o.createdAt), asc(o.id)),
    );
    return c.json({ outlets });
  });

  /**
   * The owner signs in by email on the new device and names it. The email sign-in then ends there,
   * because staff will use the device next.
   */
  app.post('/api/devices', async (c) => {
    const current = await access.findDevice(c);
    const body = await readJson(c, registerBody);
    if (current !== undefined) {
      if (current.id !== body.id.toLowerCase()) throw new AppError('CONFLICT');
      c.header('X-Idempotent-Replay', 'true');
      return c.json(view(current));
    }
    const owner = await access.findOwnerAway(c);
    if (owner === undefined) throw new AppError('UNAUTHORIZED');
    const tenantId = owner.activeTenantId;
    const token = newToken();
    const isDevice = and(eq(d.tenantId, tenantId), eq(d.id, body.id));
    const actor = { kind: 'owner', tenantId, role: 'owner', userId: owner.userId } as const;

    const device = await dataDb.withTenant({ tenantId }, async (tx) => {
      // One at a time, so that no two devices get the same bill series (L-072).
      await lockTenant(tx, tenantId, 'devices');
      const [earlier] = await tx.select().from(d).where(isDevice);
      if (earlier !== undefined) {
        // The first answer got lost, so its cookie never arrived. Once a device has been used it
        // cannot be set up again: two browsers would then make bills in one series.
        const used = await tx
          .select({ id: s.id })
          .from(s)
          .where(and(eq(s.tenantId, tenantId), eq(s.deviceId, earlier.id)))
          .limit(1);
        if (earlier.revokedAt !== null || used.length > 0) throw new AppError('CONFLICT');
        await tx
          .update(d)
          .set({ tokenHash: hashToken(token) })
          .where(isDevice);
        // The browser that had it is shut out, so this must not go unnoticed.
        await recordActivity(tx, actor, { action: 'device.set_up_again', recordId: earlier.id });
        return earlier;
      }
      // The email sign-in ends below, so without an owner PIN nobody could manage this device.
      if (!(await hasActiveOwner(tx, tenantId))) throw new AppError('OWNER_PIN_REQUIRED');
      const [total] = await tx.select({ n: count() }).from(d).where(eq(d.tenantId, tenantId));
      const [created] = await tx
        .insert(d)
        .values({
          tenantId,
          id: body.id,
          outletId: body.outletId,
          name: body.name,
          billSeries: billSeries(total?.n ?? 0),
          tokenHash: hashToken(token),
          ...(body.idleLockMinutes !== undefined ? { idleLockMinutes: body.idleLockMinutes } : {}),
          ...(body.kitchenScreen !== undefined ? { kitchenScreen: body.kitchenScreen } : {}),
        })
        .returning();
      if (created === undefined) throw new AppError('INTERNAL_ERROR');
      await recordActivity(tx, actor, {
        action: 'device.added',
        recordId: created.id,
        details: {
          series: created.billSeries,
          ...(created.kitchenScreen ? { kitchenScreen: true } : {}),
        },
      });
      return created;
    });

    await access.auth.endSession(c);
    clearStaffCookie(c);
    setDeviceCookie(c, access.cookieKey, { tenantId, deviceId: device.id, token });
    c.get('logger').info('device.registered', { requestId: c.get('requestId') });
    return c.json(view(device), 201);
  });

  app.get('/api/devices', access.requireStaff('devices.manage'), async (c) => {
    const { tenantId } = await access.resolvePrincipal(c);
    const rows = await dataDb.withTenant({ tenantId }, (tx) =>
      tx
        .select({ device: d, lastUsedAt: max(s.lastSeenAt) })
        .from(d)
        .leftJoin(s, and(eq(s.tenantId, d.tenantId), eq(s.deviceId, d.id)))
        .where(eq(d.tenantId, tenantId))
        .groupBy(d.tenantId, d.id)
        .orderBy(asc(d.createdAt), asc(d.id)),
    );
    return c.json({
      devices: rows.map(({ device, lastUsedAt }) => ({
        ...view(device),
        lastUsedAt: lastUsedAt?.toISOString() ?? null,
        removedAt: device.revokedAt?.toISOString() ?? null,
      })),
    });
  });

  app.patch('/api/devices/:id', access.requireStaff('devices.manage'), async (c) => {
    const actor = await access.resolvePrincipal(c);
    const { tenantId } = actor;
    const id = recordId.parse(c.req.param('id'));
    const body = await readJson(c, changeBody);
    const changed = await dataDb.withTenant({ tenantId }, async (tx) => {
      await confirmActor(tx, actor, 'devices.manage');
      const isDevice = and(eq(d.tenantId, tenantId), eq(d.id, id), isNull(d.revokedAt));
      const [before] = await tx.select().from(d).where(isDevice).for('update');
      const [after] = await tx
        .update(d)
        .set({
          ...(body.name !== undefined ? { name: body.name } : {}),
          ...(body.idleLockMinutes !== undefined ? { idleLockMinutes: body.idleLockMinutes } : {}),
          ...(body.kitchenScreen !== undefined ? { kitchenScreen: body.kitchenScreen } : {}),
          updatedAt: new Date(access.now()),
        })
        .where(isDevice)
        .returning();
      if (before === undefined || after === undefined) throw new AppError('NOT_FOUND');
      await recordActivity(tx, actor, {
        action: 'device.changed',
        recordId: id,
        details: {
          ...(after.name !== before.name ? { nameChanged: true } : {}),
          ...(after.idleLockMinutes !== before.idleLockMinutes
            ? { lockFrom: before.idleLockMinutes, lockTo: after.idleLockMinutes }
            : {}),
          ...(after.kitchenScreen !== before.kitchenScreen
            ? { kitchenScreen: after.kitchenScreen }
            : {}),
        },
      });
      return after;
    });
    return c.json(view(changed));
  });

  /** Every request looks the device up, so it stops working at once. Its bill series stays used. */
  app.post('/api/devices/:id/remove', access.requireStaff('devices.manage'), async (c) => {
    const actor = await access.resolvePrincipal(c);
    const { tenantId } = actor;
    const id = recordId.parse(c.req.param('id'));
    const at = new Date(access.now());
    await dataDb.withTenant({ tenantId }, async (tx) => {
      await confirmActor(tx, actor, 'devices.manage');
      const isDevice = and(eq(d.tenantId, tenantId), eq(d.id, id));
      const [device] = await tx.select().from(d).where(isDevice).for('update');
      if (device === undefined) throw new AppError('NOT_FOUND');
      if (device.revokedAt !== null) return;
      await tx.update(d).set({ revokedAt: at, updatedAt: at }).where(isDevice);
      await tx
        .update(s)
        .set({ endedAt: at })
        .where(and(eq(s.tenantId, tenantId), eq(s.deviceId, id), isNull(s.endedAt)));
      await recordActivity(tx, actor, { action: 'device.removed', recordId: id });
    });
    c.get('logger').info('device.removed', { requestId: c.get('requestId') });
    return c.json({ ok: true });
  });
}
