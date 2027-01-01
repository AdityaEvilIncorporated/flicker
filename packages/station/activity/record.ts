import { data, type Tx } from '@flicker/db';
import type { Principal } from '../staff/access';

/** Someone who runs Flicker, acting on a restaurant from the admin side. */
export interface PlatformActor {
  readonly kind: 'platform';
  readonly tenantId: string;
}

export interface Activity {
  /** `what.happened`, such as `staff.changed`. A dock starts with its own word, such as `bills.void`. */
  readonly action: `${string}.${string}`;
  readonly recordId?: string;
  /** From `useApproval`: the manager whose PIN allowed this. */
  readonly approvedBy?: string;
  readonly amountPaise?: number;
  /**
   * What changed, as ids, fixed codes and numbers. Never pass on anything a person typed (L-039):
   * an entry can never be removed. The check here catches the common slips, not every one.
   */
  readonly details?: data.ActivityDetails;
}

const KEY_RE = /^[a-z][A-Za-z]{0,39}$/;
/** A code such as `bills.void`, a record's id, a bill series, or a day. Names and phone numbers are none. */
const VALUE_RES = [
  /^[a-z][a-z0-9_.:-]{0,59}$/,
  /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i,
  /^[A-Z]{1,3}$/,
  /^\d{4}-\d{2}-\d{2}$/,
];

function assertCodesOnly(details: data.ActivityDetails): void {
  for (const [key, value] of Object.entries(details)) {
    if (!KEY_RE.test(key)) throw new Error('Activity details have a field with a bad name');
    for (const part of Array.isArray(value) ? value : [value]) {
      // The message names the field, never the value.
      if (typeof part === 'string' && !VALUE_RES.some((re) => re.test(part))) {
        throw new Error(`Activity details may hold only ids and codes: ${key}`);
      }
    }
  }
}

/**
 * Adds one entry to the activity log. Call it inside the transaction that makes the change, so
 * that neither is ever saved without the other.
 */
export async function recordActivity(
  tx: Tx,
  actor: Principal | PlatformActor,
  activity: Activity,
): Promise<void> {
  const details = activity.details ?? {};
  assertCodesOnly(details);
  await tx.insert(data.activityLog).values({
    tenantId: actor.tenantId,
    actorKind: actor.kind,
    ...(actor.kind === 'staff' ? { staffId: actor.staffId,
          deviceId: actor.device.id,
          outletId: actor.device.outletId,
        } : {}),
    ...(actor.kind === 'owner' ? { userId: actor.userId } : {}),
    approvedBy: activity.approvedBy ?? null,
    action: activity.action,
    recordId: activity.recordId ?? null,
    amountPaise: activity.amountPaise ?? null,
    details,
  });
}
