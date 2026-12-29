import { useServer } from '@flicker/dock-sdk/ui';
import { Megaphone } from 'lucide-react';
import { KITCHEN_PATH, type TicketPage } from './model';

/** On the home screen, so that an order nobody has told the kitchen about is seen. */
export default function Untold() {
  const { data } = useServer<TicketPage>(`${KITCHEN_PATH}/to-tell?limit=1`, { live: true });
  if (!data?.total) return null;
  return (
    <li>
      <a href="#/d/kitchen/tell" className="flex min-h-14 items-center gap-3 px-4 py-2">
        <Megaphone aria-hidden className="size-5 shrink-0 text-secondary" />
        <span className="text-label-lg">{data.total} to tell the kitchen</span>
      </a>
    </li>
  );
}
