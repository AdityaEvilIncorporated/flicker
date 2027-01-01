import { randomUUID } from 'node:crypto';
import { data, type Tx } from '@flicker/db';
import { recordId, NOT_STORABLE, storable } from '@flicker/schemas';
import { and, asc, eq, isNull, ne } from 'drizzle-orm';
import type { Context, Hono } from 'hono';
import { z } from 'zod';
import { recordActivity } from '../activity/record';
import { isFreshSignIn } from '../auth/service';
import { hashToken, newToken, renewDeviceCookie, setStaffCookie } from '../devices/credentials';
import type { StationEnv } from '../src/app';
import { AppError } from '../src/errors';
import { insertIdempotent } from '../src/idempotency';
import { readJson } from '../src/record-id';
import { confirmActor, worksAt, type Access, type ActiveDevice, type Principal } from './access';
import { clearTries, withPin } from './attempts';
import { assertPinNotEasy, hashPin, pinSchema } from './pin';
import { canManageRole, ROLE_PERMISSIONS, roleAt, STAFF_ROLES, type WorkingRole } from './roles';

/**
 * With those who left, who stay for ever because old records name them. Far more than a restaurant
 * gets to in years.
 */
export const MOST_STAFF = 2000;

type StaffRow = typeof data.staff.$inferSelect;

const staffName = z.string().trim().min(1).max(60).refine(storable, NOT_STORABLE);
const role = z.enum(STAFF_ROLES);
const createBody = z.strictObject({
  id: recordId,
  name: staffName,
  role,
  pin: pinSchema,
  /** The only outlet they work at. Left out or null: every outlet. */
  outletId: recordId.nullish(),
});
const changeBody = z
  .strictObject({
    name: staffName,
    role,
    active: z.boolean(),
    pin: pinSchema,
    outletId: recordId.nullable(),
  })
  .partial()
  .refine((body) => Object.keys(body).length > 0);
const pinBody = z.strictObject({ staffId: recordId, pin: pinSchema });
const ownPinBody = z.strictObject({ currentPin: pinSchema, newPin: pinSchema });

const view = (row: StaffRow) => ({
  id: row.id,
  name: row.name,
  role: row.role,
  active: row.active,
  outletId: row.outletId,
});

/** Who belongs to one outlet looks after its people only. Null: after everybody. */
const ownOutlet = (actor: Principal, role: WorkingRole): string | null =>
  role === 'outlet_manager' && actor.kind === 'staff' ? actor.device.outletId : null;

/** Held, so that it cannot be closed at the same moment. */
async function requireOpenOutlet(tx: Tx, tenantId: string, id: string): Promise<void> {
  const o = data.outlets;
  const [found] = await tx
    .select({ id: o.id })
    .from(o)
    .where(and(eq(o.tenantId, tenantId), eq(o.id, id), isNull(o.closedAt)))
    .for('share');
  if (found === undefined) throw new AppError('NOT_FOUND');
}

/** Ends every open sign-in of this person, apart from the one named. */
async function endSessions(
  tx: Tx,
  tenantId: string,
  staffId: string,
  at: Date,
  except?: string,
): Promise<void> {
  const s = data.staffSessions;
  await tx
    .update(s)
    .set({ endedAt: at })
    .where(
      and(
        eq(s.tenantId, tenantId),
        eq(s.staffId, staffId),
        isNull(s.endedAt),
        ...(except !== undefined ? [ne(s.id, except)] : []),
      ),
    );
}

