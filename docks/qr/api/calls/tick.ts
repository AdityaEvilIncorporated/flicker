import { randomUUID } from 'node:crypto';
import type { DockTickContext } from '@flicker/dock-sdk';
import { tellScreens } from '@flicker/station/live';
import { VISIT_HOURS } from '@flicker/station/public';
import { and, eq, gt, isNotNull, isNull, lt, lte, sql } from 'drizzle-orm';
import { dkQrCalls, dkQrOrders } from '../../db/schema';
import { qrManifest } from '../../manifest';
import { MANAGER_AFTER_MS, REMIND_EVERY_MS, WAITERS_AFTER_MS } from './levels';
import { closeLeftCalls, isOpenCall } from './store';

const c = dkQrCalls;
const o = dkQrOrders;

/**
 * Spreads alerts that nobody took and brings waiting orders up again, so that screens look once. All
 * of it is worked out from saved times, so nothing is forgotten by a restart.
 */
export async function onTick({ tx, session, now }: DockTickContext): Promise<void> {
  await closeLeftCalls(tx, session, randomUUID(), now);

  const before = (ms: number) => new Date(now.getTime() - ms);
  const untaken = and(isOpenCall(session), isNull(c.takenAt));
  for (const [level, age] of [
    [2, MANAGER_AFTER_MS],
    [1, WAITERS_AFTER_MS],
  ] as const) {
    const spread = await tx
      .update(c)
      .set({ alertLevel: level, updatedAt: now })
      .where(
        and(
          untaken,
          lt(c.alertLevel, level),
          lte(c.openedAt, before(age)),
          // Without a last handler, all waiters heard when it opened.
          level === 1 ? isNotNull(c.handlerStaffId) : undefined,
        ),
      )
      .returning({ id: c.id });
    for (const { id } of spread) tellScreens(session, qrManifest, id);
  }

  const due = sql`floor(extract(epoch from (${now.toISOString()}::timestamptz - ${o.sentAt})) * 1000 / ${REMIND_EVERY_MS})::int`;
  const reminded = await tx
    .update(o)
    .set({ reminders: due })
    .where(
      and(
        eq(o.tenantId, session.tenantId),
        eq(o.status, 'waiting'),
        gt(o.sentAt, before(VISIT_HOURS * 3_600_000)),
        lt(o.reminders, due),
      ),
    )
    .returning({ id: o.id });
  for (const { id } of reminded) tellScreens(session, qrManifest, id);
}
