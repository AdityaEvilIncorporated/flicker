import { control, data, type Database, type TenantSession, type Tx } from '@flicker/db';
import { recordId } from '@flicker/schemas';
import { and, asc, desc, eq, isNull, or, sql } from 'drizzle-orm';
import type { Context, MiddlewareHandler } from 'hono';
import type { AuthService, AuthSessionInfo } from '../auth/service';
import {
  clearDeviceCookies,
  deriveKey,
  readDeviceCookie,
  readStaffCookie,
  sameHash,
} from '../devices/credentials';
import type { StationEnv } from '../src/app';
import { AppError } from '../src/errors';
import { rememberBriefly } from '../src/recent';
import { can, roleAt, type Permission, type WorkingRole } from './roles';

export interface StaffServiceOptions {
  readonly databases: { readonly control: Database; readonly data: Database };
  readonly auth: Pick<AuthService, 'readSession' | 'endSession'>;
  /**
   * The sign-in secret. Separate keys for device cookies and PINs are made from it, so changing it
   * signs out every device and makes every PIN stop working until it is set again.
   */
  readonly secret: string;
  /**
   * The restaurant this person asked for and that still waits for an answer. Left out, nobody can
   * set anything up before they are approved.
   */
  readonly findWaiting?: (userId: string) => Promise<WaitingRestaurant | undefined>;
  /**
   * Runs before anything is saved for a restaurant that still waits, and throws once it has written
   * too much. Nobody has looked at such a request yet, so it must not be able to fill the disk.
   */
  readonly beforePreparing?: (tenantId: string) => Promise<void>;
  readonly now?: () => number;
}

export interface WaitingRestaurant {
  readonly tenantId: string;
  /** The features that were asked for. */
  readonly dockIds: readonly string[];
}

export interface ActiveDevice {
  readonly tenantId: string;
  readonly id: string;
  readonly outletId: string;
  readonly name: string;
  readonly billSeries: string;
  readonly idleLockMinutes: number;
  /** Shows open tickets while it is locked. */
  readonly kitchenScreen: boolean;
}

/** A kitchen screen that may show its board although nobody is signed in on it. */
export interface LockedScreen {
  readonly tenantId: string;
  readonly deviceId: string;
  readonly outletId: string;
  /** The last sign-in on it. A new one makes this a different screen. */
  readonly sessionId: string;
}

/** Someone who entered their PIN on a shared device. */
export interface StaffPrincipal {
  readonly kind: 'staff';
  readonly tenantId: string;
  readonly role: WorkingRole;
  readonly staffId: string;
  readonly name: string;
  readonly sessionId: string;
  readonly device: ActiveDevice;
}
/** An owner signed in by email on a browser that is not a shared device. */
export interface OwnerPrincipal {
  readonly kind: 'owner';
  readonly tenantId: string;
  readonly role: 'owner';
  readonly userId: string;
  /** The outlet they chose to work at. Left out: all of them. */
  readonly outletId?: string;
  /**
   * Set while the request for this restaurant waits: the features that were asked for. Only
   * addresses that say `preparing` let such an owner in.
   */
  readonly preparing?: readonly string[];
}
export type Principal = StaffPrincipal | OwnerPrincipal;

export interface AccessOptions {
  /**
   * False for requests a screen makes by itself: they must not keep an unattended device open.
   * Left out, the screen says so with the header `X-Background: 1`. That is safe to believe,
   * because it can only lock the device sooner.
   */
  readonly activity?: boolean;
  /**
   * Also for an owner who sets up while the request waits. Everything else refuses them, so say it
   * only where nothing reaches a guest and nothing is sold.
   */
  readonly preparing?: boolean;
}

/** The screen says that it sets up the restaurant that waits, not the one the owner works in. */
export const PREPARING_HEADER = 'X-Preparing';
/** A picture's address cannot carry a header. */
const PREPARING_QUERY = 'preparing';

/** The restaurant that the screen shows. Every save of the staff app names it. */
export const RESTAURANT_HEADER = 'X-Restaurant';

/**
 * All windows of a browser share one sign-in, so another window may have opened a different
 * restaurant since this screen was drawn. The restaurant always comes from the sign-in: what the
 * screen says can only stop a save, never choose where it goes. Older apps do not say it.
 */
