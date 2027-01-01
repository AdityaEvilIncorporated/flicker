import { createHash } from 'node:crypto';
import { data, type Database, type TenantSession, type Tx } from '@flicker/db';
import { and, eq, sql } from 'drizzle-orm';
import { recordActivity } from '../../activity/record';
import type { CallDock } from '../../events/consumer';
import { AppError, extractPgCode } from '../../src/errors';
import { confirmActor, type StaffPrincipal } from '../../staff/access';
import { can, roleAt, type ApprovalAction, type Permission } from '../../staff/roles';
import type { StoredStatus, SyncRecord, SyncResult } from '../wire';
import {
  checkReason,
  mayAny,
  SyncHold,
  type CallsFor,
  type DockUse,
  type DockUses,
  type SyncCaller,
  type SyncContext,
  type SyncKind,
} from './kinds';
import type { PassClaims, Passes } from './pass';

/** Who may cancel a bill may also decide about records that did not fit. */
export const DECIDE_PERMISSION: Permission = 'bills.void';
export const DECISIONS = ['accept', 'dismiss', 'seen'] as const;
export type Decision = (typeof DECISIONS)[number];
const LOGGED_AS = {
  accept: 'sync.accepted',
  dismiss: 'sync.dismissed',
  seen: 'sync.seen',
} as const satisfies Record<Decision, string>;

const CLOCK_SLACK_MS = 10 * 60_000;
const QUERY_TIMEOUT_MS = 5_000;
/** How often a record that is too slow for the database is tried before a manager gets it. */
const MAX_SLOW_TRIES = 3;
/** More than this many slow records at once: forget the counts and start again. */
const MAX_SLOW_RECORDS = 1_000;

export interface ReceiveOptions {
  readonly dataDb: Database;
  readonly passes: Passes;
  readonly kinds: ReadonlyMap<string, SyncKind>;
  readonly callsFor?: CallsFor;
  readonly orderingStoppedAt?: (session: TenantSession) => Date | null;
  readonly dockStates: (session: TenantSession) => Promise<DockUses>;
  readonly now: () => number;
}
type Outcome = { readonly status: StoredStatus; readonly reason: string | null };

/** Who allows an action in one record. Undefined: nobody. */
type Allows = (tx: Tx, action: ApprovalAction) => Promise<string | undefined>;

const t = data.syncRecords;
const held = (reason: string): Outcome => ({ status: 'held', reason });

const noDocks: CallDock = () => {
  throw new Error('No docks to call here');
};

/** Records made while the dock still worked are never refused for arriving late. */
const madeInTime = (use: DockUse | undefined, madeAt: Date): boolean =>
  typeof use === 'object' ? madeAt.getTime() < use.readOnlySince.getTime() : use === true;
const takes = (use: DockUse | undefined, kind: SyncKind, madeAt: Date): boolean =>
  madeInTime(use, madeAt) || (typeof use === 'object' && kind.finishes === true);

/** Belongs to no sign-in, so whatever needs one that is open refuses. It may be long over. */
const NO_SIGN_IN = '00000000-0000-0000-0000-000000000000';

/** Who made a record, as other docks and the activity log know people. */
const makerOf = (
  person: typeof data.staff.$inferSelect,
  {
    id,
    outletId,
    name,
    billSeries,
    idleLockMinutes,
    kitchenScreen,
  }: typeof data.devices.$inferSelect,
): StaffPrincipal => ({
  kind: 'staff',
  tenantId: person.tenantId,
  role: roleAt(person),
  staffId: person.id,
  name: person.name,
  sessionId: NO_SIGN_IN,
  device: {
    tenantId: person.tenantId,
    id,
    outletId,
    name,
    billSeries,
    idleLockMinutes,
    kitchenScreen,
  },
});

/** What the driver says when the connection is gone: it has no SQLSTATE then. */
const LOST_CODES =
  /^(ECONN(RESET|REFUSED|ABORTED)|EPIPE|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|E(HOST|NET)UNREACH)$/;
const LOST_MESSAGES =
  /^(Connection terminated|Client (has encountered a connection error|was closed)|timeout expired|timeout exceeded when trying to connect|Query read timeout)/;

function isLostConnection(err: unknown): boolean {
  let current = err;
  for (let depth = 0; depth < 4 && current instanceof Error; depth++) {
    const { code } = current as { code?: unknown };
    if (typeof code === 'string' && LOST_CODES.test(code)) return true;
    if (LOST_MESSAGES.test(current.message)) return true;
    current = current.cause;
  }
  return false;
}

