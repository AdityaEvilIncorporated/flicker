import { useServer } from '@flicker/dock-sdk/ui';
import { TriangleAlert } from 'lucide-react';
import { FLOOR_PATH } from '../floor/model';
import type { Problem } from './model';

/** On a manager's home screen. */
export default function ProblemsNeeded() {
  const { data } = useServer<{ issues: Problem[] }>(`${FLOOR_PATH}/issues`, { live: true });
  const count = data?.issues.length ?? 0;
  if (count === 0) return null;
  return (
    <li>
      <a href="#/d/tables/issues" className="flex min-h-14 items-center gap-3 px-4 py-2">
        <TriangleAlert aria-hidden className="size-5 shrink-0 text-secondary" />
        <span className="text-label-lg">
          {count === 1 ? '1 table problem is open' : `${count} table problems are open`}
        </span>
      </a>
    </li>
  );
}
