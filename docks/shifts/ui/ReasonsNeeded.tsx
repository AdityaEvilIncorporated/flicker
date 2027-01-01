import { useServer } from '@flicker/dock-sdk/ui';
import { TriangleAlert } from 'lucide-react';
import { SHIFT_HREF, SHIFTS_PATH } from './model';

/** On a manager's home screen: drawers that were short or over, and nobody said why. */
export default function ReasonsNeeded() {
  const { data } = useServer<{ total: number }>(`${SHIFTS_PATH}/shifts?show=unexplained&limit=1`, {
    live: true,
  });
  const count = data?.total ?? 0;
  if (count === 0) return null;
  return (
    <li>
      <a href={SHIFT_HREF} className="flex min-h-14 items-center gap-3 px-4 py-2">
        <TriangleAlert aria-hidden className="size-5 shrink-0 text-secondary" />
        <span className="text-label-lg">
          {count === 1
            ? 'A drawer did not match, without a reason'
            : `${count} drawers did not match, without a reason`}
        </span>
      </a>
    </li>
  );
}
