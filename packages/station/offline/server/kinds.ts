import type { TenantSession, Tx } from '@flicker/db';
import type { z } from 'zod';
import type { Activity } from '../../activity/record';
import type { CallDock } from '../../events/consumer';
import type { StaffPrincipal } from '../../staff/access';
import { can, type ApprovalAction, type Permission, type WorkingRole } from '../../staff/roles';

export const KIND_RE = /^[a-z][a-z0-9-]*(\.[a-z][a-z0-9_-]*){1,3}$/;
/** The activity log takes codes of this length at most. */
export const MAX_KIND_LENGTH = 60;
const REASON_RE = /^[a-z][a-z0-9_]{0,59}$/;

export interface SyncContext {
  /** Work only through this. The work and the mark "arrived" are saved together, or not at all. */
  readonly tx: Tx;
  readonly session: TenantSession;
  /** `id` is the record's own id, made on the device. Use it as the row's id and as `changeId`. */
  readonly record: { readonly id: string; readonly madeAt: Date; readonly deviceId: string };
  readonly staffId: string;
  /** The manager whose PIN allowed it, on the device or later when accepting a held record. */
  readonly approvedBy?: string;
  /** A manager saw the conflict and accepted the record: do not hold it for that again. */
  readonly accepted: boolean;
  /** The docks this restaurant can use. One that became read-only later counts as on. */
  readonly docks: Readonly<Record<string, boolean>>;
  /**
   * Who allows this in the record: the person who made it if they may alone, else the manager whose
   * PIN came with it or who accepted it. Undefined: nobody, so throw `SyncHold('approval_missing')`,
   * which a copy of the record with a PIN settles. For what depends on more than the record itself.
   * Otherwise use `approval` of the kind.
   */
  readonly allowedBy: (action: ApprovalAction) => Promise<string | undefined>;
  /**
   * False when the record was made while this dock was read-only. A kind that `finishes` then
   * changes only what is here already and begins nothing, such as a ticket.
   */
  readonly mayBegin: boolean;
  /** Since when, if `mayBegin` is false: to finish what is older. Null otherwise. */
  readonly readOnlySince?: Date | null;
  /**
   * Since when our team has turned off ordering in the app (T-083), or null. Hold what a diner
   * ordered after it, also when a manager accepts it. What staff order themselves is not stopped.
   */
  readonly orderingStoppedAt?: Date | null;
  /** Adds to the activity log, in the name of the person and device that made the record. */
  readonly log: (activity: Omit<Activity, 'approvedBy'>) => Promise<void>;
  /**
   * Asks another dock, for the person who made the record. What it changes is saved with the record
   * or not at all. Use `record.id` as the `changeId`, as the route does that works with internet.
   * Await one call before the next: two at once are refused, and the record is held as `failed`.
   */
  readonly callDock: CallDock;
}

/** For whom a record asks other docks. The base sets it from what it checked. */
export interface SyncCaller {
  /**
   * Who made the record, on which device, with the role they have now. If they have left, have
   * another PIN by now or the device was removed, it has the accepting manager's role instead.
   */
  readonly maker: StaffPrincipal;
  /** The manager who accepted it after it was held. Their rights count too. */
  readonly acceptedBy?: StaffPrincipal;
  /** When the record was made. A dock that became read-only later still counts as on for it. */
  readonly madeAt: Date;
}

/** Connects a dock's record to the other docks, in the transaction that saves it. */
export type CallsFor = (
  dockId: string,
  session: TenantSession,
  tx: Tx,
  caller: SyncCaller,
) => CallDock;

/** Whether a dock takes records now. Read-only, it takes those made until `readOnlySince`. */
export type DockUse = boolean | { readonly readOnlySince: Date };
export type DockUses = Readonly<Record<string, DockUse>>;

export interface SyncKind<T = unknown> {
  readonly kind: string;
  /** Left out for the base's own records. Otherwise `kind` starts with it, and it must be on. */
  readonly dockId?: string;
  /**
   * What the person who made the record must be allowed to do, checked again on arrival. Of a list,
   * any one is enough. `any_role` is for what everyone on the staff may do.
   */
  readonly permission: Permission | readonly Permission[] | 'any_role';
  /**
   * It only brings something open to its end, such as a payment. Then it is also taken when it was
   * made after the dock became read-only.
   */
  readonly finishes?: boolean;
  /** Who else sees it while it is held or to be checked, because it is about their work too. */
  readonly seenBy?: Permission | readonly Permission[];
  /** A strict object without a restaurant field. */
  readonly body: z.ZodType<T>;
  /** What a manager must approve in this record, if anything. */
  readonly approval?: (body: T) => ApprovalAction | undefined;
  /**
   * Adds new rows. Never changes or replaces what is there: two devices may both be right.
   * Return `{ review: 'a_code' }` when it is saved but staff should look, such as one table paid twice.
   * Throw `SyncHold` when it must not be applied before a manager decides.
   */
  readonly save: (
    context: SyncContext,
    body: T,
  ) => Promise<{ readonly review: string } | undefined>;
}

export const mayAny = (role: WorkingRole, permission: SyncKind['permission'] = []): boolean =>
  permission === 'any_role' || [permission].flat().some((p) => can(role, p));

/** Keeps the record on the server, unapplied, and shows it to staff with this reason. */
export class SyncHold extends Error {
  readonly reason: string;
  constructor(reason: string) {
    super('Held for a manager');
    this.name = 'SyncHold';
    this.reason = checkReason(reason);
  }
}

/** Reasons are codes that screens translate. They never hold what a person typed (L-039). */
export function checkReason(reason: string): string {
  if (!REASON_RE.test(reason)) throw new Error('A reason must be a short code');
  return reason;
}

export function defineSyncKind<T>(kind: SyncKind<T>): SyncKind {
  if (!KIND_RE.test(kind.kind) || kind.kind.length > MAX_KIND_LENGTH) {
    throw new Error(`Invalid record kind: ${kind.kind}`);
  }
  if (kind.dockId !== undefined && !kind.kind.startsWith(`${kind.dockId}.`)) {
    throw new Error(`Record kind ${kind.kind} must start with ${kind.dockId}.`);
  }
  return kind as SyncKind;
}
