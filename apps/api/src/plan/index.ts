import { control, type Database } from '@flicker/db';
import { FEATURES } from '@flicker/schemas';
import { AppError, type StationEnv } from '@flicker/station';
import { getPrincipal, type StaffService } from '@flicker/station/staff';
import { and, desc, eq } from 'drizzle-orm';
import type { Hono } from 'hono';
import { lastDayBefore, readAccount } from '../dues';

const { tenants, tenantDocks, tenantPrices, tenantDues, tenantPlannedRemovals } = control;

export interface PlanOptions {
  /** `signup` asks as the person who signed in: the role of the features sees no prices. */
  readonly databases: { readonly control: Database; readonly signup: Database };
  readonly staff: Pick<StaffService, 'requireStaff'>;
  readonly now?: () => number;
}

/** `GET /api/plan`: what the restaurant has, whether that is a trial, until when, and what it costs. */
export function mountPlan(app: Hono<StationEnv>, options: PlanOptions): void {
  const { databases, staff, now = Date.now } = options;

  app.get('/api/plan', staff.requireStaff('subscription.manage'), async (c) => {
    const principal = getPrincipal(c);
    if (principal?.kind !== 'owner') throw new AppError('FORBIDDEN');
    const { tenantId, userId } = principal;
    const at = new Date(now());
    // The switches are what stops a feature, so the day shown is theirs.
    const { name, docks, ends, count } = await databases.control.withTenant(
      { tenantId },
      async (tx) => {
        const [restaurant] = await tx
          .select({ name: tenants.name })
          .from(tenants)
          .where(eq(tenants.id, tenantId));
        return {
          name: restaurant?.name ?? '',
          docks: await tx
            .select({ dockId: tenantDocks.dockId, trialEndsAt: tenantDocks.trialEndsAt })
            .from(tenantDocks)
            .where(and(eq(tenantDocks.tenantId, tenantId), eq(tenantDocks.approved, true))),
          ends: await tx
            .select({
              dockId: tenantPlannedRemovals.dockId,
              lastDay: tenantPlannedRemovals.lastDay,
            })
            .from(tenantPlannedRemovals)
            .where(eq(tenantPlannedRemovals.tenantId, tenantId)),
          count: (
            await tx
              .select({ readOnlyFrom: tenantDues.readOnlyFrom })
              .from(tenantDues)
              .where(eq(tenantDues.tenantId, tenantId))
          )[0],
        };
      },
    );
    const found = await databases.signup.withUser({ userId }, async (tx) => ({
      prices: await tx
        .select({
          dockId: tenantPrices.dockId,
          kind: tenantPrices.kind,
          pricePaise: tenantPrices.pricePaise,
        })
        .from(tenantPrices)
        .where(eq(tenantPrices.tenantId, tenantId))
        .orderBy(desc(tenantPrices.createdAt), desc(tenantPrices.id)),
      account: await readAccount(tx, tenantId, at.getTime()),
    }));
    // Newest first, so the first row of each feature is the one that counts.
    const newest = new Map<string, (typeof found.prices)[number]>();
    for (const row of found.prices) if (!newest.has(row.dockId)) newest.set(row.dockId, row);

    const features = FEATURES.flatMap(({ dockId, name }) => {
      const price = newest.get(dockId);
      const dock = docks.find((d) => d.dockId === dockId);
      if (price === undefined || price.kind === 'removed' || dock === undefined) return [];
      const trialEndsAt = price.kind === 'trial' ? dock.trialEndsAt : null;
      const trial =
        trialEndsAt === null
          ? null
          : { endsAt: trialEndsAt.toISOString(), over: trialEndsAt.getTime() <= at.getTime() };
      const lastDay = ends.find((e) => e.dockId === dockId)?.lastDay ?? null;
      return [{ dockId, name, trial, lastDay, pricePaise: price.pricePaise }];
    });
    const sum = (some: typeof features) => some.reduce((total, f) => total + f.pricePaise, 0);
    const { paidUntil, due, setup, monthPaise, offeredPaise, agreedOnce } = found.account;
    const readOnlyFrom = count?.readOnlyFrom ?? null;
    return c.json({
      restaurant: name,
      // Only the totals: the price of a single feature is not shown to a restaurant.
      features: features.map(({ dockId, name, trial, lastDay }) => ({
        dockId,
        name,
        trial,
        lastDay,
      })),
      /** What counts now. Null: a price waits and the owner never agreed to any. */
      monthPaise: offeredPaise !== null && !agreedOnce ? null : monthPaise,
      /** The newest price, while it waits for the owner's yes. */
      offeredPaise,
      setup,
      afterTrialPaise: sum(features),
      paidUntil,
      /** `payBy` is null until the owner was told by email: nothing counts down before that. */
      due:
        due === null
          ? null
          : {
              from: due.from,
              paise: due.paise,
              setupPaise: due.setupPaise,
              payBy: readOnlyFrom === null ? null : lastDayBefore(readOnlyFrom),
              readOnly: readOnlyFrom !== null && readOnlyFrom <= at,
            },
    });
  });
}
