import { control, type Database, type Tx } from '@flicker/db';
import { AppError, type StationEnv } from '@flicker/station';
import type { AuthService } from '@flicker/station/auth';
import { and, eq, sql } from 'drizzle-orm';
import type { Context, MiddlewareHandler } from 'hono';

const m = control.adminMembers;

export interface Member {
  readonly userId: string;
  readonly name: string;
  readonly level: control.AdminLevel;
  readonly mayApprove: boolean;
  readonly mayChangePrices: boolean;
  readonly trialDaysMax: number;
  readonly mayRecordPayments: boolean;
}

/** What a route may ask for. `any` is everyone on the team. */
export type Need = 'any' | 'approve' | 'payments' | 'superadmin';

/** The panel reaches every restaurant, so a sign-in for it ends the same day. */
const SIGN_IN_HOURS = 12;

function assertMay(member: Member, need: Need): void {
  if (member.level === 'superadmin' || need === 'any') return;
  if (need === 'approve' && member.mayApprove) return;
  if (need === 'payments' && member.mayRecordPayments) return;
  throw new AppError('FORBIDDEN');
}

export interface Change {
  /** A code such as `request.approved`. */
  readonly action: string;
  readonly restaurantId?: string;
  /** Ids, codes and numbers. */
  readonly details?: Record<string, unknown>;
  /** A reason someone typed. */
  readonly note?: string;
  /** Runs once everything is saved. */
  readonly after?: () => void | Promise<void>;
}

export type AdminAccess = ReturnType<typeof createAdminAccess>;

export interface AdminAccessOptions {
  /** `flicker_admin` on the control database. */
  readonly adminDb: Database;
  readonly auth: Pick<AuthService, 'readSession'>;
  readonly now: () => number;
}

/**
 * Who on the team is asking, and what they may do. For one more page of the panel, pass its need to
 * `read` or `change`: both check the person inside the transaction, and `change` adds the entry in
 * the history.
 */
export function createAdminAccess({ adminDb, auth, now }: AdminAccessOptions) {
  const users = new WeakMap<Request, { userId: string; signedInAt: Date }>();

  /** In front of every admin route: an admin's own sign-in, both steps done, today. */
  const signedIn: MiddlewareHandler<StationEnv> = async (c, next) => {
    const session = await auth.readSession(c);
    if (session === null) throw new AppError('UNAUTHORIZED');
    if (session.accountKind !== 'admin' || !session.twoFactorEnabled) {
      throw new AppError('FORBIDDEN');
    }
    if (now() - session.createdAt.getTime() > SIGN_IN_HOURS * 60 * 60_000) {
      throw new AppError('UNAUTHORIZED');
    }
    // A till is used by many people.
    if (session.sharedDevice === true) throw new AppError('FORBIDDEN');
    users.set(c.req.raw, { userId: session.userId, signedInAt: session.createdAt });
    await next();
  };

  function signInOf(c: Context<StationEnv>): { userId: string; signedInAt: Date } {
    const found = users.get(c.req.raw);
    if (found === undefined) throw new AppError('UNAUTHORIZED');
    return found;
  }

  async function load(
    tx: Tx,
    { userId, signedInAt }: { userId: string; signedInAt: Date },
    need: Need,
    lock: boolean,
  ): Promise<Member> {
    const query = tx
      .select({
        userId: m.userId,
        level: m.level,
        mayApprove: m.mayApprove,
        mayChangePrices: m.mayChangePrices,
        trialDaysMax: m.trialDaysMax,
        mayRecordPayments: m.mayRecordPayments,
        signedOutAt: m.signedOutAt,
      })
      .from(m)
      .where(and(eq(m.userId, userId), eq(m.active, true)));
    // Locked for a change, so that a right taken away at this moment counts.
    const [found] = lock ? await query.for('share') : await query;
    if (found === undefined) throw new AppError('FORBIDDEN');
    const { signedOutAt, ...rights } = found;
    // Taken off and put back: what was signed in before does not come back with them.
    if (signedOutAt !== null && signedInAt <= signedOutAt) throw new AppError('UNAUTHORIZED');
    const [user] = await tx
      .select({ name: control.authUsers.name })
      .from(control.authUsers)
      .where(eq(control.authUsers.id, userId));
    const member = { ...rights, name: user?.name ?? '' };
    assertMay(member, need);
    return member;
  }

  /** Looks something up. The database shows only what this person may see. */
  async function read<T>(
    c: Context<StationEnv>,
    need: Need,
    work: (tx: Tx, member: Member) => Promise<T>,
  ): Promise<T> {
    const signIn = signInOf(c);
    return adminDb.withUser({ userId: signIn.userId }, async (tx) =>
      work(tx, await load(tx, signIn, need, false)),
    );
  }

  /**
   * Changes something and adds the entry in the history, both or neither. The entry has the
   * request's own id, so a request sent twice changes nothing the second time. The
   * same id for something else is refused, and not answered as if it were done.
   */
  async function change(
    c: Context<StationEnv>,
    need: Need,
    /** Answers nothing when what was asked for is already there. */
    work: (tx: Tx, member: Member, changeId: string) => Promise<Change | undefined>,
    /** Verifies a replayed X-Record-Id still carries the same request payload. */
    onReplay?: (tx: Tx, changeId: string) => Promise<void>,
  ): Promise<Response> {
    const signIn = signInOf(c);
    const { userId } = signIn;
    const changeId = c.get('recordId');
    if (changeId === undefined) throw new AppError('RECORD_ID_REQUIRED');
    const log = control.adminLog;
    const done = await adminDb.withUser({ userId }, async (tx): Promise<Change | undefined> => {
      if (need === 'superadmin') {
        // One at a time, or two superadmins could remove each other. The rule in the database that
        // keeps the last one takes the same lock.
        await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended('admin team', 0))`);
      }
      const member = await load(tx, signIn, need, true);
      const [earlier] = await tx
        .select({ path: log.path })
        .from(log)
        .where(and(eq(log.id, changeId), eq(log.userId, userId)));
      if (earlier !== undefined) {
        if (earlier.path !== c.req.path) throw new AppError('CONFLICT');
        if (onReplay !== undefined) await onReplay(tx, changeId);
        return undefined;
      }
      const made = await work(tx, member, changeId);
      if (made === undefined) return undefined;
      await tx.insert(log).values({
        id: changeId,
        userId,
        restaurantId: made.restaurantId ?? null,
        action: made.action,
        path: c.req.path,
        details: made.details ?? {},
        note: made.note ?? null,
      });
      return made;
    });
    if (done === undefined) c.header('X-Idempotent-Replay', 'true');
    await done?.after?.();
    return c.json({ ok: true });
  }

  return { signedIn, read, change };
}
