import { control, type Tx } from '@flicker/db';
import { and, eq, lt, sql } from 'drizzle-orm';
import {
  account,
  agreedPrices,
  dayInIndia,
  monthlyOn,
  nextDay,
  type Account,
  type PriceRow,
} from '../admin/billing';

const { tenantPrices, tenantPayments, tenantDues, tenantPlannedRemovals, tenantAgreements } =
  control;

/** After the day a payment is due. The published terms name this number, and so does the database. */
export const GRACE_DAYS = 7;

export interface RestaurantAccount extends Account {
  /** The features that are paid for, at prices the owner agreed to. */
  readonly paidDocks: readonly string[];
  /** What the owner agreed to pay each month. */
  readonly monthPaise: number;
  /** The newest price, while it waits for the owner's yes. */
  readonly offeredPaise: number | null;
  /** The owner said yes at least once. */
  readonly agreedOnce: boolean;
}

/**
 * What one restaurant has paid and owes, and which features that is for. Only prices that the owner
 * said yes to count (T-081), so nothing is due, and nothing becomes read-only, without a yes. It is asked by the admin
 * panel, the owner's plan and the job that makes features read-only, so that all three agree. Each
 * asks with its own role, so only columns that all may read are named.
 */
export async function readAccount(
  tx: Tx,
  tenantId: string,
  nowMs: number,
): Promise<RestaurantAccount> {
  const today = dayInIndia(nowMs);
  // The yeses before the prices, so that each finds the price it names.
  const yeses = await tx
    .select({ at: tenantAgreements.createdAt, priceId: tenantAgreements.priceId })
    .from(tenantAgreements)
    .where(eq(tenantAgreements.tenantId, tenantId));
  const prices: (PriceRow & { readonly id: string })[] = await tx
    .select({
      id: tenantPrices.id,
      dockId: tenantPrices.dockId,
      kind: tenantPrices.kind,
      pricePaise: tenantPrices.pricePaise,
      createdAt: tenantPrices.createdAt,
    })
    .from(tenantPrices)
    .where(eq(tenantPrices.tenantId, tenantId))
    .orderBy(tenantPrices.createdAt, tenantPrices.id);
  // Its last day is over, and the job has not come by yet: nothing after that day is charged. The job
  // dates the removal as here.
  const over = await tx
    .select({ dockId: tenantPlannedRemovals.dockId, lastDay: tenantPlannedRemovals.lastDay })
    .from(tenantPlannedRemovals)
    .where(
      and(eq(tenantPlannedRemovals.tenantId, tenantId), lt(tenantPlannedRemovals.lastDay, today)),
    );
  for (const { dockId, lastDay } of over) {
    const agreed = prices.filter((p) => p.dockId === dockId).map((p) => p.createdAt.getTime() + 1);
    const ended = Date.parse(`${nextDay(lastDay)}T00:00:00+05:30`);
    const createdAt = new Date(Math.max(ended, ...agreed));
    prices.push({ id: `end of ${dockId}`, dockId, kind: 'removed', pricePaise: 0, createdAt });
  }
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
  const replaced = new Set(payments.map((p) => p.corrects));
  const counts = payments.filter((p) => p.amountPaise > 0 && !replaced.has(p.id));
  const agreed = agreedPrices(prices, yeses);
  const monthPaise = monthlyOn(agreed, today);
  const newestPaise = monthlyOn(prices, today);
  /** Oldest first, so the last one of each feature stays. */
  const newest = new Map(
    [...agreed]
      .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
      .map((p) => [p.dockId, p]),
  );
  return {
    ...account(agreed, counts, today),
    paidDocks: [...newest.values()]
      .filter((p) => p.kind === 'paid' && p.pricePaise > 0)
      .map((p) => p.dockId)
      .sort(),
    monthPaise,
    offeredPaise: newestPaise === monthPaise ? null : newestPaise,
    agreedOnce: yeses.length > 0,
  };
}

/**
 * Everything that changes what a restaurant owes or has takes this first, so that the job never works
 * with what an admin is just changing. Held until the transaction ends.
 */
export async function lockDues(tx: Tx, tenantId: string): Promise<void> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`dues:${tenantId}`}, 0))`);
}

/**
 * After a payment was recorded or corrected: every feature works again at once. If something is still
 * due, the owner is told anew and has the whole time again.
 */
export async function startAgain(tx: Tx, tenantId: string): Promise<void> {
  await tx
    .update(tenantDues)
    .set({ noticeOn: null, updatedAt: sql`now()` })
    .where(eq(tenantDues.tenantId, tenantId));
}

/** After a plan changed: a feature that is free now, or on trial, does not wait for the payment. */
export async function setPaidDocks(
  tx: Tx,
  tenantId: string,
  paidDocks: readonly string[],
): Promise<void> {
  await tx
    .update(tenantDues)
    .set({ dockIds: [...paidDocks], updatedAt: sql`now()` })
    .where(eq(tenantDues.tenantId, tenantId));
}

/** The last day to pay before features become read-only: the day before `readOnlyFrom`, in India. */
export const lastDayBefore = (readOnlyFrom: Date) => dayInIndia(readOnlyFrom.getTime() - 1);