function requireShown(c: Context<StationEnv>, tenantId: string): void {
  const shown = c.req.header(RESTAURANT_HEADER);
  if (shown !== undefined && shown.toLowerCase() !== tenantId.toLowerCase()) {
    throw new AppError('OTHER_RESTAURANT');
  }
}

/** The outlet that an owner on their own browser chose. On a shared device it says nothing. */
export const OUTLET_HEADER = 'X-Outlet';

/** Where somebody works: at the outlet of their device, or wherever the owner chose. */
export const sessionOf = (principal: Principal): TenantSession => ({
  tenantId: principal.tenantId,
  outletId: principal.kind === 'staff' ? principal.device.outletId : principal.outletId,
});

/** Somebody who belongs to one outlet works on its devices only. */
export const worksAt = (
  person: { readonly outletId: string | null },
  device: { readonly outletId: string },
): boolean => person.outletId === null || person.outletId === device.outletId;

/** The outlet of everything that names none. */
export async function firstOutletOf(
  tx: Tx,
  tenantId: string,
  { open = false }: { readonly open?: boolean } = {},
): Promise<string | undefined> {
  const o = data.outlets;
  const [found] = await tx
    .select({ id: o.id })
    .from(o)
    .where(and(eq(o.tenantId, tenantId), open ? isNull(o.closedAt) : undefined))
    .orderBy(asc(o.createdAt), asc(o.id))
    .limit(1);
  return found?.id;
}

const READS = new Set(['GET', 'HEAD']);

const wantsToPrepare = (c: Context<StationEnv>): boolean =>
  c.req.header(PREPARING_HEADER) === '1' ||
  (c.req.method === 'GET' && c.req.query(PREPARING_QUERY) === '1');

const principals = new WeakMap<Request, Principal>();

/** Who is making this request, once `requireStaff` or `resolveTenantSession` has run. */
export function getPrincipal(c: Context<StationEnv>): Principal | undefined {
  return principals.get(c.req.raw);
}

/** For a dock's routes: refuses anyone whose role lacks this right. */
export function requirePermission(permission: Permission): MiddlewareHandler<StationEnv> {
  return async (c, next) => {
    const principal = getPrincipal(c);
    if (principal === undefined) throw new AppError('UNAUTHORIZED');
    if (!can(principal.role, permission)) throw new AppError('FORBIDDEN');
    await next();
  };
}

