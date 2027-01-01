import { businessDate } from '@flicker/money';
import type { PaymentsCalls } from '@flicker/schemas';
import { holdCustomer } from '@flicker/station/customers';
import { newPublicCode } from '@flicker/station/public';
import { and, eq, sql } from 'drizzle-orm';
import * as t from '../db/schema';
import { addDays, AHEAD_DAYS, choosePass, type BackReason } from '../rules';
import type { EndInput, MealInput, PlanInput, SaleInput } from './input';
import { findGuest, findPasses, lockGuest, lockPass, refuse, type Act, type Guest } from './store';

/** What was saved. `repeat`: the same request had saved it before. */
export interface Saved {
  readonly guestId: string;
  readonly repeat: boolean;
}

const same = (row: object | undefined, wanted: object): boolean =>
  row !== undefined &&
  Object.entries(wanted).every(
    ([key, value]) =>
      JSON.stringify((row as Record<string, unknown>)[key]) === JSON.stringify(value),
  );

export async function setPlan(act: Act, { id, ...terms }: PlanInput): Promise<void> {
  const { tx, session } = act;
  const p = t.plans;
  const mine = and(eq(p.tenantId, session.tenantId), eq(p.id, id));
  const [before] = await tx.select().from(p).where(mine).for('update');
  if (same(before, terms)) return;
  await tx
    .insert(p)
    .values({ tenantId: session.tenantId, id, ...terms })
    .onConflictDoUpdate({ target: [p.tenantId, p.id], set: terms });
  await act.log({ action: 'meals.plan_changed', recordId: id });
}

/** The page of this customer, or the one they have already. */
export async function addGuest(act: Act, id: string, customerId: string): Promise<Guest> {
  const { tx, session } = act;
  await holdCustomer(tx, session.tenantId, customerId);
  await tx
    .insert(t.guests)
    .values({ tenantId: session.tenantId, id, customerId, code: newPublicCode() })
    .onConflictDoNothing();
  return (await findGuest(act, { customerId })) ?? refuse('id_used');
}

/** So that Shifts counts it in the drawer. Without Payments nobody counts one. */
async function tellDrawer(
  { payments }: Act,
  cash: Parameters<PaymentsCalls['recordCash']>[0],
): Promise<void> {
  const told = await payments.recordCash(cash);
  if (!told.ok && told.refusal.reason !== 'not_available') {
    throw new Error(`Payments did not record cash: ${told.refusal.reason}`);
  }
}

/** Staff say that it was paid and how. */
export async function sellPlan(act: Act, input: SaleInput): Promise<Saved> {
  const { tx, session, staffId, deviceId, at } = act;
  const { tenantId } = session;
  const { id, guestId, planId, paidHow, firstDay, pricePaise } = input;
  await lockGuest(act, guestId);
  const s = t.passes;
  const [before] = await tx
    .select()
    .from(s)
    .where(and(eq(s.tenantId, tenantId), eq(s.id, id)));
  if (before !== undefined) {
    if (!same(before, { guestId, planId, paidHow, firstDay, pricePaise })) refuse('id_used');
    return { guestId, repeat: true };
  }
  const p = t.plans;
  const [plan] = await tx
    .select()
    .from(p)
    .where(and(eq(p.tenantId, tenantId), eq(p.id, planId)))
    .for('share');
  if (plan === undefined || !plan.active) refuse('not_on_offer');
  if (plan.pricePaise !== pricePaise) refuse('price_changed', { pricePaise: plan.pricePaise });
  const today = businessDate(at);
  if (firstDay < today || firstDay > addDays(today, AHEAD_DAYS)) refuse('wrong_day');
  const { name, meals, times, days } = plan;
  await tx.insert(s).values({
    ...{ tenantId, id, guestId, planId, name, meals, times, days, pricePaise },
    ...{ paidHow, firstDay, staffId, deviceId, soldAt: at },
  });
  if (paidHow === 'cash') {
    await tellDrawer(act, { changeId: id, amountPaise: pricePaise, way: 'in' });
  }
  await act.log({ action: 'meals.plan_sold', recordId: id, amountPaise: pricePaise });
  return { guestId, repeat: false };
}

export async function giveMeal(act: Act, input: MealInput): Promise<Saved> {
  const { tx, session, staffId, deviceId, at } = act;
  const { tenantId } = session;
  const { id, guestId, time, approvalId } = input;
  const day = businessDate(at);
  await lockGuest(act, guestId);
  const m = t.meals;
  const [before] = await tx
    .select()
    .from(m)
    .where(and(eq(m.tenantId, tenantId), eq(m.id, id)));
  if (before !== undefined) {
    if (!same(before, { guestId, time })) refuse('id_used');
    return { guestId, repeat: true };
  }
  const pass = choosePass(await findPasses(act, sql`p.guest_id = ${guestId}`), time, day);
  if (typeof pass === 'string') refuse(pass);
  const b = t.takenBack;
  const earlier = await tx
    .select({ back: b.id })
    .from(m)
    .leftJoin(b, and(eq(b.tenantId, m.tenantId), eq(b.id, m.id)))
    .where(and(eq(m.tenantId, tenantId), eq(m.guestId, guestId), eq(m.day, day), eq(m.time, time)));
  let approvedBy: string | undefined;
  const again = earlier.some((one) => one.back === null);
  if (again) {
    // Also a manager is asked first, so that a second tap is no second meal.
    if (approvalId === null) refuse('had_already');
    approvedBy = await act.approve(approvalId, id);
  }
  await tx.insert(m).values({
    ...{ tenantId, id, guestId, passId: pass.id, day, time, turn: earlier.length + 1 },
    ...{ approvedBy: approvedBy ?? null, staffId, deviceId, usedAt: at },
  });
  if (again) await act.log({ action: 'meals.given_again', recordId: id }, approvedBy);
  return { guestId, repeat: false };
}

