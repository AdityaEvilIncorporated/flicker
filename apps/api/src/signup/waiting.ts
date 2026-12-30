import { control, type Database } from '@flicker/db';
import type { StaffServiceOptions } from '@flicker/station/staff';
import { and, eq, inArray } from 'drizzle-orm';

const { tenants, signupRequests } = control;

/** Which restaurant this person asked for and is not answered yet. Nobody has two (0098). */
export const createFindWaiting =
  (signup: Database): NonNullable<StaffServiceOptions['findWaiting']> =>
  (userId) =>
    signup.withUser({ userId }, async (tx) => {
      const [found] = await tx
        .select({ tenantId: tenants.id, dockIds: signupRequests.dockIds })
        .from(tenants)
        .innerJoin(signupRequests, eq(signupRequests.tenantId, tenants.id))
        .where(
          and(
            eq(tenants.createdBy, userId),
            eq(tenants.status, 'pending'),
            inArray(signupRequests.state, ['new', 'question']),
          ),
        );
      return found;
    });
