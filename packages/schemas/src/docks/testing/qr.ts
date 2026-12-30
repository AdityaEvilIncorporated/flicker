import { isOpenOrder } from '../common';
import {
  qrCalls,
  type GuestQuestion,
  type KeptOrder,
  type OpenCall,
  type WaitingOrder,
} from '../qr';
import { makeFake, no, yes } from './fake';

/** A pretend QR ordering. Put what diners did into `open`, and take it out when staff handle it. */
export function fakeQr() {
  const open: { calls: OpenCall[]; waitingOrders: WaitingOrder[]; keptOrders: KeptOrder[] } = {
    calls: [],
    waitingOrders: [],
    keptOrders: [],
  };
  /** What the guests of each accepted QR order were asked. An order that is not here is not one. */
  const questions = new Map<string, GuestQuestion[]>();
  const fake = makeFake(qrCalls, {
    readQuestions: ({ orderIds }) =>
      yes({
        orders: orderIds.flatMap((orderId) => {
          const asked = questions.get(orderId);
          return asked === undefined ? [] : [{ orderId, questions: structuredClone(asked) }];
        }),
      }),
    askGuests: ({ changeId, orderId, lines }) => {
      const asked = questions.get(orderId);
      if (asked === undefined) return no('not_found');
      asked.push({
        changeId,
        status: 'waiting',
        lines: structuredClone(lines),
        totalPaise: lines.reduce((sum, l) => sum + l.linePaise, 0),
        askedAt: new Date(0).toISOString(),
      });
      return yes({ orderId });
    },
    listOpen: ({ sittingIds, placeIds }) => {
      const wanted = (at: { sittingId: string | null; placeId: string }) =>
        at.sittingId === null ? placeIds.includes(at.placeId) : sittingIds.includes(at.sittingId);
      return yes(
        structuredClone({
          calls: open.calls.filter(wanted),
          waitingOrders: open.waitingOrders.filter(wanted),
          keptOrders: open.keptOrders.filter((o) => wanted(o) && isOpenOrder(o)),
        }),
      );
    },
  });
  return { ...fake, open, questions };
}
