import { control } from '@flicker/db';
import { NOT_STORABLE, recordId, storable } from '@flicker/schemas';
import { AppError, readJson, type StationEnv } from '@flicker/station';
import { and, desc, eq, inArray, or, sql } from 'drizzle-orm';
import type { Context, Hono } from 'hono';
import { z } from 'zod';
import type { AdminAccess } from '../admin/access';
import { lockDues } from '../dues';
import { TRIES, type PayDesk } from './service';

const { tenants, tenantDues, tenantSetupPrices } = control;
const { paySettings, payHeard, payApprovals, payOrders, payRefunds } = control;

const settings = z.strictObject({
  cardAutopay: z.boolean(),
  upiAutopay: z.boolean(),
  oneTime: z.boolean(),
  realCharges: z.boolean(),
});
const refundBody = z.strictObject({
  /** `setup`: only the setup cost goes back, the days stay paid. */
  part: z.enum(['all', 'setup']),
  /** What the admin saw, so that nobody sends back another amount. */
  paise: z.int().min(100).max(10_000_000_000),
  reason: z.string().trim().min(5).max(500).refine(storable, NOT_STORABLE),
});

export interface PayAdminOptions {
  readonly access: Pick<AdminAccess, 'read' | 'change'>;
  /** Left out: the server has no keys for the payment service. */
  readonly desk?: Pick<PayDesk, 'live' | 'work'> | undefined;
}

