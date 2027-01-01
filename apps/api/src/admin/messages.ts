import { control, type Tx } from '@flicker/db';
import { recordId } from '@flicker/schemas';
import { AppError, readJson, type StationEnv } from '@flicker/station';
import type { Activity } from '@flicker/station/activity';
import { and, eq } from 'drizzle-orm';
import type { Hono } from 'hono';
import { z } from 'zod';
import { monthOf } from '../whatsapp';
import type { AdminAccess } from './access';

const { tenants, whatsappCounts: n, whatsappNumber: w } = control;

/** How many go out by themselves for a restaurant, and how the number is that writes for all of them. */
export async function readMessages(tx: Tx, tenantId: string, at: Date) {
  const [tenant] = await tx
    .select({ limit: tenants.whatsappLimit })
    .from(tenants)
    .where(eq(tenants.id, tenantId));
  const [count] = await tx
    .select({ sent: n.sent })
    .from(n)
    .where(and(eq(n.tenantId, tenantId), eq(n.month, monthOf(at))));
  const [number] = await tx.select().from(w);
  const paused = number?.pausedUntil != null && number.pausedUntil > at ? number.pausedFor : null;
  return {
    limit: tenant?.limit ?? 0,
    sent: count?.sent ?? 0,
    /** Null while the server has no number that works. */
    phone: number?.phone ?? null,
    problem: number?.problem ?? paused,
  };
}

/**
 * The most messages that the server sends for one restaurant in a month. 0 stops them at once. We
 * pay WhatsApp for each, and too many unwanted ones would harm the number for every restaurant.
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