export function mountStaff(app: Hono<StationEnv>, access: Access): void {
  const { dataDb } = access;
  const log = (c: Context<StationEnv>, event: 'staff.changed' | 'staff.signed_in') =>
    c.get('logger').info(event, { requestId: c.get('requestId') });

  app.get('/api/staff', access.requireStaff('staff.manage', { preparing: true }), async (c) => {
    const actor = await access.resolvePrincipal(c);
    const { tenantId } = actor;
    const own = ownOutlet(actor, actor.role);
    const rows = await dataDb.withTenant({ tenantId }, (tx) =>
      tx
        .select()
        .from(data.staff)
        .where(
          and(
            eq(data.staff.tenantId, tenantId),
            own === null ? undefined : eq(data.staff.outletId, own),
          ),
        )
        .orderBy(asc(data.staff.name), asc(data.staff.id)),
    );
    // Where somebody can be said to work. Nothing to say with one outlet, or for a manager of one.
    const o = data.outlets;
    const outlets =
      own !== null
        ? []
        : await dataDb.withTenant({ tenantId }, (tx) =>
            tx
              .select({ id: o.id, name: o.name })
              .from(o)
              .where(and(eq(o.tenantId, tenantId), isNull(o.closedAt)))
              .orderBy(asc(o.createdAt), asc(o.id)),
          );
    return c.json({ staff: rows.map(view), ...(outlets.length > 1 ? { outlets } : {}) });
  });

  app.post('/api/staff', access.requireStaff('staff.manage', { preparing: true }), async (c) => {
    const actor = await access.resolvePrincipal(c);
    const { tenantId } = actor;
    const body = await readJson(c, createBody);
    if (!canManageRole(actor.role, body.role)) throw new AppError('FORBIDDEN');
    assertPinNotEasy(body.pin);
    const pinHash = await hashPin(access.pinKey, body.id, body.pin);
    const { record, replay } = await dataDb.withTenant({ tenantId }, async (tx) => {
      const actorRole = await confirmActor(tx, actor, 'staff.manage');
      if (!canManageRole(actorRole, body.role)) throw new AppError('FORBIDDEN');
      const outletId = ownOutlet(actor, actorRole) ?? body.outletId ?? null;
      if (outletId !== null) {
        // An owner is never kept to one outlet.
        if (body.role === 'owner') throw new AppError('VALIDATION_FAILED');
        await requireOpenOutlet(tx, tenantId, outletId);
      }
      const added = await insertIdempotent({
        insert: () =>
          tx
            .insert(data.staff)
            .values({ tenantId, id: body.id, name: body.name, role: body.role, pinHash, outletId })
            .onConflictDoNothing()
            .returning(),
        find: async () => {
          const rows = await tx
            .select()
            .from(data.staff)
            .where(and(eq(data.staff.tenantId, tenantId), eq(data.staff.id, body.id)));
          return rows[0];
        },
      });
      if (!added.replay) {
        // After adding, so that sending it again still gets the first answer. Refusing undoes it.
        if ((await tx.$count(data.staff, eq(data.staff.tenantId, tenantId))) > MOST_STAFF) {
          throw new AppError('STAFF_FULL');
        }
        await recordActivity(tx, actor, {
          action: 'staff.added',
          recordId: body.id,
          details: { role: body.role, ...(outletId !== null ? { outlet: outletId } : {}) },
        });
      }
      return added;
    });
    if (replay) c.header('X-Idempotent-Replay', 'true');
    else log(c, 'staff.changed');
    return c.json(view(record), replay ? 200 : 201);
  });

  app.patch(
    '/api/staff/:id',
    access.requireStaff('staff.manage', { preparing: true }),
    async (c) => {
      const actor = await access.resolvePrincipal(c);
      const { tenantId } = actor;
      const staffId = recordId.parse(c.req.param('id')).toLowerCase();
      const body = await readJson(c, changeBody);
      if (body.pin !== undefined) assertPinNotEasy(body.pin);
      const pinHash =
        body.pin !== undefined ? await hashPin(access.pinKey, staffId, body.pin) : undefined;
      const at = new Date(access.now());

      const saved = await dataDb.withTenant({ tenantId }, async (tx) => {
        // One change at a time, so two owners cannot remove each other and leave none.
        const actorRole = await confirmActor(tx, actor, 'staff.manage');
        const isPerson = and(eq(data.staff.tenantId, tenantId), eq(data.staff.id, staffId));
        const [person] = await tx.select().from(data.staff).where(isPerson).for('update');
        if (person === undefined) throw new AppError('NOT_FOUND');
        if (!canManageRole(actorRole, person.role)) throw new AppError('FORBIDDEN');
        const own = ownOutlet(actor, actorRole);
        if (own !== null && person.outletId !== own) throw new AppError('NOT_FOUND');
        if (body.role !== undefined && !canManageRole(actorRole, body.role)) {
          throw new AppError('FORBIDDEN');
        }
        const next = {
          role: body.role ?? person.role,
          active: body.active ?? person.active,
          outletId: body.outletId === undefined ? person.outletId : body.outletId,
        };
        const moved = next.outletId !== person.outletId;
        if (moved && own !== null) throw new AppError('FORBIDDEN');
        if (next.outletId !== null && next.role === 'owner') {
          throw new AppError('VALIDATION_FAILED');
        }
        if (moved && next.outletId !== null) await requireOpenOutlet(tx, tenantId, next.outletId);
        const stopsBeingOwner =
          person.role === 'owner' && person.active && (next.role !== 'owner' || !next.active);
        if (stopsBeingOwner && !(await hasActiveOwner(tx, tenantId, staffId))) {
          throw new AppError('LAST_OWNER');
        }
        const [changed] = await tx
          .update(data.staff)
          .set({
            ...next,
            ...(body.name !== undefined ? { name: body.name } : {}),
            ...(pinHash !== undefined ? { pinHash } : {}),
            updatedAt: at,
          })
          .where(isPerson)
          .returning();
        if (changed === undefined) throw new AppError('NOT_FOUND');
        if (pinHash !== undefined) await clearTries(tx, tenantId, staffId);
        if (pinHash !== undefined || !changed.active || moved)
          await endSessions(tx, tenantId, staffId, at);
        await recordActivity(tx, actor, {
          action: 'staff.changed',
          recordId: staffId,
          details: {
            ...(changed.name !== person.name ? { nameChanged: true } : {}),
            ...(pinHash !== undefined ? { pinChanged: true } : {}),
            ...(changed.role !== person.role
              ? { roleFrom: person.role, roleTo: changed.role }
              : {}),
            ...(changed.active !== person.active ? { active: changed.active } : {}),
            ...(moved ? { outlet: changed.outletId ?? 'all' } : {}),
          },
        });
        return changed;
      });
      log(c, 'staff.changed');
      return c.json(view(saved));
    },
  );

  /**
   * The way back in when an owner forgets their PIN and has no other browser. It is the one thing
   * an email sign-in can do on a shared device, and it ends that sign-in. The sign-in must be new:
   * one the owner forgot on the till must not let the next person choose the owner's PIN.
   */
  app.post('/api/staff/owner-pin', async (c) => {
    await access.findDevice(c); // Refuses a removed device.
    const owner = await access.findEmailOwner(c);
    if (owner === undefined || !isFreshSignIn(owner, access.now())) {
      throw new AppError('UNAUTHORIZED');
    }
    const tenantId = owner.activeTenantId;
    const body = await readJson(c, pinBody);
    assertPinNotEasy(body.pin);
    const staffId = body.staffId.toLowerCase();
    const pinHash = await hashPin(access.pinKey, staffId, body.pin);
    const at = new Date(access.now());
    await dataDb.withTenant({ tenantId }, async (tx) => {
      const changed = await tx
        .update(data.staff)
        .set({ pinHash, updatedAt: at })
        .where(
          and(
            eq(data.staff.tenantId, tenantId),
            eq(data.staff.id, staffId),
            eq(data.staff.role, 'owner'),
            data.staff.active,
          ),
        )
        .returning({ id: data.staff.id });
      if (changed.length === 0) throw new AppError('NOT_FOUND');
      await clearTries(tx, tenantId, staffId);
      await endSessions(tx, tenantId, staffId, at);
      const actor = { kind: 'owner', tenantId, role: 'owner', userId: owner.userId } as const;
      await recordActivity(tx, actor, { action: 'staff.owner_pin_reset', recordId: staffId });
    });
    await access.auth.endSession(c);
    log(c, 'staff.changed');
    return c.json({ ok: true });
  });

  /** Signing in also ends the last person's sign-in on this device, so it is how staff switch. */
  app.post('/api/staff-session', async (c) => {
    const device = await access.requireDevice(c);
    const body = await readJson(c, pinBody);
    const { tenantId } = device;
    const sessionId = randomUUID();
    const token = newToken();
    const person = await withPin(access, c, device, body, async (tx, found) => {
      const at = new Date(access.now());
      const s = data.staffSessions;
      await tx
        .update(s)
        .set({ endedAt: at })
        .where(and(eq(s.tenantId, tenantId), eq(s.deviceId, device.id), isNull(s.endedAt)));
      await tx.insert(s).values({
        tenantId,
        id: sessionId,
        deviceId: device.id,
        staffId: found.id,
        tokenHash: hashToken(token),
        lastSeenAt: at,
      });
      return found;
    });
    // An owner's email sign-in left on this device ends as soon as staff use it.
    if ((await access.auth.readSession(c)) !== null) await access.auth.endSession(c);
    setStaffCookie(c, sessionId, token);
    renewDeviceCookie(c);
    log(c, 'staff.signed_in');
    return c.json(sessionView({ ...person, role: roleAt(person) }, device), 201);
  });

  // Asking who is signed in is something screens do by themselves, so it is not activity.
  app.get(
    '/api/staff-session',
    access.requireStaff(undefined, { activity: false, preparing: true }),
    async (c) => {
      const principal = await access.resolvePrincipal(c);
      const { tenantId } = principal;
      // To choose from, for an owner who is at no device. With one outlet there is nothing to choose.
      const o = data.outlets;
      const outlets =
        principal.kind === 'staff'
          ? []
          : await dataDb.withTenant({ tenantId }, (tx) =>
              tx
                .select({ id: o.id, name: o.name, closedAt: o.closedAt })
                .from(o)
                .where(eq(o.tenantId, tenantId))
                .orderBy(asc(o.createdAt), asc(o.id)),
            );
      return c.json({
        ...principalView(principal),
        // The restaurant too, so a screen can tell one owner's two restaurants apart.
        restaurantId: tenantId,
        ...(outlets.length > 1
          ? {
              outlets: outlets.map(({ id, name, closedAt }) => ({
                id,
                name,
                closed: closedAt !== null,
              })),
            }
          : {}),
      });
    },
  );

  /** Sent at most once a minute while someone is touching the screen without saving anything. */
  app.post('/api/staff-session/touch', access.requireStaff(), (c) => c.json({ ok: true }));

  /** Locks the device now. Also the answer to "sign out": the next person enters their own PIN. */
  app.post('/api/staff-session/lock', async (c) => {
    const device = await access.requireDevice(c);
    const s = data.staffSessions;
    await dataDb.withTenant({ tenantId: device.tenantId }, (tx) =>
      tx
        .update(s)
        .set({ endedAt: new Date(access.now()) })
        .where(and(eq(s.tenantId, device.tenantId), eq(s.deviceId, device.id), isNull(s.endedAt))),
    );
    // The cookie stays: it opens nothing any more. On a slow line this answer can arrive after the
    // next person's PIN, and clearing it then would sign them out instead.
    return c.json({ ok: true });
  });

  app.post('/api/staff-session/pin', access.requireStaff(), async (c) => {
    const principal = await access.resolvePrincipal(c);
    if (principal.kind !== 'staff') throw new AppError('DEVICE_REQUIRED');
    const { tenantId, staffId } = principal;
    const body = await readJson(c, ownPinBody);
    assertPinNotEasy(body.newPin);
    const pinHash = await hashPin(access.pinKey, staffId, body.newPin);
    const at = new Date(access.now());
    const input = { staffId, pin: body.currentPin };
    await withPin(access, c, principal.device, input, async (tx) => {
      await tx
        .update(data.staff)
        .set({ pinHash, updatedAt: at })
        .where(and(eq(data.staff.tenantId, tenantId), eq(data.staff.id, staffId)));
      await clearTries(tx, tenantId, staffId);
      await endSessions(tx, tenantId, staffId, at, principal.sessionId);
      await recordActivity(tx, principal, { action: 'staff.own_pin_changed', recordId: staffId });
    });
    log(c, 'staff.changed');
    return c.json({ ok: true });
  });
}