/** The team's side: which ways to pay there are, what each restaurant paid, and refunds. */
export function mountPayAdmin(app: Hono<StationEnv>, { access, desk }: PayAdminOptions): void {
  const { read, change } = access;
  const idOf = (c: Context<StationEnv>, name: string) => {
    const found = recordId.safeParse(c.req.param(name));
    if (!found.success) throw new AppError('NOT_FOUND');
    return found.data;
  };

  app.get('/api/admin/pay', async (c) =>
    c.json(
      await read(c, 'any', async (tx) => {
        const [now] = await tx.select().from(paySettings);
        const [heard] =
          desk === undefined
            ? []
            : await tx.select().from(payHeard).where(eq(payHeard.live, desk.live));
        // Money that came in and pays for nothing. Someone has to send it back.
        const paidTwice = await tx
          .select({
            restaurantId: payOrders.tenantId,
            restaurant: tenants.name,
            id: payOrders.id,
            paise: payOrders.amountPaise,
            from: payOrders.periodFrom,
            to: payOrders.periodTo,
          })
          .from(payOrders)
          .innerJoin(tenants, eq(tenants.id, payOrders.tenantId))
          .where(
            and(
              eq(payOrders.counted, false),
              or(sql`${payOrders.periodFrom} IS NOT NULL`, sql`${payOrders.setupPaise} > 0`),
              sql`NOT EXISTS (SELECT 1 FROM pay_refunds r WHERE r.tenant_id = ${payOrders.tenantId}
                               AND r.order_id = ${payOrders.id} AND r.status <> 'failed')`,
            ),
          )
          .orderBy(desc(payOrders.paidAt));
        const failedRefunds = await tx
          .select({
            restaurantId: payRefunds.tenantId,
            restaurant: tenants.name,
            orderId: payRefunds.orderId,
            paise: payRefunds.amountPaise,
          })
          .from(payRefunds)
          .innerJoin(tenants, eq(tenants.id, payRefunds.tenantId))
          .where(
            and(
              eq(payRefunds.status, 'failed'),
              sql`NOT EXISTS (SELECT 1 FROM pay_refunds r WHERE r.tenant_id = ${payRefunds.tenantId}
                               AND r.order_id = ${payRefunds.orderId} AND r.status <> 'failed')`,
            ),
          );
        // The last try for the days still due failed, and nothing is tried again by itself.
        const failed = await tx
          .select({
            restaurantId: payOrders.tenantId,
            restaurant: tenants.name,
            paise: payOrders.amountPaise,
            reason: payOrders.failure,
          })
          .from(payOrders)
          .innerJoin(tenants, eq(tenants.id, payOrders.tenantId))
          .innerJoin(
            tenantDues,
            and(
              eq(tenantDues.tenantId, payOrders.tenantId),
              eq(tenantDues.dueFrom, payOrders.periodFrom),
            ),
          )
          .where(
            and(
              eq(payOrders.kind, 'monthly'),
              eq(payOrders.status, 'failed'),
              eq(payOrders.attempt, TRIES),
            ),
          )
          .orderBy(desc(payOrders.updatedAt));
        // Until there is a new one, for a month at most: then they have chosen to pay by hand.
        const ended = await tx
          .select({
            restaurantId: payApprovals.tenantId,
            restaurant: tenants.name,
            on: payApprovals.updatedAt,
          })
          .from(payApprovals)
          .innerJoin(tenants, eq(tenants.id, payApprovals.tenantId))
          .where(
            and(
              eq(payApprovals.endedBy, 'bank'),
              sql`${payApprovals.updatedAt} > now() - interval '30 days'`,
              sql`NOT EXISTS (SELECT 1 FROM pay_approvals a WHERE a.tenant_id = ${payApprovals.tenantId}
                               AND a.created_at > ${payApprovals.createdAt}
                               AND a.status IN ('active', 'paused', 'ending', 'ended'))`,
            ),
          )
          .orderBy(desc(payApprovals.updatedAt));
        return {
          failed,
          ended,
          /** Null: no keys. */
          mode: desk === undefined ? null : desk.live ? 'live' : 'test',
          lastMessageAt: heard?.lastAt ?? null,
          settings: {
            cardAutopay: now?.cardAutopay ?? false,
            upiAutopay: now?.upiAutopay ?? false,
            oneTime: now?.oneTime ?? false,
            realCharges: now?.realCharges ?? false,
          },
          paidTwice,
          failedRefunds,
        };
      }),
    ),
  );

  app.post('/api/admin/pay/settings', async (c) => {
    const wanted = await readJson(c, settings);
    return change(c, 'superadmin', async (tx) => {
      const [before] = await tx.select().from(paySettings).for('update');
      if (before === undefined) throw new AppError('NOT_FOUND');
      const changed = (Object.keys(wanted) as (keyof typeof wanted)[]).filter(
        (key) => wanted[key] !== before[key],
      );
      if (changed.length === 0) return undefined;
      await tx.update(paySettings).set({ ...wanted, updatedAt: sql`now()` });
      return {
        action: 'pay.settings_changed',
        details: Object.fromEntries(changed.map((key) => [key, wanted[key]])),
      };
    });
  });

  app.get('/api/admin/restaurants/:id/pay', async (c) => {
    const id = idOf(c, 'id');
    return c.json(
      await read(c, 'any', async (tx) => {
        const [restaurant] = await tx
          .select({ id: tenants.id })
          .from(tenants)
          .where(eq(tenants.id, id));
        if (restaurant === undefined) throw new AppError('NOT_FOUND');
        const approvals = await tx
          .select()
          .from(payApprovals)
          .where(eq(payApprovals.tenantId, id))
          .orderBy(desc(payApprovals.createdAt));
        const refunds = await tx
          .select()
          .from(payRefunds)
          .where(eq(payRefunds.tenantId, id))
          .orderBy(desc(payRefunds.createdAt));
        const orders = await tx
          .select()
          .from(payOrders)
          .where(
            and(
              eq(payOrders.tenantId, id),
              inArray(payOrders.status, ['waiting', 'charging', 'paid', 'failed']),
            ),
          )
          .orderBy(desc(payOrders.createdAt))
          .limit(100);
        const now = approvals.find((a) => a.status === 'active' || a.status === 'paused');
        const last = approvals.find((a) => a.tokenId !== null);
        return {
          autopay: now
            ? {
                method: now.method,
                last4: now.last4,
                network: now.network,
                maxPaise: now.maxPaise,
                paused: now.status === 'paused',
                test: !now.live,
              }
            : null,
          /** Why there is none any more: the owner or the bank. */
          ended:
            now === undefined && last?.endedBy
              ? { by: last.endedBy, at: last.updatedAt.toISOString() }
              : null,
          /** The newest approval that was paid for, when the bank has not said yes to it. */
          unapproved: (() => {
            const asked = orders.find((o) => o.kind === 'approval' && o.status === 'paid');
            const status = approvals.find((a) => a.id === asked?.approvalId)?.status;
            return asked !== undefined && (status === 'asked' || status === 'failed')
              ? {
                  refused: status === 'failed',
                  reason: asked.failure,
                  at: (asked.paidAt ?? asked.updatedAt).toISOString(),
                }
              : null;
          })(),
          orders: orders.map((o) => ({
            id: o.id,
            test: !o.live,
            kind: o.kind,
            status: o.status,
            paise: o.amountPaise,
            setupPaise: o.setupPaise,
            from: o.periodFrom,
            to: o.periodTo,
            chargeAt: o.chargeAt,
            attempt: o.attempt,
            at: o.paidAt ?? o.updatedAt,
            reference: o.paymentId,
            reason: o.failure,
            counted: o.counted,
            refunds: refunds
              .filter((r) => r.orderId === o.id)
              .map((r) => ({
                id: r.id,
                paise: r.amountPaise,
                part: r.part,
                status: r.status,
                note: r.note,
                at: r.createdAt,
              })),
          })),
        };
      }),
    );
  });

  app.post('/api/admin/restaurants/:id/pay/:order/refund', async (c) => {
    const id = idOf(c, 'id');
    const orderId = idOf(c, 'order');
    const { part, paise, reason } = await readJson(c, refundBody);
    if (desk === undefined) throw new AppError('PAYMENTS_UNAVAILABLE');
    return change(c, 'payments', async (tx, member, changeId) => {
      const [restaurant] = await tx
        .select({ id: tenants.id })
        .from(tenants)
        .where(eq(tenants.id, id));
      if (restaurant === undefined) throw new AppError('NOT_FOUND');
      await lockDues(tx, id);
      const [order] = await tx
        .select()
        .from(payOrders)
        .where(and(eq(payOrders.tenantId, id), eq(payOrders.id, orderId)));
      if (order?.status !== 'paid' || order.live !== desk.live) throw new AppError('NOT_FOUND');
      const earlier = await tx
        .select({ status: payRefunds.status })
        .from(payRefunds)
        .where(and(eq(payRefunds.tenantId, id), eq(payRefunds.orderId, orderId)));
      if (earlier.some((r) => r.status !== 'failed')) throw new AppError('CHANGED_MEANWHILE');
      // Only the setup of a payment that was for the setup alone is all of it.
      if (
        part === 'setup' &&
        (order.setupPaise === 0 || order.periodFrom === null || !order.counted)
      ) {
        throw new AppError('VALIDATION_FAILED');
      }
      const amountPaise = part === 'setup' ? order.setupPaise : order.amountPaise;
      if (amountPaise !== paise) throw new AppError('CHANGED_MEANWHILE');
      if (order.setupPaise > 0 && order.counted) {
        // In the same step, or the setup would be due again as soon as the money is back.
        await tx.insert(tenantSetupPrices).values({
          tenantId: id,
          id: crypto.randomUUID(),
          pricePaise: 0,
          setBy: member.userId,
        });
      }
      // By hand, because this role may not fill the other columns (F-004).
      await tx.execute(sql`
        INSERT INTO pay_refunds (tenant_id, id, order_id, amount_paise, part, asked_by, note)
        VALUES (${id}, ${changeId}, ${orderId}, ${amountPaise}, ${part}, ${member.userId}, ${reason})`);
      return {
        action: 'payment.refund_asked',
        restaurantId: id,
        details: { paise: amountPaise, part },
        note: reason,
        after: () => void desk.work(id).catch(() => undefined),
      };
    });
  });
}
