import { randomUUID } from 'node:crypto';
import type { TenantSession, Tx } from '@flicker/db';
import { businessDate } from '@flicker/money';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import * as t from '../db/schema';
import { minutesOf, shareTips, type TipWay } from '../rules';
import { entriesOf } from './entries';
import { lockStaff, mustKnow, refuse, type Act } from './store';

const { tips, tipShares } = t;

export async function tipsOf(tx: Tx, { tenantId }: TenantSession, day: string) {
  const [tip] = await tx
    .select()
    .from(tips)
    .where(and(eq(tips.tenantId, tenantId), eq(tips.day, day), isNull(tips.replacedAt)));
  if (tip === undefined) return undefined;
  return { ...tip, shares: await sharesOf(tx, tenantId, [tip.id]) };
}

export const sharesOf = (tx: Tx, tenantId: string, tipIds: readonly string[]) =>
  tipIds.length === 0
    ? Promise.resolve([])
    : tx
        .select()
        .from(tipShares)
        .where(and(eq(tipShares.tenantId, tenantId), inArray(tipShares.tipId, [...tipIds])))
        .orderBy(tipShares.staffId);

/** Who was there that day, and for how long. Whoever is still there has no minutes yet. */
export async function workedOn(tx: Tx, session: TenantSession, day: string) {
  const worked = new Map<string, { minutes: number; open: number }>();
  for (const one of await entriesOf(tx, session, { fromDay: day, toDay: day })) {
    const so = worked.get(one.staffId) ?? { minutes: 0, open: 0 };
    worked.set(one.staffId, {
      minutes: so.minutes + minutesOf(one.inAt, one.outAt),
      open: so.open + (one.outAt === null ? 1 : 0),
    });
  }
  return worked;
}

export interface TipsInput {
  readonly day: string;
  readonly upiPaise: number;
  readonly cashPaise: number;
  readonly way: TipWay;
  /** As the screen showed them. The server works them out itself, and refuses if they differ. */
  readonly shares: readonly { readonly staffId: string; readonly amountPaise: number }[];
  /** The split on the screen that this one replaces. */
  readonly replaces: string | null;
}

export async function saveTips(act: Act, input: TipsInput): Promise<boolean> {
  const { tx, session, changeId, at, staffId: byStaffId } = act;
  const { tenantId } = session;
  const { day, upiPaise, cashPaise, way, shares, replaces } = input;
  await lockStaff(act);
  const [there] = await tx
    .select()
    .from(tips)
    .where(and(eq(tips.tenantId, tenantId), eq(tips.id, changeId)));
  if (there) {
    const isSame =
      there.day === day && there.upiPaise === upiPaise && there.cashPaise === cashPaise;
    if (!isSame || there.way !== way) refuse('id_used');
    return true;
  }
  if (day > businessDate(at)) refuse('in_future');
  const worked = await workedOn(tx, session, day);
  await mustKnow(
    act,
    shares.map((one) => one.staffId),
    worked.keys(),
  );
  const minutes = shares.map((one) => worked.get(one.staffId)?.minutes ?? 0);
  const parts = shareTips(upiPaise + cashPaise, way, minutes);
  if (parts === undefined) refuse('no_hours');
  if (parts.some((part, i) => part !== shares[i]?.amountPaise)) refuse('hours_changed');
  const old = await tipsOf(tx, session, day);
  if ((old?.id ?? null) !== replaces) refuse('changed');
  if (old) {
    await tx
      .update(tips)
      .set({ replacedAt: at })
      .where(and(eq(tips.tenantId, tenantId), eq(tips.id, old.id)));
  }
  await tx
    .insert(tips)
    .values({ tenantId, id: changeId, day, upiPaise, cashPaise, way, byStaffId, at });
  await tx.insert(tipShares).values(
    shares.map((one, i) => ({
      ...{ tenantId, id: randomUUID(), tipId: changeId, staffId: one.staffId },
      ...{ minutes: minutes[i] ?? 0, amountPaise: one.amountPaise },
    })),
  );
  await act.log({
    ...{ action: 'attendance.tips_shared', recordId: changeId, amountPaise: upiPaise + cashPaise },
    details: { day, people: shares.length, replaced: old !== undefined },
  });
  return false;
}
