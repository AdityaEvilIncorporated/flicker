import { useServer } from '@flicker/dock-sdk/ui';
import { TriangleAlert } from 'lucide-react';
import type { Here } from './HereScreen';
import { entryHref, HERE_HREF, STAFF_PATH } from './model';

/** On a manager's home screen: hours that cannot be counted until somebody says when they left. */
export default function Needs() {
  const { data } = useServer<Here>(`${STAFF_PATH}/here`, { live: true, liveEveryMs: 5_000 });
  const [first, ...more] = data?.forgot ?? [];
  if (!first) return null;
  return (
    <li>
      <a
        href={more.length === 0 ? entryHref(first.id) : HERE_HREF}
        className="flex min-h-14 items-center gap-3 px-4 py-2"
      >
        <TriangleAlert aria-hidden className="size-5 shrink-0 text-secondary" />
        <span className="text-label-lg">
          {more.length === 0
            ? `${first.name} did not check out`
            : `${more.length + 1} people did not check out`}
        </span>
      </a>
    </li>
  );
}
