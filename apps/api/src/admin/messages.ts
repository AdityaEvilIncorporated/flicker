import { control, type Tx } from '@flicker/db';
import { recordId } from '@flicker/schemas';
import { AppError, readJson, type StationEnv } from '@flicker/station';
import type { Activity } from '@flicker/station/activity';
import { and, eq } from 'drizzle-orm';
import type { Hono } from 'hono';
import { z } from 'zod';
import { monthOf } from '../whatsapp';
import type { AdminAccess } from './access';

const { tenants, whatsappAccounts: a, whatsappCounts: n } = control;

/** How a restaurant's own WhatsApp number is doing. Never its token. */
export async function readMessages(tx: Tx, tenantId: string, at: Date) {
  const [tenant] = await tx
    .select({ limit: tenants.whatsappLimit })
    .from(tenants)
    .where(eq(tenants.id, tenantId));
  const [count] = await tx
    .select({ sent: n.sent })
    .from(n)
    .where(and(eq(n.tenantId, tenantId), eq(n.month, monthOf(at))));
  const [number] = await tx
    .select({
      ...{ phone: a.phone, name: a.name, status: a.status, problem: a.problem },
      ...{ pausedFor: a.pausedFor, pausedUntil: a.pausedUntil },
    })
    .from(a)
    .where(eq(a.tenantId, tenantId));
  return {
    limit: tenant?.limit ?? 0,
    sent: count?.sent ?? 0,
    number:
      number === undefined
        ? null
        : {
            ...{ phone: number.phone, name: number.name, status: number.status },
            problem:
              number.problem ??
              (number.pausedUntil !== null && number.pausedUntil > at ? number.pausedFor : null),
          },
  };
}

/**
 * The most messages that the server sends for one restaurant in a month. 0 stops them at once. The
 * restaurant pays WhatsApp for each, and can choose a lower limit of its own.
 */
export function mountMessageLimit(
  app: Hono<StationEnv>,
  {
    change,
    tell,
    reason,
  }: {
    readonly change: AdminAccess['change'];
    /** Writes in the restaurant's own activity log. Never throws. */
    readonly tell: (tenantId: string, activity: Activity) => Promise<void>;
    readonly reason: z.ZodType<string>;
  },
): void {
  const body = z.strictObject({ reason, limit: z.int().min(0).max(100_000) });
  app.post('/api/admin/restaurants/:id/messages', async (c) => {
    const id = recordId.parse(c.req.param('id'));
    const { reason: note, limit } = await readJson(c, body);
    return change(c, 'superadmin', async (tx) => {
      const [was] = await tx
        .select({ status: tenants.status, limit: tenants.whatsappLimit })
        .from(tenants)
        .where(eq(tenants.id, id))
        .for('no key update');
      if (was === undefined || !['active', 'suspended'].includes(was.status)) {
        throw new AppError('NOT_FOUND');
      }
      if (was.limit === limit) throw new AppError('CHANGED_MEANWHILE');
      await tx.update(tenants).set({ whatsappLimit: limit }).where(eq(tenants.id, id));
      return {
        action: 'messages.limit_changed',
        restaurantId: id,
        note,
        details: { from: was.limit, to: limit },
        after: () => tell(id, { action: 'platform.messages_changed', details: { limit } }),
      };
    });
  });
}
