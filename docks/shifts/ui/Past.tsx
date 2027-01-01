import { callServer, useServer } from '@flicker/dock-sdk/ui';
import { Button, Empty, PageHeader } from '@flicker/ui';
import { useState } from 'react';
import { CARD, ROW, useWork, Waiting } from './common';
import { differenceText, SHIFT_HREF, shiftHref, SHIFTS_PATH, whenText, type Row } from './model';

interface Page {
  readonly shifts: readonly Row[];
  readonly people: Readonly<Record<string, string>>;
  readonly next: string | null;
}

/** Closed shifts, the newest first. */
export function Past() {
  const path = `${SHIFTS_PATH}/shifts?limit=30`;
  const { data, error, reload } = useServer<Page>(path, { live: true });
  const [older, setOlder] = useState<Page>();
  const { run, busy } = useWork();
  const header = <PageHeader title="Closed shifts" back={SHIFT_HREF} />;
  if (!data) {
    return (
      <>
        {header}
        <Waiting error={error} reload={() => reload()} />
      </>
    );
  }
  const next = older ? older.next : data.next;
  const listed = new Set(data.shifts.map((s) => s.id));
  const all = [...data.shifts, ...(older?.shifts ?? []).filter((s) => !listed.has(s.id))];
  const people = { ...older?.people, ...data.people };
  const more = () =>
    run(async () => {
      const page = await callServer<Page>(`${path}&after=${next}`);
      setOlder((now) => ({
        shifts: [...(now?.shifts ?? []), ...page.shifts],
        people: { ...now?.people, ...page.people },
        next: page.next,
      }));
    });
  if (all.length === 0) {
    return (
      <>
        {header}
        <Empty title="No shift was closed yet" />
      </>
    );
  }
  return (
    <>
      {header}
      <ul className={CARD}>
        {all.map((row) => (
          <li key={row.id}>
            <a href={shiftHref(row.id)} className={ROW}>
              <span className="min-w-0 grow">
                <span className="block text-label-lg">
                  {whenText(row.closedAt ?? row.openedAt)}
                </span>
                <span className="block truncate text-caption text-on-surface-variant">
                  {row.deviceName}, {people[row.closedBy ?? ''] ?? 'Owner'}
                </span>
              </span>
              <span className={row.differencePaise ? 'text-label-lg' : 'text-on-surface-variant'}>
                {differenceText(row.differencePaise)}
              </span>
            </a>
          </li>
        ))}
      </ul>
      {next !== null && (
        <Button look="secondary" busy={busy} onClick={() => void more()}>
          Show older shifts
        </Button>
      )}
    </>
  );
}