/** Whether an active owner exists, leaving out one person if named. */
export async function hasActiveOwner(tx: Tx, tenantId: string, except?: string): Promise<boolean> {
  const rows = await tx
    .select({ id: data.staff.id })
    .from(data.staff)
    .where(
      and(
        eq(data.staff.tenantId, tenantId),
        eq(data.staff.role, 'owner'),
        data.staff.active,
        ...(except !== undefined ? [ne(data.staff.id, except)] : []),
      ),
    )
    .limit(1);
  return rows.length > 0;
}

function sessionView(
  person: { readonly id: string; readonly name: string; readonly role: WorkingRole },
  device: ActiveDevice,
) {
  const { id, name, role } = person;
  return {
    kind: 'staff' as const,
    // Screens know the five roles. What somebody may do is in `permissions`.
    staff: { id, name, role: role === 'outlet_manager' ? ('manager' as const) : role },
    permissions: [...ROLE_PERMISSIONS[role]].sort(),
    // Set for somebody who belongs to this device's outlet only.
    ...(role === 'outlet_manager' ? { outletId: device.outletId } : {}),
    idleLockMinutes: device.idleLockMinutes,
    kitchenScreen: device.kitchenScreen,
  };
}

function principalView(principal: Principal) {
  if (principal.kind === 'staff') {
    const { staffId: id, name, role: staffRole, device } = principal;
    return sessionView({ id, name, role: staffRole }, device);
  }
  return { kind: 'owner' as const, permissions: [...ROLE_PERMISSIONS.owner].sort() };
}
