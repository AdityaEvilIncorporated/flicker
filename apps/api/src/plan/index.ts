import { control, type Database } from '@flicker/db';
import { FEATURES } from '@flicker/schemas';
import { AppError, type StationEnv } from '@flicker/station';
import { getPrincipal, type StaffService } from '@flicker/station/staff';
import { and, desc, eq } from 'drizzle-orm';
import type { Hono } from 'hono';
import { account, dayInIndia } from '../admin/billing';

const { tenants, tenantDocks, tenantPrices, tenantPayments } = control;

export interface PlanOptions {
  readonly controlDb: Database;
  readonly staff: Pick<StaffService, 'requireStaff'>;
  readonly now?: () => number;
}

/** `GET /api/plan`: what the restaurant has, whether that is a trial, until when, and what it costs. */
export function mountPlan(app: Hono<StationEnv>, options: PlanOptions): void {
  const { controlDb, staff, now = Date.now } = options;

  app.get('/api/plan', staff.requireStaff('subscription.manage'), async (c) => {
    const principal = getPrincipal(c);
    if (principal === undefined) throw new AppError('UNAUTHORIZED');
    const { tenantId } = principal;
    const at = new Date(now());
    const found = await controlDb.withTenant({ tenantId }, async (tx) => {
      const [restaurant] = await tx
        .select({ name: tenants.name })
        .from(tenants)
        .where(eq(tenants.id, tenantId));
      const prices = await tx
        .select({
          dockId: tenantPrices.dockId,
          kind: tenantPrices.kind,
          pricePaise: tenantPrices.pricePaise,
          createdAt: tenantPrices.createdAt,
        })
        .from(tenantPrices)
        .where(eq(tenantPrices.tenantId, tenantId))
        .orderBy(desc(tenantPrices.createdAt), desc(tenantPrices.id));
      // The switches are what stops a feature, so the day shown is theirs.
      const docks = await tx
        .select({ dockId: tenantDocks.dockId, trialEndsAt: tenantDocks.trialEndsAt })
        .from(tenantDocks)
        .where(and(eq(tenantDocks.tenantId, tenantId), eq(tenantDocks.approved, true)));
      const payments = await tx
        .select({
          id: tenantPayments.id,
          amountPaise: tenantPayments.amountPaise,
          from: tenantPayments.periodFrom,
          to: tenantPayments.periodTo,
          corrects: tenantPayments.corrects,
        })
        .from(tenantPayments)
        .where(eq(tenantPayments.tenantId, tenantId));
      return { restaurant, prices, docks, payments };
    });
    // Newest first, so the first row of each feature is the one that counts.
    const newest = new Map<string, (typeof found.prices)[number]>();
    for (const row of found.prices) if (!newest.has(row.dockId)) newest.set(row.dockId, row);

    const features = FEATURES.flatMap(({ dockId, name }) => {
      const price = newest.get(dockId);
      const dock = found.docks.find((d) => d.dockId === dockId);
      if (price === undefined || price.kind === 'removed' || dock === undefined) return [];
      const trialEndsAt = price.kind === 'trial' ? dock.trialEndsAt : null;
      const trial =
        trialEndsAt === null
          ? null
          : { endsAt: trialEndsAt.toISOString(), over: trialEndsAt.getTime() <= at.getTime() };
      return [{ dockId, name, trial, pricePaise: price.pricePaise }];
    });
    const sum = (some: typeof features) => some.reduce((total, f) => total + f.pricePaise, 0);
    const replaced = new Set(found.payments.map((p) => p.corrects));
    const counts = found.payments.filter((p) => p.amountPaise > 0 && !replaced.has(p.id));
    return c.json({
      restaurant: found.restaurant?.name ?? '',
      // Only the totals: the price of a single feature is not shown to a restaurant.
      features: features.map(({ dockId, name, trial }) => ({ dockId, name, trial })),
      monthPaise: sum(features.filter((f) => f.trial === null)),
      afterTrialPaise: sum(features),
      paidUntil: account(found.prices, counts, dayInIndia(at)).paidUntil,
    });
  });
}
