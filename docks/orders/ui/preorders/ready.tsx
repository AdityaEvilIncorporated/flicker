/** Alerts for the counter and the waiters: what is ready, and what diners sent. */
import { useServer } from '@flicker/dock-sdk/ui';
import { BellRing, CalendarClock, ChevronRight, type LucideIcon } from 'lucide-react';
import { ORDERS_PATH, OPEN_HREF, orderTitle, type Order } from '../staff/model';
import { PREORDERS_HREF, type Preorder } from './model';

function useNeeds() {
  const open = useServer<{ orders: Order[] }>(`${ORDERS_PATH}/orders?open=true&limit=200`, {
    live: true,
  });
  const held = useServer<{ preorders: Preorder[] }>(`${ORDERS_PATH}/preorders`, { live: true });
  const ready = (open.data?.orders ?? []).filter((o) => o.stage === 'ready');
  const waiting = held.data?.preorders.filter((p) => p.waiting).length ?? 0;
  const due =
    held.data?.preorders.filter(
      (p) => !p.waiting && p.remindAt !== null && Date.parse(p.remindAt) <= Date.now(),
    ).length ?? 0;
  const names = ready.map((o) => o.token ?? o.place?.name ?? orderTitle(o));
  return [
    ready.length > 0 && {
      href: OPEN_HREF,
      icon: BellRing,
      words: `Ready: ${names.slice(0, 4).join(', ')}${names.length > 4 ? ' and more' : ''}`,
    },
    waiting > 0 && {
      href: PREORDERS_HREF,
      icon: CalendarClock,
      words: waiting === 1 ? '1 order from a phone to accept' : `${waiting} phone orders to accept`,
    },
    due > 0 && {
      href: PREORDERS_HREF,
      icon: CalendarClock,
      words: due === 1 ? '1 pre-order to send now' : `${due} pre-orders to send now`,
    },
  ].filter((n) => n !== false);
}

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

/** On the home screen. */
export default function NeedsPart() {
  return (
    <>
      {useNeeds().map((need) => (
        <Need key={need.words} {...need} />
      ))}
    </>
  );
}

/** The same above the order screens, where the counter spends its day. */
export function Alerts() {
  const needs = useNeeds();
  return (
    needs.length > 0 && (
      <div role="status">
        <ul
          aria-label="Alerts"
          className="divide-y divide-outline-variant rounded-md border border-primary bg-primary-container text-on-primary-container"
        >
          {needs.map((need) => (
            <Need key={need.words} {...need} />
          ))}
        </ul>
      </div>
    )
  );
}
