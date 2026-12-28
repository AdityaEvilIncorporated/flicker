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
  /** What changed, as ids, codes and numbers. Anything a person typed is refused (L-039). */
  readonly details?: data.ActivityDetails;
}

const CODE_RE = /^[A-Za-z0-9_.:-]{1,60}$/;

function assertCodesOnly(details: data.ActivityDetails): void {
  for (const [key, value] of Object.entries(details)) {
    for (const part of [key, ...(Array.isArray(value) ? value : [value])]) {
      // The message names the field, never the value.
      if (typeof part === 'string' && !CODE_RE.test(part)) {
        throw new Error(`Activity details may hold only ids and codes: ${key.slice(0, 40)}`);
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
    ...(actor.kind === 'staff' ? { staffId: actor.staffId, deviceId: actor.device.id } : {}),
    ...(actor.kind === 'owner' ? { userId: actor.userId } : {}),
    approvedBy: activity.approvedBy ?? null,
    action: activity.action,
    recordId: activity.recordId ?? null,
    amountPaise: activity.amountPaise ?? null,
    details,
  });
}
