import { answerCalls } from '@flicker/dock-sdk';
import { staffCalls } from '@flicker/schemas';
import { and, asc, between, eq, isNull } from 'drizzle-orm';
import * as t from '../db/schema';
import { minutesOf } from '../rules';
import { entriesOf } from './entries';
import { sharesOf } from './tips';

/** What other docks may ask. */
export const staffOffer = answerCalls(staffCalls)({
  listHours: {
    staff: 'reports.view',
    async answer({ tx, session }, input) {
      const hours = new Map<
        string,
        { staffId: string; day: string; minutes: number; open: number }
      >();
      for (const { staffId, day, inAt, outAt } of await entriesOf(tx, session, input)) {
        const key = `${day} ${staffId}`;
        const so = hours.get(key) ?? { staffId, day, minutes: 0, open: 0 };
        so.minutes += minutesOf(inAt, outAt);
        if (outAt === null) so.open += 1;
        hours.set(key, so);
      }
      return { ok: true, value: { hours: [...hours.values()] } };
    },
  },
  listTips: {
    staff: 'reports.view',
    async answer({ tx, session: { tenantId } }, { fromDay, toDay }) {
      const { tips } = t;
      const rows = await tx
        .select()
        .from(tips)
        .where(
          and(
            eq(tips.tenantId, tenantId),
            between(tips.day, fromDay, toDay),
            isNull(tips.replacedAt),
          ),
        )
        .orderBy(asc(tips.day));
      const shares = await sharesOf(
        tx,
        tenantId,
        rows.map((row) => row.id),
      );
      const value = rows.map(({ id, day, upiPaise, cashPaise }) => ({
        ...{ tipId: id, day, upiPaise, cashPaise },
        shares: shares
          .filter((one) => one.tipId === id)
          .map(({ staffId, amountPaise }) => ({ staffId, amountPaise })),
      }));
      return { ok: true, value: { tips: value } };
    },
  },
});
