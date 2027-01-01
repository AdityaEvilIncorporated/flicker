import { and, asc, desc, eq, gt, notExists } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import * as t from '../db/schema';
import type { HandoverInput } from './input';
import { lockDeliveries, namesOf, refuse, type Act, type Place } from './store';

const s = t.steps;
const h = t.handovers;

/** Cash that riders took at the door and still have: not handed in, and not taken back as a mistake. */
async function heldSteps({ tx, session }: Place, staffId?: string) {
  const undo = alias(s, 'undo');
  const { tenantId } = session;
  return tx
    .select({ id: s.id, staffId: s.riderStaffId, cashPaise: s.cashPaise, at: s.at })
    .from(s)
    .where(
      and(
        ...[eq(s.tenantId, tenantId), gt(s.cashPaise, 0)],
        staffId === undefined ? undefined : eq(s.riderStaffId, staffId),
        notExists(
          tx
            .select({ id: t.handed.id })
            .from(t.handed)
            .where(and(eq(t.handed.tenantId, tenantId), eq(t.handed.id, s.id))),
        ),
        notExists(
          tx
            .select({ id: undo.id })
            .from(undo)
            .where(and(eq(undo.tenantId, tenantId), eq(undo.undoes, s.id))),
        ),
      ),
    )
    .orderBy(asc(s.at));
}
const sum = (steps: readonly { readonly cashPaise: number | null }[]) =>
  steps.reduce((total, one) => total + (one.cashPaise ?? 0), 0);

export const heldBy = async (place: Place, staffId: string) => sum(await heldSteps(place, staffId));

export async function handedIn({ tx, session }: Place, stepId: string): Promise<boolean> {
  const [row] = await tx
    .select({ id: t.handed.id })
    .from(t.handed)
    .where(and(eq(t.handed.tenantId, session.tenantId), eq(t.handed.id, stepId)));
  return row !== undefined;
}

/** Who has cash on them, and what was handed in lately. */
export async function readCash(place: Place) {
  const held = Map.groupBy(await heldSteps(place), (one) => one.staffId ?? '');
  const { tx, session } = place;
  const past = await tx
    .select()
    .from(h)
    .where(eq(h.tenantId, session.tenantId))
    .orderBy(desc(h.at), desc(h.id))
    .limit(30);
  const names = await namesOf(place, [
    ...held.keys(),
    ...past.flatMap((one) => [one.fromStaffId, one.byStaffId]),
  ]);
  return {
    holders: [...held].map(([staffId, steps]) => ({
      ...{ staffId, name: names.get(staffId) ?? '', heldPaise: sum(steps), runs: steps.length },
    })),
    handovers: past.map((one) => ({
      ...{ id: one.id, name: names.get(one.fromStaffId) ?? '', reason: one.reason },
      ...{ expectedPaise: one.expectedPaise, countedPaise: one.countedPaise },
      ...{ by: names.get(one.byStaffId ?? '') ?? null, at: one.at.toISOString() },
    })),
  };
}

/** Everything a rider has comes in at once. `alone` is for who may take in what they carried. */
export async function handIn(act: Act, input: HandoverInput, alone: boolean) {
  await lockDeliveries(act);
  const { tx, session, changeId: id } = act;
  const { tenantId } = session;
  const { staffId, heldPaise, countedPaise } = input;
  const [before] = await tx
    .select()
    .from(h)
    .where(and(eq(h.tenantId, tenantId), eq(h.id, id)));
  if (before !== undefined) {
    const same = before.fromStaffId === staffId && before.countedPaise === countedPaise;
    return same ? { id } : refuse('id_used');
  }
  if (staffId === act.staffId && !alone) refuse('own_cash');
  const steps = await heldSteps(act, staffId);
  const now = sum(steps);
  if (now !== heldPaise) refuse('held_changed', { heldPaise: now });
  const reason = countedPaise === heldPaise ? null : input.reason;
  if (countedPaise !== heldPaise && reason === null) refuse('reason_needed');
  await tx.insert(h).values({
    ...{ tenantId, id, fromStaffId: staffId, expectedPaise: heldPaise, countedPaise, reason },
    ...{ byStaffId: act.staffId, deviceId: act.deviceId, at: act.at },
  });
  await tx.insert(t.handed).values(steps.map((one) => ({ tenantId, id: one.id, handoverId: id })));
  await act.log({
    ...{ action: 'delivery.cash_handed_in', recordId: id, amountPaise: countedPaise },
    details: { from: staffId, heldPaise },
  });
  return { id };
}
