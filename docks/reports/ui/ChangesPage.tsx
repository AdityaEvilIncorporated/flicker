import { callServer, deviceProblem, useServer } from '@flicker/dock-sdk/ui';
import { Button, Empty, useToast } from '@flicker/ui';
import { useState } from 'react';
import type { ChangeEntry } from '@flicker/schemas';
import type { Changes, ChangeKind, Span } from '../figures';
import { Hint, Waiting } from './common';
import { exact, plural, query, REPORTS_PATH, rupees, whenText } from './model';

/** Every change of one kind, with who made it and why. */
export function ChangesPage({ kind, span }: { kind: ChangeKind; span: Span }) {
  const path = `${REPORTS_PATH}/changes/${kind}?${query(span)}`;
  const toast = useToast();
  const { data, error, reload } = useServer<Changes>(path);
  const [more, setMore] = useState<readonly Changes[]>([]);
  const [busy, setBusy] = useState(false);
  if (!data) return <Waiting error={error} reload={() => reload()} />;
  const pages = [data, ...more];
  const next = pages.at(-1)?.next ?? null;
  const showMore = async () => {
    setBusy(true);
    try {
      const page = await callServer<Changes>(`${path}&after=${next}`);
      setMore([...more, page]);
    } catch (e) {
      toast(deviceProblem(e), { failed: true });
    } finally {
      setBusy(false);
    }
  };
  if (data.total === 0) return <Empty title="None on these days" />;
  return (
    <div className="flex max-w-2xl flex-col gap-3">
      {data.total > 1 && (
        <Hint>
          {plural(data.total, 'time')}, {rupees(data.totalPaise)} together. The newest first.
        </Hint>
      )}
      <ul className="divide-y divide-outline-variant border-y border-outline-variant">
        {pages.flatMap(({ changes, people }) =>
          changes.map((change) => <Change key={change.id} change={change} people={people} />),
        )}
      </ul>
      {next !== null && (
        <Button
          look="secondary"
          busy={busy}
          className="self-start print:hidden"
          onClick={() => void showMore()}
        >
          Show more
        </Button>
      )}
    </div>
  );
}

function Change({ change, people }: { change: ChangeEntry; people: Changes['people'] }) {
  const { title, about, amountPaise, reason, staffId, approvedBy, at } = change;
  const name = (id: string) => people[id] ?? 'Someone who has left';
  const by = staffId === null ? 'the owner' : name(staffId);
  const allowed =
    approvedBy === null || approvedBy === staffId ? '' : `, allowed by ${name(approvedBy)}`;
  return (
    <li className="flex items-baseline justify-between gap-4 py-3">
      <div className="min-w-0 break-words">
        <p className="text-label-lg">{[title, about].filter(Boolean).join(', ')}</p>
        {reason !== null && <p>{reason}</p>}
        <p className="text-on-surface-variant">
          {whenText(at)}, by {by}
          {allowed}
        </p>
      </div>
      <span className="shrink-0 tabular-nums">{exact(amountPaise)}</span>
    </li>
  );
}
