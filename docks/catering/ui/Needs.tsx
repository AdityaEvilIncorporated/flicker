import { useServer } from '@flicker/dock-sdk/ui';
import { businessDate } from '@flicker/money';
import { MessageSquareText } from 'lucide-react';
import { eventHref, EVENTS, monthPath, titleOf, type Month } from './model';

/** On the home screen: customers who wait for another quote. */
export default function Needs() {
  const { data } = useServer<Month>(monthPath(businessDate(new Date()).slice(0, 7)), {
    ...{ live: true, liveEveryMs: 10_000 },
  });
  const [first, ...more] = data?.asked ?? [];
  if (first === undefined) return null;
  return (
    <li>
      <a
        href={more.length === 0 ? eventHref(first.id) : EVENTS}
        className="flex min-h-14 items-center gap-3 px-4 py-2"
      >
        <MessageSquareText aria-hidden className="size-5 shrink-0 text-secondary" />
        <span className="min-w-0 text-label-lg break-words">
          {more.length === 0
            ? `A change is wanted for ${titleOf(first)}`
            : `${more.length + 1} catering customers want a change`}
        </span>
      </a>
    </li>
  );
}
