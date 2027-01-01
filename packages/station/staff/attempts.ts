import { randomUUID } from 'node:crypto';
import { data, type Tx } from '@flicker/db';
import { and, eq } from 'drizzle-orm';
import type { Context } from 'hono';
import type { StationEnv } from '../src/app';
import { AppError, classifyError } from '../src/errors';
import { worksAt, type Access, type ActiveDevice } from './access';
import { verifyPin } from './pin';

export const MAX_PIN_TRIES = 5;
/** Each lock in a row is longer. A correct PIN starts again from the first. */
export const PIN_LOCK_MINUTES = [5, 15, 60] as const;

type StaffRow = typeof data.staff.$inferSelect;

/**
 * Counts this try before the PIN is checked (L-076). The row lock makes tries sent together take
 * turns, and the count is saved even if the check never finishes.
 */
async function countTry(tx: Tx, device: ActiveDevice, staffId: string, nowMs: number) {
  const a = data.pinAttempts;
  const { tenantId } = device;
  const row = and(eq(a.tenantId, tenantId), eq(a.deviceId, device.id), eq(a.staffId, staffId));
  await tx
    .insert(a)
    .values({ tenantId, id: randomUUID(), deviceId: device.id, staffId })
    .onConflictDoNothing();
  const [current] = await tx.select().from(a).where(row).for('update');
  if (current === undefined) throw new AppError('INTERNAL_ERROR');

  const lockedFor = (until: Date) => Math.max(1, Math.ceil((until.getTime() - nowMs) / 1000));
  if (current.lockedUntil !== null && current.lockedUntil.getTime() > nowMs) {
    return { allowed: false, retryAfterSeconds: lockedFor(current.lockedUntil) };
  }
  const failed = (current.lockedUntil === null ? current.failed : 0) + 1;
  const minutes = PIN_LOCK_MINUTES[Math.min(current.locks, PIN_LOCK_MINUTES.length - 1)] ?? 60;
  const lockedUntil = failed >= MAX_PIN_TRIES ? new Date(nowMs + minutes * 60_000) : null;
  await tx
    .update(a)
    .set({
      failed,
      lockedUntil,
      locks: current.locks + (lockedUntil === null ? 0 : 1),
      updatedAt: new Date(nowMs),
    })
    .where(row);
  return {
    allowed: true,
    ...(lockedUntil !== null ? { retryAfterSeconds: lockedFor(lockedUntil) } : {}),
  };
}

/** Forgets wrong tries: on one device after a correct PIN, on all of them after a new PIN. */
export async function clearTries(
  tx: Tx,
  tenantId: string,
  staffId: string,
  deviceId?: string,
): Promise<void> {
  const a = data.pinAttempts;
  await tx
    .update(a)
    .set({ failed: 0, locks: 0, lockedUntil: null, updatedAt: new Date() })
    .where(
      and(
        eq(a.tenantId, tenantId),
        eq(a.staffId, staffId),
        ...(deviceId !== undefined ? [eq(a.deviceId, deviceId)] : []),
      ),
    );
}

/**
 * Checks a PIN, then runs `work` in one transaction that holds the device and the person. All PIN
 * checks go through here, so sign-in and approvals share one count.
 */
export async function withPin<T>(
  access: Access,
  c: Context<StationEnv>,
  device: ActiveDevice,
  input: { readonly staffId: string; readonly pin: string },
  work: (tx: Tx, person: StaffRow) => Promise<T>,
): Promise<T> {
  const { tenantId } = device;
  const requestId = c.get('requestId');
  const isPerson = and(eq(data.staff.tenantId, tenantId), eq(data.staff.id, input.staffId));

  const counted = await access.dataDb.withTenant({ tenantId }, async (tx) => {
    const [person] = await tx.select().from(data.staff).where(isPerson);
    if (person?.active !== true || !worksAt(person, device)) return undefined;
    return { person, ...(await countTry(tx, device, person.id, access.now())) };
  });
  if (counted === undefined) throw new AppError('PIN_INCORRECT');

  const correct =
    counted.allowed &&
    (await verifyPin(access.pinKey, counted.person.id, input.pin, counted.person.pinHash));
  if (!correct) {
    const { retryAfterSeconds } = counted;
    if (retryAfterSeconds !== undefined) {
      c.get('logger').warn('staff.pin_locked', { requestId });
      throw new AppError('PIN_LOCKED', { retryAfterSeconds });
    }
    c.get('logger').warn('staff.pin_incorrect', { requestId });
    throw new AppError('PIN_INCORRECT');
  }

  const run = access.dataDb.withTenant({ tenantId }, async (tx) => {
    // The check took a moment and held no lock, so look again (L-073).
    const [stillThere] = await tx
      .select({ revokedAt: data.devices.revokedAt })
      .from(data.devices)
      .where(and(eq(data.devices.tenantId, tenantId), eq(data.devices.id, device.id)))
      .for('update');
    if (stillThere === undefined || stillThere.revokedAt !== null) {
      throw new AppError('DEVICE_REMOVED');
    }
    const [person] = await tx.select().from(data.staff).where(isPerson).for('update');
    if (
      person?.active !== true ||
      !worksAt(person, device) ||
      person.pinHash !== counted.person.pinHash
    ) {
      throw new AppError('PIN_INCORRECT');
    }
    await clearTries(tx, tenantId, person.id, device.id);
    return work(tx, person);
  });
  return run.catch((err: unknown) => {
    const { code, retryAfterSeconds } = classifyError(err);
    // The try is counted already. Without a time to wait no page sends it again by itself, so that
    // a busy server never uses up the tries of a right PIN.
    if (code === 'SERVICE_UNAVAILABLE' && retryAfterSeconds !== undefined) {
      throw new AppError(code, { cause: err });
    }
    throw err;
  });
}