/** Makes other changes with the same lock name wait until this transaction ends. */
export async function lockTenant(
  tx: Tx,
  tenantId: string,
  what: 'staff' | 'devices',
): Promise<void> {
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtextextended(${`${what}:${tenantId}`}, 0))`,
  );
}

/**
 * Checks the person again inside the transaction that makes the change. Rights read earlier may be
 * gone by now, and a request that waited must not undo the change that took them (L-073).
 * Returns the role they have now. Changes to staff and devices take turns from here on.
 */
export async function confirmActor(
  tx: Tx,
  actor: Principal,
  permission: Permission,
): Promise<WorkingRole> {
  const { tenantId } = actor;
  await lockTenant(tx, tenantId, 'staff');
  // Email owners are not in the staff table; their sign-in was just checked in the other database.
  if (actor.kind === 'owner') return actor.role;
  const s = data.staffSessions;
  const [found] = await tx
    .select({ role: data.staff.role, outletId: data.staff.outletId })
    .from(s)
    .innerJoin(
      data.staff,
      and(eq(data.staff.tenantId, s.tenantId), eq(data.staff.id, s.staffId), data.staff.active),
    )
    .innerJoin(
      data.devices,
      and(
        eq(data.devices.tenantId, s.tenantId),
        eq(data.devices.id, s.deviceId),
        isNull(data.devices.revokedAt),
      ),
    )
    .where(and(eq(s.tenantId, tenantId), eq(s.id, actor.sessionId), isNull(s.endedAt)));
  if (found === undefined) throw new AppError('PIN_REQUIRED');
  const role = roleAt(found);
  if (!can(role, permission)) throw new AppError('FORBIDDEN');
  return role;
}

export type Access = ReturnType<typeof createAccess>;

export function createAccess(options: StaffServiceOptions) {
  const { control: controlDb, data: dataDb } = options.databases;
  const cookieKey = deriveKey(options.secret, 'device-cookie');
  const codeKey = deriveKey(options.secret, 'device-code');
  const pinKey = deriveKey(options.secret, 'staff-pin');
  const now = options.now ?? (() => Date.now());

  async function tenantIsActive(tenantId: string): Promise<boolean> {
    const rows = await controlDb.withTenant({ tenantId }, (tx) =>
      tx
        .select({ status: control.tenants.status })
        .from(control.tenants)
        .where(eq(control.tenants.id, tenantId)),
    );
    return rows[0]?.status === 'active';
  }

  /** This browser's device, or undefined if it was never set up as one. */
  async function findDevice(c: Context<StationEnv>): Promise<ActiveDevice | undefined> {
    const credential = readDeviceCookie(c, cookieKey);
    if (credential === undefined) return undefined;
    const { tenantId, deviceId } = credential;
    const rows = await dataDb.withTenant({ tenantId }, (tx) =>
      tx
        .select()
        .from(data.devices)
        .where(
          and(
            eq(data.devices.tenantId, tenantId),
            eq(data.devices.id, deviceId),
            isNull(data.devices.revokedAt),
          ),
        ),
    );
    const device = rows[0];
    if (device === undefined || !sameHash(device.tokenHash, credential.tokenHash)) {
      // A lost device must not keep an owner's email sign-in either.
      clearDeviceCookies(c);
      await options.auth.endSession(c);
      throw new AppError('DEVICE_REMOVED');
    }
    if (!(await tenantIsActive(tenantId))) throw new AppError('FORBIDDEN');
    return {
      tenantId,
      id: device.id,
      outletId: device.outletId,
      name: device.name,
      billSeries: device.billSeries,
      idleLockMinutes: device.idleLockMinutes,
      kitchenScreen: device.kitchenScreen,
    };
  }

  const knownDevices = rememberBriefly(now);

  /**
   * Which shared device of which restaurant sent this, for counting its requests. It changes nothing and refuses
   * nothing: that is for the route. Only a cookie this server signed reaches the database.
   */
  async function identifyDevice(c: Context<StationEnv>): Promise<string | undefined> {
    const credential = readDeviceCookie(c, cookieKey);
    if (credential === undefined) return undefined;
    const { tenantId, deviceId, tokenHash } = credential;
    return knownDevices(`${tenantId}.${deviceId}.${tokenHash}`, async () => {
      const [device] = await dataDb.withTenant({ tenantId }, (tx) =>
        tx
          .select({ tokenHash: data.devices.tokenHash })
          .from(data.devices)
          .where(
            and(
              eq(data.devices.tenantId, tenantId),
              eq(data.devices.id, deviceId),
              isNull(data.devices.revokedAt),
            ),
          ),
      );
      if (device === undefined || !sameHash(device.tokenHash, tokenHash)) return undefined;
      // A browser chooses its device's id, so it is unique only together with the restaurant's.
      return (await tenantIsActive(tenantId)) ? `${tenantId}.${deviceId}` : undefined;
    });
  }

  async function requireDevice(c: Context<StationEnv>): Promise<ActiveDevice> {
    const device = await findDevice(c);
    if (device === undefined) throw new AppError('DEVICE_REQUIRED');
    return device;
  }

  /**
   * Whether this device may show its board while locked: it is marked as a kitchen screen, it was not
   * removed, and whoever signed in on it last still works here. That sign-in itself has ended and
   * gives no rights. The device's own cookie is what counts.
   */
  async function lockedScreenOf(device: ActiveDevice): Promise<LockedScreen | undefined> {
    return device.kitchenScreen ? lastSignInOf(device) : undefined;
  }

  /** The last sign-in on this device, if that person still works here. It may have ended. */
  async function lastSignInOf(device: ActiveDevice): Promise<LockedScreen | undefined> {
    const { tenantId, id: deviceId, outletId } = device;
    const s = data.staffSessions;
    const [last] = await dataDb.withTenant({ tenantId }, (tx) =>
      tx
        .select({ sessionId: s.id, active: data.staff.active, outletId: data.staff.outletId })
        .from(s)
        .innerJoin(
          data.staff,
          and(eq(data.staff.tenantId, s.tenantId), eq(data.staff.id, s.staffId)),
        )
        .where(and(eq(s.tenantId, tenantId), eq(s.deviceId, deviceId)))
        .orderBy(desc(s.lastSeenAt), desc(s.createdAt))
        .limit(1),
    );
    return last?.active === true && worksAt(last, device)
      ? { tenantId, deviceId, outletId, sessionId: last.sessionId }
      : undefined;
  }

  /**
   * For what a locked kitchen screen may read, and nothing else. It is never a principal, so every
   * route that asks who is signed in still refuses.
   */
  async function requireLockedScreen(c: Context<StationEnv>): Promise<LockedScreen> {
    const screen = await lockedScreenOf(await requireDevice(c));
    if (screen === undefined) throw new AppError('PIN_REQUIRED');
    return screen;
  }

  /**
   * For the one number that a dock tells a locked device, whichever it is. Never a principal either,
   * and refused once whoever used it last has left.
   */
  async function requireLockedDevice(c: Context<StationEnv>): Promise<ActiveDevice> {
    const device = await requireDevice(c);
    if ((await lastSignInOf(device)) === undefined) throw new AppError('PIN_REQUIRED');
    return device;
  }

  /** Checks everything again in one statement, so a lock or removal a moment ago still counts. */
  async function findStaff(
    c: Context<StationEnv>,
    device: ActiveDevice,
    activity: boolean,
  ): Promise<StaffPrincipal | undefined> {
    const credential = readStaffCookie(c);
    if (credential === undefined) return undefined;
    const { tenantId } = device;
    const at = new Date(now());
    const s = data.staffSessions;
    const open = and(
      eq(s.tenantId, tenantId),
      eq(s.id, credential.sessionId),
      eq(s.deviceId, device.id),
      eq(s.tokenHash, credential.tokenHash),
      isNull(s.endedAt),
      eq(data.staff.tenantId, s.tenantId),
      eq(data.staff.id, s.staffId),
      data.staff.active,
      eq(data.devices.tenantId, s.tenantId),
      eq(data.devices.id, s.deviceId),
      isNull(data.devices.revokedAt),
      or(isNull(data.staff.outletId), eq(data.staff.outletId, data.devices.outletId)),
      sql`${s.lastSeenAt} + make_interval(mins => ${data.devices.idleLockMinutes}) > ${at.toISOString()}::timestamptz`,
    );
    const person = {
      id: data.staff.id,
      name: data.staff.name,
      role: data.staff.role,
      outletId: data.staff.outletId,
    };
    const [found] = await dataDb.withTenant({ tenantId }, (tx) =>
      activity
        ? tx
            .update(s)
            .set({ lastSeenAt: at })
            .from(data.staff)
            .innerJoin(data.devices, eq(data.devices.tenantId, data.staff.tenantId))
            .where(open)
            .returning(person)
        : tx
            .select(person)
            .from(s)
            .innerJoin(data.staff, eq(data.staff.id, s.staffId))
            .innerJoin(data.devices, eq(data.devices.id, s.deviceId))
            .where(open),
    );
    if (found === undefined) return undefined;
    return {
      kind: 'staff',
      tenantId,
      role: roleAt(found),
      staffId: found.id,
      name: found.name,
      sessionId: credential.sessionId,
      device,
    };
  }

  /** The owner signed in by email. AnatomLabs admins are refused: their access is separate. */
  async function findEmailOwner(
    c: Context<StationEnv>,
  ): Promise<(AuthSessionInfo & { activeTenantId: string }) | undefined> {
    const session = await options.auth.readSession(c);
    if (session?.accountKind !== 'owner' || session.activeTenantId === null) return undefined;
    return { ...session, activeTenantId: session.activeTenantId };
  }

  /**
   * The owner signed in by email on their own browser. A sign-in that was ever used on a shared
   * device ends here: without its cookie the device would otherwise pass for the owner's own.
   */
  async function findOwnerAway(c: Context<StationEnv>) {
    const owner = await findEmailOwner(c);
    if (owner?.sharedDevice !== true) {
      if (owner !== undefined) requireShown(c, owner.activeTenantId);
      return owner;
    }
    await options.auth.endSession(c);
    return undefined;
  }

  /**
   * The owner of a restaurant that waits. Which one follows from the sign-in alone: the header only
   * chooses between it and the restaurant they work in.
   */
  async function findPreparing(c: Context<StationEnv>): Promise<OwnerPrincipal> {
    const session = await options.auth.readSession(c);
    if (session === null) throw new AppError('UNAUTHORIZED');
    if (session.accountKind !== 'owner' || session.sharedDevice) throw new AppError('FORBIDDEN');
    const waiting = await options.findWaiting?.(session.userId);
    // Answered since: the screen has to look again.
    if (waiting === undefined) throw new AppError('CHANGED_MEANWHILE');
    const { tenantId, dockIds } = waiting;
    requireShown(c, tenantId);
    if (!READS.has(c.req.method)) await options.beforePreparing?.(tenantId);
    return { kind: 'owner', role: 'owner', tenantId, userId: session.userId, preparing: dockIds };
  }

  /** An owner sees all outlets anyway, so what the screen asks for can only leave some out. */
  async function findChosenOutlet(
    c: Context<StationEnv>,
    tenantId: string,
  ): Promise<{ outletId?: string }> {
    const asked = c.req.header(OUTLET_HEADER);
    if (asked === undefined) return {};
    const id = recordId.safeParse(asked);
    const o = data.outlets;
    const [found] = id.success
      ? await dataDb.withTenant({ tenantId }, (tx) =>
          tx
            .select({ id: o.id, closedAt: o.closedAt })
            .from(o)
            .where(and(eq(o.tenantId, tenantId), eq(o.id, id.data))),
        )
      : [];
    if (found === undefined) throw new AppError('NOT_FOUND');
    // What a closed outlet had stays readable, and nothing is added to it.
    if (found.closedAt !== null && !READS.has(c.req.method)) throw new AppError('CONFLICT');
    return { outletId: found.id };
  }

  /**
   * On a shared device only a PIN counts. Otherwise an owner's email sign-in, forgotten on the
   * till, would give everyone the owner's rights once the device locks.
   */
  async function resolvePrincipal(
    c: Context<StationEnv>,
    { activity = c.req.header('x-background') !== '1', preparing = false }: AccessOptions = {},
  ): Promise<Principal> {
    const known = getPrincipal(c);
    if (known !== undefined) return known;
    const device = await findDevice(c);
    if (wantsToPrepare(c)) {
      if (!preparing || device !== undefined) throw new AppError('FORBIDDEN');
      const owner = await findPreparing(c);
      principals.set(c.req.raw, owner);
      return owner;
    }
    let principal: Principal | undefined;
    if (device !== undefined) {
      requireShown(c, device.tenantId);
      principal = await findStaff(c, device, activity);
      if (principal === undefined) throw new AppError('PIN_REQUIRED');
    } else {
      const owner = await findOwnerAway(c);
      if (owner === undefined) throw new AppError('UNAUTHORIZED');
      principal = {
        kind: 'owner',
        tenantId: owner.activeTenantId,
        role: 'owner',
        userId: owner.userId,
        ...(await findChosenOutlet(c, owner.activeTenantId)),
      };
    }
    principals.set(c.req.raw, principal);
    return principal;
  }

  /** Requires someone signed in, with this right if one is named. */
  function requireStaff(
    permission?: Permission,
    access?: AccessOptions,
  ): MiddlewareHandler<StationEnv> {
    return async (c, next) => {
      const principal = await resolvePrincipal(c, access);
      if (permission !== undefined && !can(principal.role, permission)) {
        throw new AppError('FORBIDDEN');
      }
      await next();
    };
  }

  /** The first that is open, or the very first. */
  async function findOwnersOutlet(tenantId: string): Promise<string | undefined> {
    return dataDb.withTenant(
      { tenantId },
      async (tx) =>
        (await firstOutletOf(tx, tenantId, { open: true })) ?? (await firstOutletOf(tx, tenantId)),
    );
  }

  /**
   * For the dock kit: the restaurant of whoever is signed in, and the outlet where they work. An owner
   * who chose none is at the first, unless this is a page about all of them (`acrossOutlets`).
   */
  async function resolveTenantSession(
    c: Context<StationEnv>,
    access?: Pick<AccessOptions, 'preparing'> & { readonly acrossOutlets?: boolean },
  ): Promise<TenantSession> {
    const session = sessionOf(await resolvePrincipal(c, access));
    if (session.outletId !== undefined || access?.acrossOutlets === true) return session;
    return { ...session, outletId: await findOwnersOutlet(session.tenantId) };
  }

  return {
    dataDb,
    auth: options.auth,
    cookieKey,
    codeKey,
    pinKey,
    now,
    tenantIsActive,
    findDevice,
    identifyDevice,
    requireDevice,
    lockedScreenOf,
    requireLockedScreen,
    requireLockedDevice,
    findEmailOwner,
    findOwnerAway,
    resolvePrincipal,
    requireStaff,
    resolveTenantSession,
  };
}
