import { useServer } from '@flicker/dock-sdk/ui';
import { TriangleAlert } from 'lucide-react';
import { itemHref, ITEMS_PATH, LIST_HREF, type Items } from './model';

/** On the home screen: what runs low. */
export default function Needs() {
  const { data } = useServer<Items>(ITEMS_PATH, { live: true, liveEveryMs: 10_000 });
  const [first, ...more] = data?.items.filter((one) => one.isLow) ?? [];
  if (!first) return null;
  return (
    <li>
      <a
        href={more.length === 0 ? itemHref(first.id) : `${LIST_HREF}/low`}
        className="flex min-h-14 items-center gap-3 px-4 py-2"
      >
        <TriangleAlert aria-hidden className="size-5 shrink-0 text-secondary" />
        <span className="min-w-0 text-label-lg break-words">
          {more.length === 0 ? `${first.name} is low` : `${more.length + 1} items are low`}
        </span>
      </a>
    </li>
  );
}
