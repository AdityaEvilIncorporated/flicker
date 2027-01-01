import { answerCalls } from '@flicker/dock-sdk';
import { isOpenOrder, qrCalls } from '@flicker/schemas';
import { and, asc, count, eq, inArray, isNull, or } from 'drizzle-orm';
import { dkQrOrderLines, dkQrOrders } from '../../db/schema';
import { askGuests, readQuestions } from '../changes/asked';
import { listConfirmedAtTable } from '../changes/confirmed';
import { listPhones, readTable } from '../table';
import { callsOf, loadOpenCalls } from './store';

export const qrOffers = answerCalls(qrCalls)({
  readQuestions: { staff: 'any_role', answer: readQuestions },
  askGuests: { staff: 'orders.take', answer: askGuests },
  readTable: { answer: readTable },
  listPhones: { staff: 'any_role', answer: listPhones },
  listConfirmedAtTable: { staff: 'reports.view', answer: listConfirmedAtTable },

  listOpen: {
    staff: 'orders.take',
    async answer({ tx, session }, { sittingIds, placeIds }) {
      if (sittingIds.length === 0 && placeIds.length === 0) {
        return { ok: true, value: { calls: [], waitingOrders: [], keptOrders: [] } };
      }

      const scope = or(
        inArray(dkQrOrders.sittingId, [...sittingIds]),
        and(isNull(dkQrOrders.sittingId), inArray(dkQrOrders.placeId, [...placeIds])),
      );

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

      const openCalls = await loadOpenCalls(tx, session, callsOf(sittingIds, placeIds));
      const calls = openCalls.map((call) => ({
        callId: call.id,
        placeId: call.placeId,
        sittingId: call.sittingId,
        reason: call.reason,
        note: call.note,
        openedAt: call.openedAt.toISOString(),
        takenByStaffId: call.takenByStaffId,
      }));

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
          calls,
          waitingOrders,
          keptOrders,
        },
      };
    },
  },
});
