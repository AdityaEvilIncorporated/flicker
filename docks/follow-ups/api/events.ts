import { punchCardCalls, rewardsCalls, type GuestVisit } from '@flicker/schemas';
import { AppError } from '@flicker/station';
import { defineEventConsumer, type EventHandlerContext } from '@flicker/station/events';
import { tellScreens } from '@flicker/station/live';
import { and, eq, isNull } from 'drizzle-orm';
import * as t from '../db/schema';
import { followUpsManifest } from '../manifest';
import { joinAndLock, noteVisit } from './store';

/** Another dock noted a guest for a bill, or took that back. */
async function keepVisit(
  { tx, session, event, mayBegin }: EventHandlerContext,
  source: 'rewards' | 'punch_card',
  visit: GuestVisit,
  at: Date,
): Promise<void> {
  const v = t.visits;
  const id = event.recordId;
  if (!visit.counts) {
    await tx
      .update(v)
      .set({ endedAt: at })
      .where(and(eq(v.tenantId, session.tenantId), eq(v.id, id), isNull(v.endedAt)));
  } else if (mayBegin) {
    const act = { tx, session, at, staffId: null, deviceId: null };
    try {
      const guest = await joinAndLock(act, visit.customerId);
      await noteVisit(act, guest, { id, source, visitedAt: new Date(visit.at) });
    } catch (err) {
      // Deleted meanwhile: there is nobody to follow up.
      if (!(err instanceof AppError) || err.code !== 'NOT_FOUND') throw err;
      return;
    }
  }
  tellScreens(session, followUpsManifest, id);
}

/** What the other dock answered. Nothing when it has no such record, and an error to ask again. */
function answered(
  answer: { ok: true; value: GuestVisit } | { ok: false; refusal: { reason: string } },
): GuestVisit | undefined {
  if (answer.ok) return answer.value;
  if (answer.refusal.reason === 'not_found') return undefined;
  throw new Error(`The visit could not be read: ${answer.refusal.reason}`);
}

export function createFollowUpsConsumer({
  now = () => new Date(),
}: { readonly now?: () => Date } = {}) {
  return defineEventConsumer(followUpsManifest, {
    'rewards.visit.changed': async (ctx) => {
      const { recordId } = ctx.event;
      const visit = answered(
        await ctx.callDock('rewards', rewardsCalls).readVisit({ visitId: recordId }),
      );
      if (visit !== undefined) await keepVisit(ctx, 'rewards', visit, now());
    },
    'punch-card.stamp.changed': async (ctx) => {
      const { recordId } = ctx.event;
      const visit = answered(
        await ctx.callDock('punch-card', punchCardCalls).readStamp({ stampId: recordId }),
      );
      if (visit !== undefined) await keepVisit(ctx, 'punch_card', visit, now());
    },
  });
}
export const followUpsConsumer = createFollowUpsConsumer();
