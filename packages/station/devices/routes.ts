import { data } from '@flicker/db';
import { recordId, NOT_STORABLE, storable } from '@flicker/schemas';
import { and, asc, eq, isNull, max, or } from 'drizzle-orm';
import type { Hono } from 'hono';
import { z } from 'zod';
import { recordActivity } from '../activity/record';
import type { StationEnv } from '../src/app';
import { AppError } from '../src/errors';
import { readJson } from '../src/record-id';
import { confirmActor, type Access, type Principal } from '../staff/access';
import { clearStaffCookie, newToken, setDeviceCookie } from './credentials';
import { registerDevice } from './register';

export const deviceName = z.string().trim().min(1).max(60).refine(storable, NOT_STORABLE);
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
export const deviceView = (d: DeviceView) => ({
  id: d.id,
  name: d.name,
  outletId: d.outletId,
  billSeries: d.billSeries,
  idleLockMinutes: d.idleLockMinutes,
  kitchenScreen: d.kitchenScreen,
});

/** Who belongs to one outlet looks after its devices only. */
const within = (actor: Principal) =>
  actor.kind === 'staff' && actor.role === 'outlet_manager'
    ? eq(data.devices.outletId, actor.device.outletId)
    : undefined;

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
        .where(
          and(
            eq(data.staff.tenantId, tenantId),
            data.staff.active,
            or(isNull(data.staff.outletId), eq(data.staff.outletId, device.outletId)),
          ),
        )
        .orderBy(asc(data.staff.name), asc(data.staff.id)),
    );
    // Whether the board may stay on while the names wait for a PIN.
    const lockedScreen = (await access.lockedScreenOf(device)) !== undefined;
    return c.json({ device: deviceView(device), staff: people, lockedScreen });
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
        .where(and(eq(o.tenantId, tenantId), isNull(o.closedAt)))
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
      return c.json(deviceView(current));
    }
    const owner = await access.findOwnerAway(c);
    if (owner === undefined) throw new AppError('UNAUTHORIZED');
    const tenantId = owner.activeTenantId;
    const token = newToken();
    const actor = { kind: 'owner', tenantId, role: 'owner', userId: owner.userId } as const;
    const device = await dataDb.withTenant({ tenantId }, (tx) =>
      registerDevice(tx, actor, body, token),
    );

    await access.auth.endSession(c);
    clearStaffCookie(c);
    setDeviceCookie(c, access.cookieKey, { tenantId, deviceId: device.id, token });
    c.get('logger').info('device.registered', { requestId: c.get('requestId') });
    return c.json(deviceView(device), 201);
  });

  app.get('/api/devices', access.requireStaff('devices.manage'), async (c) => {
    const actor = await access.resolvePrincipal(c);
    const { tenantId } = actor;
    const rows = await dataDb.withTenant({ tenantId }, (tx) =>
      tx
        .select({ device: d, outlet: data.outlets.name, lastUsedAt: max(s.lastSeenAt) })
        .from(d)
        .leftJoin(
          data.outlets,
          and(eq(data.outlets.tenantId, d.tenantId), eq(data.outlets.id, d.outletId)),
        )
        .leftJoin(s, and(eq(s.tenantId, d.tenantId), eq(s.deviceId, d.id)))
        .where(and(eq(d.tenantId, tenantId), within(actor)))
        .groupBy(d.tenantId, d.id, data.outlets.name)
        .orderBy(asc(d.createdAt), asc(d.id)),
    );
    const several = new Set(rows.map(({ device }) => device.outletId)).size > 1;
    return c.json({
      devices: rows.map(({ device, outlet, lastUsedAt }) => ({
        ...deviceView(device),
        ...(several && outlet !== null ? { outletName: outlet } : {}),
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
      const isDevice = and(
        eq(d.tenantId, tenantId),
        eq(d.id, id),
        isNull(d.revokedAt),
        within(actor),
      );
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
    return c.json(deviceView(changed));
  });

  /** Every request looks the device up, so it stops working at once. Its bill series stays used. */
  app.post('/api/devices/:id/remove', access.requireStaff('devices.manage'), async (c) => {
    const actor = await access.resolvePrincipal(c);
    const { tenantId } = actor;
    const id = recordId.parse(c.req.param('id'));
    const at = new Date(access.now());
    await dataDb.withTenant({ tenantId }, async (tx) => {
      await confirmActor(tx, actor, 'devices.manage');
      const isDevice = and(eq(d.tenantId, tenantId), eq(d.id, id), within(actor));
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
