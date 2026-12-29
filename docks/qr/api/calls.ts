import { answerCalls } from '@flicker/dock-sdk';
import { isOpenOrder, qrCalls } from '@flicker/schemas';
import { and, asc, count, eq, inArray, isNull, sql } from 'drizzle-orm';
import { dkQrOrderLines, dkQrOrders } from '../db/schema';

export const qrOffers = answerCalls(qrCalls)({
  listOpen: {
    staff: 'orders.take',
    async answer({ tx, session }, { sittingIds, placeIds }) {
      if (sittingIds.length === 0 && placeIds.length === 0) {
        return { ok: true, value: { calls: [], waitingOrders: [], keptOrders: [] } };
      }

      const scope =
        sittingIds.length > 0 && placeIds.length > 0
          ? sql`(${dkQrOrders.sittingId} = ANY (${sittingIds}::uuid[]) OR (${dkQrOrders.sittingId} IS NULL AND ${dkQrOrders.placeId} = ANY (${placeIds}::uuid[])))`
          : sittingIds.length > 0
            ? inArray(dkQrOrders.sittingId, [...sittingIds])
            : and(isNull(dkQrOrders.sittingId), inArray(dkQrOrders.placeId, [...placeIds]));

      const rows = await tx
        .select()
        .from(dkQrOrders)
        .where(
          and(
            eq(dkQrOrders.tenantId, session.tenantId),
            inArray(dkQrOrders.status, ['waiting', 'accepted']),
            scope,
          ),
        )
        .orderBy(asc(dkQrOrders.sentAt), asc(dkQrOrders.id));

      const waitingRows = rows.filter((o) => o.status === 'waiting');
      const lineCountByOrder = new Map<string, number>();
      if (waitingRows.length > 0) {
        const counts = await tx
          .select({
            orderId: dkQrOrderLines.orderId,
            total: count(),
          })
          .from(dkQrOrderLines)
          .where(
            and(
              eq(dkQrOrderLines.tenantId, session.tenantId),
              isNull(dkQrOrderLines.cancelledAt),
              inArray(
                dkQrOrderLines.orderId,
                waitingRows.map((o) => o.id),
              ),
            ),
          )
          .groupBy(dkQrOrderLines.orderId);
        for (const row of counts) {
          lineCountByOrder.set(row.orderId, row.total);
        }
      }

      const waitingOrders = waitingRows.map((o) => ({
        orderId: o.id,
        placeId: o.placeId,
        sittingId: o.sittingId,
        sentAt: o.sentAt.toISOString(),
        lineCount: Math.max(1, Math.min(200, lineCountByOrder.get(o.id) ?? 1)),
        totalPaise: o.totalPaise,
      }));

      const keptOrders = rows
        .filter(
          (o) =>
            o.status === 'accepted' &&
            o.storage === 'kept' &&
            o.acceptedAt !== null &&
            isOpenOrder({ stage: o.stage, markedPaid: o.markedPaid }),
        )
        .map((o) => ({
          orderId: o.id,
          placeId: o.placeId,
          sittingId: o.sittingId,
          acceptedAt: (o.acceptedAt ?? o.sentAt).toISOString(),
          stage: o.stage,
          markedPaid: o.markedPaid,
          totalPaise: o.totalPaise,
        }));

      return {
        ok: true,
        value: {
          calls: [],
          waitingOrders,
          keptOrders,
        },
      };
    },
  },
});
