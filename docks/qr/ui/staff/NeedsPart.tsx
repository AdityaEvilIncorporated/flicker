import { useKeepReady, useServer } from '@flicker/dock-sdk/ui';
import { BellRing, ChevronRight, QrCode, type LucideIcon } from 'lucide-react';
import {
  CALLS_HREF,
  ORDERS_HREF,
  QR_PATH,
  SCAN_FRESH_MS,
  SCAN_PATH,
  needWords,
  type Calls,
  type OrderPage,
} from './model';
import { useRingHere } from './ringing';

function Need({ href, icon: Icon, words }: { href: string; icon: LucideIcon; words: string }) {
  return (
    <li>
      <a href={href} className="flex min-h-touch items-center gap-3 px-3">
        <Icon aria-hidden className="size-5 shrink-0" />
        <span className="grow">{words}</span>
        <ChevronRight aria-hidden className="size-5 shrink-0" />
      </a>
    </li>
  );
}

/** On the home screen: what tables wait for. */
export default function NeedsPart() {
  // So that a guest's code can be read once the internet is gone.
  useKeepReady([SCAN_PATH], SCAN_FRESH_MS);
  const orders = useServer<OrderPage>(`${QR_PATH}/orders?status=waiting&limit=1`, { live: true });
  const calls = useServer<Calls>(`${QR_PATH}/calls`, { live: true });
  const waiting = orders.data?.total ?? 0;
  const open = calls.data?.calls.filter((c) => c.takenByStaffId === null) ?? [];
  useRingHere([
    ...(orders.data?.mayDecide ? orders.data.orders.map((o) => o.orderId) : []),
    ...open.filter((c) => c.ringsForMe).map((c) => c.callId),
  ]);
  return (
    <>
      {waiting > 0 && <Need href={ORDERS_HREF} icon={QrCode} words={needWords.orders(waiting)} />}
      {open.length > 0 && (
        <Need href={CALLS_HREF} icon={BellRing} words={needWords.calls(open.length)} />
      )}
    </>
  );
}
