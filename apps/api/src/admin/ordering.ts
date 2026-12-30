import { control, type Tx } from '@flicker/db';
import { recordId } from '@flicker/schemas';
import { AppError, readJson, type StationEnv } from '@flicker/station';
import type { Activity } from '@flicker/station/activity';
import type { LiveHub } from '@flicker/station/live';
import { and, asc, desc, eq, inArray, isNotNull, isNull } from 'drizzle-orm';
import type { Hono } from 'hono';
import type { z } from 'zod';
import type { AdminAccess } from './access';

const { adminLog, authUsers, orderingControl, tenants } = control;
const WORKING = ['active', 'suspended'] as const;
const STOPPED = 'ordering.stopped';
const STARTED = 'ordering.started';

export interface OrderingStop {
  readonly since: Date;
  /** Null for someone who may not read that entry of the history. */
  readonly by: string | null;
  readonly reason: string | null;
}

/** Since when, by whom and why. `tenantId` null asks about the switch for every restaurant. */
export async function readOrderingStop(
  tx: Tx,
  tenantId: string | null,
): Promise<OrderingStop | null> {
  const [row] =
    tenantId === null
      ? await tx.select({ since: orderingControl.stoppedAt }).from(orderingControl)
      : await tx
          .select({ since: tenants.orderingStoppedAt })
          .from(tenants)
          .where(eq(tenants.id, tenantId));
  const since = row?.since ?? null;
  if (since === null) return null;
  const [entry] = await tx
    .select({ by: authUsers.name, reason: adminLog.note })
    .from(adminLog)
    .leftJoin(authUsers, eq(authUsers.id, adminLog.userId))
    .where(
      and(
        eq(adminLog.action, STOPPED),
        tenantId === null ? isNull(adminLog.restaurantId) : eq(adminLog.restaurantId, tenantId),
      ),
    )
    .orderBy(desc(adminLog.at))
    .limit(1);
  return { since, by: entry?.by ?? null, reason: entry?.reason ?? null };
}

/** The restaurants where it is off by their own switch. */
export function stoppedRestaurants(tx: Tx) {
  return tx
    .select({ id: tenants.id, name: tenants.name, since: tenants.orderingStoppedAt })
    .from(tenants)
    .where(and(inArray(tenants.status, [...WORKING]), isNotNull(tenants.orderingStoppedAt)))
    .orderBy(asc(tenants.name), asc(tenants.id));
}

export interface OrderingRoutesOptions {
  readonly change: AdminAccess['change'];
  readonly live: Pick<LiveHub, 'publish' | 'publishAll' | 'reloadDiners'>;
  /** Writes in the restaurant's own activity log. Never throws. */
  readonly tell: (tenantId: string, activity: Activity) => Promise<void>;
  readonly reasonBody: z.ZodType<{ reason: string }>;
  readonly now: () => number;
}

/**
 * Turning off ordering in the app (T-083), for one restaurant or for all. It stops only what diners
 * send. Staff go on, and so do the menu, WhatsApp, waiter calls and orders already sent.
 */
export function mountOrderingSwitch(
  app: Hono<StationEnv>,
  { change, live, tell, reasonBody, now }: OrderingRoutesOptions,
): void {
  for (const [path, stop] of [
    ['stop', true],
    ['start', false],
  ] as const) {
    const action = stop ? STOPPED : STARTED;
    const activity: Activity = {
      action: stop ? 'platform.ordering_stopped' : 'platform.ordering_started',
    };
    const at = () => (stop ? new Date(now()) : null);

    app.post(`/api/admin/restaurants/:id/ordering/${path}`, async (c) => {
      const id = recordId.parse(c.req.param('id'));
      const { reason } = await readJson(c, reasonBody);
      return change(c, 'superadmin', async (tx) => {
        const [was] = await tx
          .select({ status: tenants.status, since: tenants.orderingStoppedAt })
          .from(tenants)
          .where(eq(tenants.id, id))
          .for('no key update');
        if (was === undefined || !WORKING.some((s) => s === was.status)) {
          throw new AppError('NOT_FOUND');
        }
        if ((was.since !== null) === stop) throw new AppError('CHANGED_MEANWHILE');
        await tx.update(tenants).set({ orderingStoppedAt: at() }).where(eq(tenants.id, id));
        return {
          action,
          restaurantId: id,
          note: reason,
          after: async () => {
            live.publish(id, { kind: 'switches' });
            live.reloadDiners(id);
            await tell(id, activity);
          },
        };
      });
    });

    app.post(`/api/admin/ordering/${path}`, async (c) => {
      const { reason } = await readJson(c, reasonBody);
      return change(c, 'superadmin', async (tx) => {
        // `change` lets one superadmin at a time through, so nobody changes it in between.
        const [was] = await tx.select({ since: orderingControl.stoppedAt }).from(orderingControl);
        if (((was?.since ?? null) !== null) === stop) throw new AppError('CHANGED_MEANWHILE');
        await tx
          .update(orderingControl)
          .set({ stoppedAt: at() })
          .where(eq(orderingControl.onlyRow, true));
        const all = await tx
          .select({ id: tenants.id })
          .from(tenants)
          .where(inArray(tenants.status, [...WORKING]));
        return {
          action,
          note: reason,
          after: async () => {
            live.publishAll({ kind: 'switches' });
            live.reloadDiners();
            for (const { id } of all) {
              await tell(id, { ...activity, details: { everywhere: true } });
            }
          },
        };
      });
    });
  }
}
