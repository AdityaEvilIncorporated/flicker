import { callServer, ServerError, type Loaded } from '@flicker/dock-sdk/ui';
import { Button, cx, Empty, Table } from '@flicker/ui';
import { useCallback, useEffect, useRef, useState } from 'react';
import { LIST, Waiting } from '../base/parts';
import { actionText, rupees, when } from './words';

interface Entry {
  id: string;
  at: string;
  by: { kind: string; name: string | null };
  approvedBy: { name: string | null } | null;
  device: { name: string | null } | null;
  action: string;
  amountPaise: number | null;
}
interface Answer {
  entries: Entry[];
  next: string | null;
}

const FILTERS = [
  { group: '', label: 'All' },
  { group: 'approved', label: 'PIN approvals' },
  { group: 'voids', label: 'Voids' },
  { group: 'discounts', label: 'Discounts' },
  { group: 'devices', label: 'Devices' },
  { group: 'staff', label: 'Staff' },
];

const who = (e: Entry) => e.by.name ?? (e.by.kind === 'platform' ? 'Support' : 'Owner');
const detail = (e: Entry) =>
  [
    e.amountPaise === null ? undefined : rupees(e.amountPaise),
    e.approvedBy ? `approved by ${e.approvedBy.name ?? 'a manager'}` : undefined,
  ]
    .filter(Boolean)
    .join(', ');

/** Pages of the log, newest first. */
function useLog(group: string) {
  const [state, setState] = useState<
    Omit<Loaded<Answer>, 'reload' | 'loadedAt'> & { group: string; more: boolean }
  >({ group, data: undefined, error: undefined, more: false });
  const newest = useRef(0);

  const load = useCallback(
    async (before?: Answer) => {
      const mine = ++newest.current;
      const query = new URLSearchParams();
      if (group) query.set('group', group);
      if (before?.next) query.set('after', before.next);
      setState({ group, data: before, error: undefined, more: before !== undefined });
      try {
        const answer = await callServer<Answer>(`/api/activity?${query}`);
        if (mine !== newest.current) return;
        const data = { ...answer, entries: [...(before?.entries ?? []), ...answer.entries] };
        setState({ group, data, error: undefined, more: false });
      } catch (caught) {
        if (mine !== newest.current) return;
        const error =
          caught instanceof ServerError ? caught : new ServerError('FAILED', 0, 'Failed');
        setState({ group, data: before, error, more: false });
      }
    },
    [group],
  );
  useEffect(() => void load(), [load]);

  // Entries of another filter are not an answer to this one.
  const ours = state.group === group ? state : undefined;
  return { data: ours?.data, error: ours?.error, more: ours?.more ?? false, load };
}

export default function Activity() {
  const [group, setGroup] = useState('');
  const { data, error, more, load } = useLog(group);

  return (
    <>
      <div role="group" aria-label="Show" className="flex flex-wrap gap-2">
        {FILTERS.map((f) => (
          <button
            key={f.group}
            type="button"
            aria-pressed={group === f.group}
            onClick={() => setGroup(f.group)}
            className={cx(
              'min-h-touch rounded border px-3 text-label-lg',
              group === f.group
                ? 'border-transparent bg-inverse-surface text-inverse-on-surface'
                : 'border-transparent bg-surface-high',
            )}
          >
            {f.label}
          </button>
        ))}
      </div>
      {data === undefined ? (
        <Waiting error={error} retry={() => void load()} />
      ) : data.entries.length === 0 ? (
        <Empty title="Nothing here yet">Money, staff and device actions show here.</Empty>
      ) : (
        <>
          <ul aria-label="Activity" className={`${LIST} md:hidden`}>
            {data.entries.map((e) => (
              <li key={e.id} className="px-4 py-3">
                <p className="flex justify-between gap-3">
                  <span className="text-title">{actionText(e.action)}</span>
                  <span className="shrink-0 text-on-surface-variant">{when(e.at)}</span>
                </p>
                <p className="text-on-surface-variant">
                  {[who(e), e.device?.name, detail(e)].filter(Boolean).join(', ')}
                </p>
              </li>
            ))}
          </ul>
          <div className="hidden md:block">
            <Table
              caption="Activity"
              rows={data.entries}
              rowKey={(e) => e.id}
              columns={[
                { head: 'Time', cell: (e) => when(e.at) },
                { head: 'Staff', cell: who },
                { head: 'Action', cell: (e) => actionText(e.action) },
                { head: 'Details', cell: detail },
                { head: 'Device', cell: (e) => e.device?.name ?? '' },
              ]}
            />
          </div>
          {error && <Waiting error={error} retry={() => void load(data)} />}
          {data.next && !error && (
            <Button look="secondary" block busy={more} onClick={() => void load(data)}>
              Show older
            </Button>
          )}
        </>
      )}
    </>
  );
}
