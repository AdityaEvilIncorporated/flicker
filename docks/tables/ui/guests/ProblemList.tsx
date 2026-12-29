import { Button } from '@flicker/ui';
import { TriangleAlert } from 'lucide-react';
import { useNow, useSave } from '../floor/common';
import { since } from '../floor/model';
import { kindText, type Problem } from './model';

export function ProblemList({
  problems,
  mayClose,
  reload,
}: {
  problems: readonly Problem[];
  mayClose: boolean;
  reload: () => void;
}) {
  const now = useNow();
  const { save, busy } = useSave(reload);
  return (
    <ul aria-label="Table problems" className="flex flex-col gap-2">
      {problems.map((p) => (
        <li
          key={p.issueId}
          className="flex items-start justify-between gap-2 rounded-md border border-outline-variant bg-surface-bright p-3"
        >
          <span className="min-w-0">
            <span className="flex items-center gap-2 text-title">
              <TriangleAlert aria-hidden className="size-5 shrink-0" />
              {p.tables === '' ? 'Table' : p.tables} · {kindText(p.kind)}
            </span>
            {p.note !== null && <span className="block">{p.note}</span>}
            <span className="block text-caption text-on-surface-variant">
              {since(p.reportedAt, now)} ago
              {p.reportedByName !== null && ` · ${p.reportedByName}`}
              {!p.here && ' · They have left'}
            </span>
          </span>
          {mayClose && (
            <Button
              look="secondary"
              busy={busy}
              aria-label={`Sorted: ${p.tables}, ${kindText(p.kind)}`}
              onClick={() => void save({ path: `/issues/${p.issueId}/close`, once: true })}
            >
              Sorted
            </Button>
          )}
        </li>
      ))}
    </ul>
  );
}
