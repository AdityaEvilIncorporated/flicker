import { qrCalls, type OpenCall, type WaitingOrder } from '../qr';
import { makeFake, yes } from './fake';

/** A pretend QR ordering. Put what diners did into `open`, and take it out when staff handle it. */
export function fakeQr() {
  const open: { calls: OpenCall[]; waitingOrders: WaitingOrder[] } = {
    calls: [],
    waitingOrders: [],
  };
  const fake = makeFake(qrCalls, {
    listOpen: ({ sittingIds, placeIds }) => {
      const wanted = (at: { sittingId: string | null; placeId: string }) =>
        at.sittingId === null ? placeIds.includes(at.placeId) : sittingIds.includes(at.sittingId);
      return yes(
        structuredClone({
          calls: open.calls.filter(wanted),
          waitingOrders: open.waitingOrders.filter(wanted),
        }),
      );
    },
  });
  return { ...fake, open };
}
