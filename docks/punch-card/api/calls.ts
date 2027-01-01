import { answerCalls } from '@flicker/dock-sdk';
import { punchCardCalls } from '@flicker/schemas';
import { and, eq } from 'drizzle-orm';
import * as t from '../db/schema';

/** What other docks may ask about a stamp. */
export const punchCardOffer = answerCalls(punchCardCalls)({
  readStamp: {
    async answer({ tx, session }, { stampId }) {
      const [s, b] = [t.stamps, t.takenBack];
      const [found] = await tx
        .select({ customerId: s.customerId, at: s.givenAt, gone: b.id })
        .from(s)
        .leftJoin(b, and(eq(b.tenantId, s.tenantId), eq(b.stampId, s.id)))
        .where(and(eq(s.tenantId, session.tenantId), eq(s.id, stampId)));
      if (found === undefined) return { ok: false, refusal: { reason: 'not_found' } } as const;
      const { customerId, at, gone } = found;
      return { ok: true, value: { customerId, at: at.toISOString(), counts: gone === null } };
    },
  },
});
