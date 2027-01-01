import { useServer } from '@flicker/dock-sdk/ui';
import { TriangleAlert } from 'lucide-react';
import { NOW_PATH, sellingNow, tabHref, TABS_HREF, tabTitle, type Now } from './model';
import { useClock } from './now';

/** On the home screen: tabs that are still open after the bar closed. */
export default function Needs() {
  const { data } = useServer<Now>(NOW_PATH, { live: true, liveEveryMs: 10_000 });
  const at = useClock();
  if (data === undefined || sellingNow(data, at)?.open !== false) return null;
  const [first, ...more] = data.tabs;
  if (first === undefined) return null;
  return (
    <li>
      <a
        href={more.length === 0 ? tabHref(first.id) : TABS_HREF}
        className="flex min-h-14 items-center gap-3 px-4 py-2"
      >
        <TriangleAlert aria-hidden className="size-5 shrink-0 text-secondary" />
        <span className="min-w-0 text-label-lg break-words">
          {more.length === 0
            ? `The bar is closed and ${tabTitle(first)} is still open`
            : `The bar is closed and ${more.length + 1} tabs are still open`}
        </span>
      </a>
    </li>
  );
}
