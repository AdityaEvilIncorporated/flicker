import { data, type Tx } from '@flicker/db';
import { and, count, eq, isNull } from 'drizzle-orm';
import { recordActivity } from '../activity/record';
import { AppError } from '../src/errors';
import { lockTenant, type OwnerPrincipal } from '../staff/access';
import { hasActiveOwner } from '../staff/routes';
import { hashToken } from './credentials';
import { billSeries } from './series';

type Device = typeof data.devices.$inferSelect;

export interface NewDevice {
  readonly id: string;
  readonly name: string;
  readonly outletId: string;
  readonly idleLockMinutes?: number | undefined;
  readonly kitchenScreen?: boolean | undefined;
}

/**
 * Writes a device that an owner adds. The same id again gives it a new token, in case the first
 * answer got lost, until someone has used it.
 */
export async function registerDevice(
  tx: Tx,
  actor: OwnerPrincipal,
  wanted: NewDevice,
  token: string,
  /** Added by the code on the owner's screen, not by the owner's own sign-in on the device. */
  { byCode = false }: { byCode?: boolean } = {},
): Promise<Device> {
  const d = data.devices;
  const s = data.staffSessions;
  const { tenantId } = actor;
  const isDevice = and(eq(d.tenantId, tenantId), eq(d.id, wanted.id));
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
  // Held, so that the outlet cannot be closed at the same moment. One that does not exist is refused below.
  const o = data.outlets;
  const [closed] = await tx
    .select({ closedAt: o.closedAt })
    .from(o)
    .where(and(eq(o.tenantId, tenantId), eq(o.id, wanted.outletId)))
    .for('share');
  if (closed !== undefined && closed.closedAt !== null) throw new AppError('CONFLICT');
  // Without an owner PIN nobody could manage this device.
  if (!(await hasActiveOwner(tx, tenantId))) throw new AppError('OWNER_PIN_REQUIRED');
  const [total] = await tx.select({ n: count() }).from(d).where(eq(d.tenantId, tenantId));
  const [created] = await tx
    .insert(d)
    .values({
      tenantId,
      id: wanted.id,
      outletId: wanted.outletId,
      name: wanted.name,
      billSeries: billSeries(total?.n ?? 0),
      tokenHash: hashToken(token),
      ...(wanted.idleLockMinutes !== undefined ? { idleLockMinutes: wanted.idleLockMinutes } : {}),
      ...(wanted.kitchenScreen !== undefined ? { kitchenScreen: wanted.kitchenScreen } : {}),
    })
    .returning();
  if (created === undefined) throw new AppError('INTERNAL_ERROR');
  await recordActivity(tx, actor, {
    action: 'device.added',
    recordId: created.id,
    details: {
      series: created.billSeries,
      ...(created.kitchenScreen ? { kitchenScreen: true } : {}),
      ...(byCode ? { byCode: true } : {}),
    },
  });
  return created;
}