/** The database is busy or away, so the same record may well work later. */
export function isPassing(err: unknown): boolean {
  const code = extractPgCode(err);
  if (code === undefined) return isLostConnection(err);
  return /^(08|40|53|57P)/.test(code) || code === '55P03';
}

/** Stopped for taking too long: a busy moment, or a record that will always be too slow. */
const isTooSlow = (err: unknown) => extractPgCode(err) === '57014';

/**
 * A second device may bring what the first copy lacked: the manager's PIN, or the record that this
 * one belongs to, which came just before it. Then nobody has to decide by hand.
 */
const MAY_BE_SETTLED_BY_A_COPY: readonly (string | null)[] = ['approval_missing', 'missing_record'];

/**
 * Nothing shows any more that the named person made it: their PIN was changed, perhaps because
 * someone else knew it. If a manager accepts, it brings the manager's role and not that person's.
 */
const MAKER_IN_DOUBT: readonly (string | null)[] = ['pin_changed', 'person_left', 'device_removed'];

/** Two people may accept one diner's code. That is the same record if it says the same. */
const fingerprint = (r: SyncRecord) =>
  createHash('sha256')
    .update(JSON.stringify([r.kind, r.fromRequest === true ? 'request' : r.madeAt, r.body]))
    .digest('hex');

