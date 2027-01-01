import { data, type Tx } from '@flicker/db';
import { recordId } from '@flicker/schemas';
import { and, eq, gt, inArray, isNull } from 'drizzle-orm';
import type { Hono } from 'hono';
import { z } from 'zod';
import { recordActivity } from '../activity/record';
import type { StationEnv } from '../src/app';
import { AppError } from '../src/errors';
import { readJson } from '../src/record-id';
import type { Access, StaffPrincipal } from './access';
import { withPin } from './attempts';
import { pinSchema } from './pin';
import { APPROVABLE, can, roleAt, STAFF_ROLES, type ApprovalAction } from './roles';

export const APPROVAL_MINUTES = 5;

const approvalBody = z.strictObject({
  id: recordId,
  staffId: recordId,
  pin: pinSchema,
  action: z.enum(APPROVABLE),
  recordId,
  amountPaise: z.int().min(0).optional(),
});

/**
 * `POST /api/approvals`: a manager enters their PIN on someone else's screen. The answer is an
 * approval for one action on one record, which the route doing the work spends with `useApproval`.
 */
export function mountApprovals(app: Hono<StationEnv>, access: Access): void {
  app.post('/api/approvals', access.requireStaff(), async (c) => {
    const principal = await access.resolvePrincipal(c);
    if (principal.kind !== 'staff') throw new AppError('DEVICE_REQUIRED');
    const { tenantId, device } = principal;
    const body = await readJson(c, approvalBody);
    const t = data.staffApprovals;

    // The answer to an earlier, identical request got lost: give it again, without a second PIN.
    const findEarlier = async (tx: Tx) => {
      const [earlier] = await tx
        .select()
        .from(t)
        .where(and(eq(t.tenantId, tenantId), eq(t.id, body.id)));
      if (earlier === undefined) return undefined;
      const same =
        earlier.requestedBy === principal.staffId &&
        earlier.deviceId === device.id &&
        earlier.approvedBy === body.staffId.toLowerCase() &&
        earlier.action === body.action &&
        earlier.recordId === body.recordId.toLowerCase() &&
        earlier.amountPaise === (body.amountPaise ?? null);
      if (!same) throw new AppError('CONFLICT');
      return { id: earlier.id, expiresAt: earlier.expiresAt.toISOString(), replay: true };
    };

    const give = async (tx: Tx, approver: typeof data.staff.$inferSelect) => {
      if (!can(roleAt(approver), body.action)) return undefined;
      // Two copies sent together both get here, one after the other.
      const earlier = await findEarlier(tx);
      if (earlier !== undefined) return earlier;
      const expiresAt = new Date(access.now() + APPROVAL_MINUTES * 60_000);
      await tx.insert(t).values({
        tenantId,
        id: body.id,
        deviceId: device.id,
        requestedBy: principal.staffId,
        approvedBy: approver.id,
        action: body.action,
        recordId: body.recordId,
        amountPaise: body.amountPaise ?? null,
        expiresAt,
      });
      await recordActivity(tx, principal, {
        action: 'staff.approval_given',
        recordId: body.recordId,
        approvedBy: approver.id,
        ...(body.amountPaise !== undefined ? { amountPaise: body.amountPaise } : {}),
        details: { approval: body.id, for: body.action },
      });
      return { id: body.id, expiresAt: expiresAt.toISOString(), replay: false };
    };
    const approval =
      (await access.dataDb.withTenant({ tenantId }, findEarlier)) ??
      (await withPin(access, c, device, body, give));
    if (approval === undefined) throw new AppError('FORBIDDEN');
    const { replay, ...answer } = approval;
    if (replay) c.header('X-Idempotent-Replay', 'true');
    else c.get('logger').info('staff.approval_given', { requestId: c.get('requestId') });
    return c.json(answer, replay ? 200 : 201);
  });
}

/**
 * Spends an approval inside the transaction that does the work, so both are saved or neither is.
 * Returns who approved, for the record. Refuses one that is used, expired or for anything else,
 * and one from somebody who has since left or lost the right to approve it.
 */
export async function useApproval(
  tx: Tx,
  principal: StaffPrincipal,
  wanted: {
    readonly approvalId: string;
    readonly action: ApprovalAction;
    readonly recordId: string;
    /** Give it whenever money is involved: it must be the amount the manager saw. */
    readonly amountPaise?: number;
  },
  now: Date = new Date(),
): Promise<{ approvedBy: string }> {
  const t = data.staffApprovals;
  const { tenantId } = principal;
  const approvers = tx
    .select({ id: data.staff.id })
    .from(data.staff)
    .where(
      and(
        eq(data.staff.tenantId, tenantId),
        data.staff.active,
        inArray(
          data.staff.role,
          STAFF_ROLES.filter((role) => can(role, wanted.action)),
        ),
      ),
    );
  const [used] = await tx
    .update(t)
    .set({ usedAt: now })
    .where(
      and(
        eq(t.tenantId, tenantId),
        eq(t.id, wanted.approvalId),
        eq(t.requestedBy, principal.staffId),
        eq(t.deviceId, principal.device.id),
        eq(t.action, wanted.action),
        eq(t.recordId, wanted.recordId),
        wanted.amountPaise === undefined
          ? isNull(t.amountPaise)
          : eq(t.amountPaise, wanted.amountPaise),
        isNull(t.usedAt),
        gt(t.expiresAt, now),
        inArray(t.approvedBy, approvers),
      ),
    )
    .returning({ approvedBy: t.approvedBy });
  if (used === undefined) throw new AppError('APPROVAL_REQUIRED');
  return used;
}