export async function takeMealBack(
  act: Act,
  id: string,
  reason: BackReason,
  approvalId: string | null,
): Promise<Saved> {
  const { tx, session, staffId, deviceId, at } = act;
  const m = t.meals;
  const [meal] = await tx
    .select()
    .from(m)
    .where(and(eq(m.tenantId, session.tenantId), eq(m.id, id)));
  if (meal === undefined) refuse('not_found');
  const pass = await lockPass(act, meal.passId);
  const b = t.takenBack;
  const [before] = await tx
    .select()
    .from(b)
    .where(and(eq(b.tenantId, session.tenantId), eq(b.id, id)));
  if (before !== undefined) return { guestId: meal.guestId, repeat: true };
  // Its money was settled with the meals as they were then.
  if (pass.ended) refuse('ended');
  const approvedBy = await act.approve(approvalId, id);
  await tx.insert(b).values({
    ...{ tenantId: session.tenantId, id, reason, staffId, deviceId, at },
    approvedBy: approvedBy ?? null,
  });
  await act.log({ action: 'meals.taken_back', recordId: id }, approvedBy);
  return { guestId: meal.guestId, repeat: false };
}

export async function pausePlan(act: Act, passId: string, id: string): Promise<Saved> {
  const { tx, session, staffId, deviceId, at } = act;
  const { tenantId } = session;
  const pass = await lockPass(act, passId);
  const { guestId } = pass;
  // Pressed twice, or by two people: it is paused, which is what both wanted.
  if (pass.state === 'paused') return { guestId, repeat: true };
  if (pass.state !== 'running') refuse(pass.state);
  const today = businessDate(at);
  const m = t.meals;
  const [had] = await tx
    .select({ id: m.id })
    .from(m)
    .where(
      and(
        ...[eq(m.tenantId, tenantId), eq(m.passId, passId), eq(m.day, today)],
        sql`NOT EXISTS (SELECT 1 FROM dk_meal_plans_taken_back b
          WHERE b.tenant_id = ${m.tenantId} AND b.id = ${m.id})`,
      ),
    )
    .limit(1);
  const fromDay = had === undefined ? today : addDays(today, 1);
  const added = await tx
    .insert(t.pauses)
    .values({ tenantId, id, passId, fromDay, staffId, deviceId, at })
    .onConflictDoNothing()
    .returning({ id: t.pauses.id });
  // An old request that arrives again after the plan went on.
  if (added.length === 0) return { guestId, repeat: true };
  await act.log({ action: 'meals.paused', recordId: passId });
  return { guestId, repeat: false };
}

export async function resumePlan(act: Act, passId: string): Promise<Saved> {
  const { tx, session, staffId, deviceId, at } = act;
  const { tenantId } = session;
  const { guestId, ended, paused } = await lockPass(act, passId);
  if (ended) refuse('ended');
  if (!paused) return { guestId, repeat: true };
  const day = businessDate(at);
  await tx.execute(sql`
    INSERT INTO dk_meal_plans_resumes (tenant_id, id, day, staff_id, device_id, at)
    SELECT z.tenant_id, z.id, ${day}, ${staffId}, ${deviceId}, ${at.toISOString()}
      FROM dk_meal_plans_pauses z
     WHERE z.tenant_id = ${tenantId} AND z.pass_id = ${passId}
       AND NOT EXISTS (SELECT 1 FROM dk_meal_plans_resumes g
         WHERE g.tenant_id = z.tenant_id AND g.id = z.id)`);
  await act.log({ action: 'meals.resumed', recordId: passId });
  return { guestId, repeat: false };
}

/** Ends it for good, with what the guest got back. The money itself is given by hand. */
export async function endPlan(act: Act, passId: string, input: EndInput): Promise<Saved> {
  const { tx, session, staffId, deviceId, at } = act;
  const { reason, refundPaise, refundHow, approvalId } = input;
  const pass = await lockPass(act, passId, { deleted: true });
  const { guestId, end, pricePaise } = pass;
  if (end !== null) {
    if (!same(end, { reason, refundPaise, refundHow })) refuse('ended');
    return { guestId, repeat: true };
  }
  if (refundPaise > pricePaise) refuse('too_much', { pricePaise });
  const approvedBy = await act.approve(approvalId, passId, refundPaise);
  await tx.insert(t.ends).values({
    ...{ tenantId: session.tenantId, id: passId, reason, refundPaise, refundHow },
    ...{ approvedBy: approvedBy ?? null, staffId, deviceId, at },
  });
  if (refundHow === 'cash') {
    // A whole sale that was a mistake leaves the drawer where it was counted, not the one here.
    const isUndone =
      reason === 'sold_by_mistake' && pass.paidHow === 'cash' && refundPaise === pricePaise;
    await tellDrawer(act, {
      ...{ changeId: crypto.randomUUID(), amountPaise: refundPaise, way: 'out' },
      ...(isUndone && { undoes: passId }),
    });
  }
  await act.log(
    { action: 'meals.plan_ended', recordId: passId, amountPaise: refundPaise },
    approvedBy,
  );
  return { guestId, repeat: false };
}

export async function noteReminder(act: Act, passId: string, id: string): Promise<Saved> {
  const { tx, session, staffId, deviceId, at } = act;
  const { guestId } = await lockPass(act, passId);
  await tx
    .insert(t.reminders)
    .values({ tenantId: session.tenantId, id, passId, staffId, deviceId, at })
    .onConflictDoNothing();
  return { guestId, repeat: false };
}