export function createReceiver({
  dataDb,
  passes,
  kinds,
  callsFor,
  orderingStoppedAt = () => null,
  dockStates,
  now,
}: ReceiveOptions) {
  /** Tries of records that were too slow. In memory: after a restart they get their tries again. */
  const slowTries = new Map<string, number>();

  function mayTryAgain(key: string): boolean {
    const tries = (slowTries.get(key) ?? 0) + 1;
    slowTries.delete(key);
    if (tries >= MAX_SLOW_TRIES) return false;
    if (slowTries.size >= MAX_SLOW_RECORDS) slowTries.clear();
    slowTries.set(key, tries);
    return true;
  }

  /** An active person with an unchanged PIN, held until the transaction ends (L-073). */
  async function findPerson(tx: Tx, claims: PassClaims) {
    const [person] = await tx
      .select()
      .from(data.staff)
      .where(and(eq(data.staff.tenantId, claims.tenantId), eq(data.staff.id, claims.staffId)))
      .for('share');
    if (person?.active !== true) return { problem: 'person_left' };
    if (passes.pinMark(person.id, person.pinHash) !== claims.pinMark) {
      return { problem: 'pin_changed' };
    }
    const [device] = await tx
      .select()
      .from(data.devices)
      .where(and(eq(data.devices.tenantId, claims.tenantId), eq(data.devices.id, claims.deviceId)))
      .for('share');
    if (device === undefined || device.revokedAt !== null) return { problem: 'device_removed' };
    return { person, device };
  }

  /** Runs the dock's work in a savepoint, so that a failure undoes the work and keeps the record. */
  async function apply(
    kind: SyncKind,
    body: unknown,
    context: Omit<
      SyncContext,
      | 'log'
      | 'callDock'
      | 'staffId'
      | 'docks'
      | 'allowedBy'
      | 'mayBegin'
      | 'readOnlySince'
      | 'orderingStoppedAt'
    >,
    caller: SyncCaller,
    docks: DockUses,
    allows: Allows,
    approval?: ApprovalAction,
  ): Promise<Outcome> {
    if (kind.dockId !== undefined && !takes(docks[kind.dockId], kind, context.record.madeAt)) {
      return held(typeof docks[kind.dockId] === 'object' ? 'read_only' : 'dock_off');
    }
    try {
      const result = await context.tx.transaction(async (tx) => {
        await tx.execute(
          sql`SELECT set_config('statement_timeout', ${String(QUERY_TIMEOUT_MS)}, true)`,
        );
        const { session, record, accepted } = context;
        let { approvedBy } = context;
        const { maker } = caller;
        const log: SyncContext['log'] = (activity) =>
          recordActivity(tx, maker, {
            ...activity,
            ...(approvedBy !== undefined ? { approvedBy } : {}),
          });
        // Routes that need the internet use POST /api/approvals, which writes this itself.
        const logApproval = (action: ApprovalAction) =>
          log({
            action: 'staff.approval_given',
            recordId: record.id,
            details: { for: action, synced: true },
          });
        if (approval !== undefined) await logApproval(approval);
        const allowedBy: SyncContext['allowedBy'] = async (action) => {
          const who = await allows(tx, action);
          if (who !== undefined && who !== maker.staffId && !accepted) {
            approvedBy = who;
            await logApproval(action);
          }
          return who;
        };
        const callDock =
          kind.dockId !== undefined && callsFor !== undefined
            ? callsFor(kind.dockId, session, tx, caller)
            : noDocks;
        const use = kind.dockId === undefined ? true : docks[kind.dockId];
        const mayBegin = madeInTime(use, record.madeAt);
        const answer = await kind.save(
          {
            ...context,
            mayBegin,
            readOnlySince: !mayBegin && typeof use === 'object' ? use.readOnlySince : null,
            staffId: maker.staffId,
            orderingStoppedAt: orderingStoppedAt(session),
            tx,
            log,
            callDock,
            docks: Object.fromEntries(
              Object.entries(docks).map(([id, use]) => [id, madeInTime(use, record.madeAt)]),
            ),
            allowedBy,
          },
          body,
        );
        return answer ? checkReason(answer.review) : undefined;
      });
      return result === undefined
        ? { status: 'saved', reason: null }
        : { status: 'review', reason: result };
    } catch (err) {
      if (err instanceof SyncHold) return held(err.reason);
      if (isPassing(err) || (isTooSlow(err) && !context.accepted)) throw err;
      return held(extractPgCode(err) === '23503' ? 'missing_record' : 'failed');
    }
  }

  /**
   * For a held record that a manager accepts. Its maker may have left, or have another role by now:
   * the manager answers for it. A record that nobody can be shown to have made is the manager's.
   */
  async function callerOf(
    tx: Tx,
    row: Pick<typeof t.$inferSelect, 'tenantId' | 'staffId' | 'deviceId' | 'reason' | 'madeAt'>,
    acceptedBy: StaffPrincipal,
  ): Promise<SyncCaller> {
    const [person] = await tx
      .select()
      .from(data.staff)
      .where(
        and(
          eq(data.staff.tenantId, row.tenantId),
          eq(data.staff.id, row.staffId ?? acceptedBy.staffId),
        ),
      );
    const [device] = await tx
      .select()
      .from(data.devices)
      .where(and(eq(data.devices.tenantId, row.tenantId), eq(data.devices.id, row.deviceId)));
    // The database keeps both for as long as the record.
    if (person === undefined || device === undefined) throw new Error('The maker is missing');
    const maker = makerOf(person, device);
    return {
      // A deactivated maker's old role must never grant rights on manager accept.
      maker:
        person.active && !MAKER_IN_DOUBT.includes(row.reason)
          ? maker
          : { ...maker, role: acceptedBy.role },
      acceptedBy,
      madeAt: row.madeAt,
    };
  }

  function parseBody(kind: SyncKind, text: string): { body: unknown } | undefined {
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      return undefined;
    }
    const parsed = kind.body.safeParse(json);
    return parsed.success ? { body: parsed.data } : undefined;
  }

  async function check(
    tx: Tx,
    session: TenantSession,
    senderId: string,
    record: SyncRecord,
    claims: PassClaims | undefined,
    docks: DockUses,
  ): Promise<Outcome> {
    if (claims === undefined) return held('person_unknown');
    const madeAt = Date.parse(record.madeAt);
    if (
      madeAt < claims.issuedAt - CLOCK_SLACK_MS ||
      madeAt > claims.expiresAt ||
      madeAt > now() + CLOCK_SLACK_MS
    ) {
      return held('wrong_time');
    }
    const { person, device, problem } = await findPerson(tx, claims);
    if (person === undefined) return held(problem);

    const kind = kinds.get(record.kind);
    if (kind === undefined) return held('kind_unknown');
    if (!mayAny(roleAt(person), kind.permission)) return held('not_allowed');
    const parsed = parseBody(kind, record.body);
    if (parsed === undefined) return held('invalid');

    /** The person themselves, or the manager whose PIN came with the record. */
    const allows: Allows = async (inner, wanted) => {
      if (can(roleAt(person), wanted)) return person.id;
      const approval =
        record.approvalPass !== undefined ? passes.read(record.approvalPass) : undefined;
      // Later than the record when the PIN was entered on the device that took it in by QR.
      const approvedAt = record.approvedAt !== undefined ? Date.parse(record.approvedAt) : madeAt;
      if (
        approval?.tenantId !== session.tenantId ||
        // Given where the record was made, or on the device that sends it now.
        (approval.deviceId !== claims.deviceId && approval.deviceId !== senderId) ||
        (approval.approves !== undefined &&
          (approval.approves.action !== wanted || approval.approves.recordId !== record.id)) ||
        approvedAt < madeAt - CLOCK_SLACK_MS ||
        approvedAt > now() + CLOCK_SLACK_MS ||
        approvedAt < approval.issuedAt - CLOCK_SLACK_MS ||
        approvedAt > approval.expiresAt
      ) {
        return undefined;
      }
      const approver = (await findPerson(inner, approval)).person;
      return approver !== undefined && can(roleAt(approver), wanted) ? approver.id : undefined;
    };
    const action = kind.approval?.(parsed.body);
    const approvedBy = action !== undefined ? await allows(tx, action) : undefined;
    if (action !== undefined && approvedBy === undefined) return held('approval_missing');
    return apply(
      kind,
      parsed.body,
      {
        tx,
        session,
        record: { id: record.id, madeAt: new Date(madeAt), deviceId: claims.deviceId },
        ...(approvedBy !== undefined ? { approvedBy } : {}),
        accepted: false,
      },
      { maker: makerOf(person, device), madeAt: new Date(madeAt) },
      docks,
      allows,
      approvedBy !== undefined && approvedBy !== person.id ? action : undefined,
    );
  }

  async function store(
    session: TenantSession,
    deviceId: string,
    record: SyncRecord,
    claims: PassClaims | undefined,
    decide: (tx: Tx) => Promise<Outcome>,
  ): Promise<SyncResult> {
    const { tenantId } = session;
    const isRecord = and(eq(t.tenantId, tenantId), eq(t.id, record.id));
    const hash = fingerprint(record);
    return dataDb.withTenant(session, async (tx) => {
      // The key makes two copies sent at once take turns, so the second one finds the first.
      const added = await tx
        .insert(t)
        .values({
          tenantId,
          id: record.id,
          kind: record.kind,
          deviceId: claims?.deviceId ?? deviceId,
          staffId: claims?.staffId ?? null,
          madeAt: new Date(record.madeAt),
          receivedAt: new Date(now()),
          status: 'held',
          reason: 'failed',
          fingerprint: hash,
          body: record.body,
        })
        .onConflictDoNothing()
        .returning({ id: t.id });
      if (added.length === 0) {
        const [earlier] = await tx.select().from(t).where(isRecord);
        if (earlier?.fingerprint !== hash) {
          // The device keeps it and shows it, so that staff see that the two are different.
          const reason = record.fromRequest === true ? { reason: 'accepted_differently' } : {};
          return { id: record.id, status: 'refused', ...reason };
        }
        if (!isUnsettled(earlier)) return answer(record.id, earlier);
        // Again under the lock: a manager may be deciding about it right now (L-073).
        const [latest = earlier] = await tx.select().from(t).where(isRecord).for('update');
        if (
          !isUnsettled(latest) ||
          latest.staffId !== claims?.staffId ||
          latest.deviceId !== claims.deviceId
        ) {
          return answer(record.id, latest);
        }
        const outcome = await decide(tx);
        if (outcome.status === 'held') return answer(record.id, latest);
        await tx.update(t).set(finish(outcome)).where(isRecord);
        return answer(record.id, outcome);
      }
      const outcome = await decide(tx);
      await tx.update(t).set(finish(outcome)).where(isRecord);
      return answer(record.id, outcome);
    });
  }

  /** What a device made belongs to its outlet, also when another device brings it. */
  async function madeAtOutlet(
    session: TenantSession,
    senderId: string,
    claims: PassClaims | undefined,
  ): Promise<TenantSession> {
    if (claims === undefined || claims.deviceId === senderId) return session;
    const { tenantId } = session;
    const d = data.devices;
    const [maker] = await dataDb.withTenant({ tenantId }, (tx) =>
      tx
        .select({ outletId: d.outletId })
        .from(d)
        .where(and(eq(d.tenantId, tenantId), eq(d.id, claims.deviceId))),
    );
    if (maker === undefined || maker.outletId === (session.outletId ?? null)) return session;
    return { ...session, outletId: maker.outletId };
  }

  const isUnsettled = (row: { status: StoredStatus; reason: string | null }) =>
    row.status === 'held' && MAY_BE_SETTLED_BY_A_COPY.includes(row.reason);
  const finish = (outcome: Outcome) => ({
    ...outcome,
    ...(outcome.status === 'saved' ? { body: null } : {}),
  });

  const answer = (id: string, { status, reason }: Outcome): SyncResult => ({
    id,
    status,
    ...(reason !== null ? { reason } : {}),
  });

  return {
    /**
     * Takes in one record from a device. Whatever is wrong with it, the server keeps it. Only when
     * the database is the problem does the device keep it, and send it again: `retry`.
     */
    async receive(
      session: TenantSession,
      deviceId: string,
      sent: SyncRecord,
      docks: DockUses,
    ): Promise<SyncResult> {
      const record = { ...sent, id: sent.id.toLowerCase() };
      const read = passes.readFor(record);
      if (read !== undefined && read.tenantId !== session.tenantId) {
        return { id: sent.id, status: 'refused' };
      }
      // A manager who approved one thing did not sign in to make records.
      const claims = read?.approves === undefined ? read : undefined;
      const place = await madeAtOutlet(session, deviceId, claims);
      // The calls to other docks go by the switches that were read for this very session.
      const uses = place === session ? docks : await dockStates(place);
      const run = (decide: (tx: Tx) => Promise<Outcome>) =>
        store(place, deviceId, record, claims, decide);
      const key = `${session.tenantId}/${record.id}`;
      try {
        const result = await run((tx) => check(tx, place, deviceId, record, claims, uses));
        slowTries.delete(key);
        return { ...result, id: sent.id };
      } catch (err) {
        if (isPassing(err) || (isTooSlow(err) && mayTryAgain(key))) {
          return { id: sent.id, status: 'retry' };
        }
        // Such as a check that only runs at the very end. Keep the record without its work.
        return { ...(await run(async () => held('failed'))), id: sent.id };
      }
    },

    /** A manager decides. Deciding twice changes nothing. */
    async decide(
      session: TenantSession,
      actor: StaffPrincipal,
      id: string,
      decision: Decision,
      docks: DockUses,
    ): Promise<SyncResult> {
      const isRecord = and(eq(t.tenantId, actor.tenantId), eq(t.id, id));
      return dataDb.withTenant(session, async (tx) => {
        const role = await confirmActor(tx, actor, DECIDE_PERMISSION);
        const [row] = await tx.select().from(t).where(isRecord).for('update');
        if (row === undefined) throw new AppError('NOT_FOUND');
        if (row.status !== (decision === 'seen' ? 'review' : 'held')) return answer(id, row);

        let outcome: Outcome;
        if (decision === 'accept') {
          const kind = kinds.get(row.kind);
          const parsed = kind && row.body !== null ? parseBody(kind, row.body) : undefined;
          if (kind === undefined) outcome = held('kind_unknown');
          else if (parsed === undefined) outcome = held('invalid');
          else {
            const context = {
              tx,
              session,
              record: { id, madeAt: row.madeAt, deviceId: row.deviceId },
              approvedBy: actor.staffId,
              accepted: true,
            };
            const caller = await callerOf(tx, row, { ...actor, role });
            const allows: Allows = async (_tx, action) =>
              can(role, action) ? actor.staffId : undefined;
            outcome = await apply(kind, parsed.body, context, caller, docks, allows);
          }
        } else {
          outcome = {
            status: decision === 'dismiss' ? 'dismissed' : 'saved',
            reason: row.reason,
          };
        }
        const decided = outcome.status !== 'held';
        if (decided) {
          await recordActivity(tx, actor, {
            action: LOGGED_AS[decision],
            recordId: id,
            details: {
              ...(kinds.has(row.kind) ? { kind: row.kind } : {}),
              ...(row.reason !== null ? { reason: row.reason } : {}),
            },
          });
        }
        await tx
          .update(t)
          .set({
            ...outcome,
            // Still held for something else: the doubt about its maker must not be forgotten.
            ...(!decided && MAKER_IN_DOUBT.includes(row.reason) ? { reason: row.reason } : {}),
            ...(outcome.status === 'saved' ? { body: null } : {}),
            ...(decided ? { decidedBy: actor.staffId, decidedAt: new Date(now()) } : {}),
          })
          .where(isRecord);
        return answer(id, outcome);
      });
    },
  };
}
