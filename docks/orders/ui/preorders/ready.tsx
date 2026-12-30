/** Alerts for the counter and the waiters: what is ready, and what diners sent. */
import { useServer, useSignedIn } from '@flicker/dock-sdk/ui';
import { BellRing, CalendarClock, ChevronRight, type LucideIcon } from 'lucide-react';
import { ORDERS_PATH, OPEN_HREF, orderTitle, type Order } from '../staff/model';
import { PREORDERS_HREF, type Preorder } from './model';

interface Need {
  readonly href: string;
  readonly icon: LucideIcon;
  readonly words: string;
}

function useReady(): Need[] {
  const open = useServer<{ orders: Order[] }>(`${ORDERS_PATH}/orders?open=true&limit=200`, {
    live: true,
  });
  const ready = (open.data?.orders ?? []).filter((o) => o.stage === 'ready');
  if (ready.length === 0) return [];
  const names = ready.map((o) => o.token ?? o.place?.name ?? orderTitle(o));
  const words = `Ready: ${names.slice(0, 4).join(', ')}${names.length > 4 ? ' and more' : ''}`;
  return [{ href: OPEN_HREF, icon: BellRing, words }];
}

function usePreorders(): Need[] {
  const held = useServer<{ preorders: Preorder[] }>(`${ORDERS_PATH}/preorders`, { live: true });
  const waiting = held.data?.preorders.filter((p) => p.waiting).length ?? 0;
  const due =
    held.data?.preorders.filter(
      (p) => !p.waiting && p.remindAt !== null && Date.parse(p.remindAt) <= Date.now(),
    ).length ?? 0;
  const need = (words: string) => ({ href: PREORDERS_HREF, icon: CalendarClock, words });
  return [
    ...(waiting > 0
      ? [
          need(
            waiting === 1 ? '1 order from a phone to accept' : `${waiting} phone orders to accept`,
          ),
        ]
      : []),
    ...(due > 0
      ? [need(due === 1 ? '1 pre-order to send now' : `${due} pre-orders to send now`)]
      : []),
  ];
}

function Row({ href, icon: Icon, words }: Need) {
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

const Ready = () => useReady().map((need) => <Row key={need.words} {...need} />);
const Preorders = () => usePreorders().map((need) => <Row key={need.words} {...need} />);

/** On the home screen. Pre-orders are for who has the customer list, so not for waiters. */
export default function NeedsPart() {
  const { can } = useSignedIn();
  return (
    <>
      <Ready />
      {can('customers.use') && <Preorders />}
    </>
  );
}

/** The same above the order screens, where the counter spends its day. */
export function Alerts() {
  return (
    <div role="status" className="hidden has-[li]:block">
      <ul
        aria-label="Alerts"
        className="divide-y divide-outline-variant rounded-md border border-primary bg-primary-container text-on-primary-container"
      >
        <NeedsPart />
      </ul>
    </div>
  );
}
