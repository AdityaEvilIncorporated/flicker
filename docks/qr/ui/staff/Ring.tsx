import { useRing, useServer } from '@flicker/dock-sdk/ui';
import { QR_PATH, type Calls, type OrderPage } from './model';
import { useRingsHere } from './ringing';

const LIVE = { live: true, liveEveryMs: 5_000 };

/** Sounds for what tables wait for while another page of the app is open. Shows nothing. */
export default function Ring() {
  return useRingsHere() ? null : <Listen />;
}

function Listen() {
  const orders = useServer<OrderPage>(`${QR_PATH}/orders?status=waiting&limit=1`, LIVE);
  const calls = useServer<Calls>(`${QR_PATH}/calls`, LIVE);
  const ringing = (calls.data?.calls ?? []).filter(
    (c) => c.takenByStaffId === null && c.ringsForMe,
  );
  useRing([
    ...(orders.data?.mayDecide ? orders.data.orders.map((o) => o.orderId) : []),
    ...ringing.map((c) => c.callId),
  ]);
  return null;
}
