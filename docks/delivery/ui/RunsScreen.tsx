import { useDeviceRecords, useKeptChange, useServer, type ScreenProps } from '@flicker/dock-sdk/ui';
import { Button, Empty, PageHeader, useToast } from '@flicker/ui';
import { useState } from 'react';
import type { EndBody } from '../offline-bodies';
import { BACK_REASONS } from '../rules';
import {
  Group,
  Hint,
  Line,
  OfflineNote,
  PAGE,
  SECOND,
  useRecordId,
  useSaveHere,
  useUnsent,
  useWork,
  Waiting,
} from './common';
import { CashSheet, ReasonSheet } from './DeliveryPage';
import {
  BACK_WORDS,
  END_KIND,
  linesText,
  rupees,
  RUNS_PATH,
  titleOf,
  unsentCount,
  whenText,
  withEnded,
  type Run,
  type Runs,
} from './model';

/** What this person carries now: where to, whom to call and what to collect. */
export default function RunsScreen({ canFinish }: ScreenProps) {
  const { data, error, loadedAt, reload } = useServer<Runs>(RUNS_PATH, {
    ...{ live: true, liveEveryMs: 1_000, keep: true },
  });
  const records = useDeviceRecords();
  useUnsent(() => reload());
  const unsent = unsentCount(records);
  const saveHere = useSaveHere(unsent);
  const changeKept = useKeptChange<Runs>(RUNS_PATH);
  const toast = useToast();

  async function end(run: Run, body: EndBody, id: string) {
    const how = await saveHere(END_KIND, '/runs/end', { ...body, shown: titleOf(run) }, id);
    // The copy on this phone must not keep an address longer than the page does. What is saved here
    // and not sent still shows, from the record itself.
    if (how === 'sent') {
      await changeKept((now) => ({ ...now, runs: now.runs.filter((one) => one.id !== run.id) }));
    }
    toast(how === 'sent' ? 'Saved' : 'Saved on this device');
    reload();
  }

  if (!data) {
    return (
      <div className={PAGE}>
        <PageHeader title="My runs" />
        <Waiting error={error} reload={() => reload()} />
      </div>
    );
  }
  const { runs, ended, heldPaise } = withEnded(data, records);
  return (
    <div className={PAGE}>
      <PageHeader title="My runs" />
      <OfflineNote since={loadedAt}>What you save here sends by itself later.</OfflineNote>
      {runs.length === 0 && (
        <Empty title="Nothing to deliver">A run shows here when it is given to you.</Empty>
      )}
      {runs.map((one) => (
        <RunPanel key={one.id} run={one} canFinish={canFinish} onEnd={end} />
      ))}
      {heldPaise > 0 && (
        <section aria-label="Cash on you">
          <p className="figure text-display">{rupees(heldPaise)}</p>
          <Hint>Cash on you. Hand it in at the counter.</Hint>
        </section>
      )}
      <Group title="Done today" count={ended.length}>
        {ended.map((one) => (
          <Line
            key={one.id}
            name={titleOf(one)}
            under={`${one.step === 'delivered' ? 'Delivered' : 'Came back'}, ${whenText(one.at)}`}
            end={one.cashPaise ? rupees(one.cashPaise) : undefined}
          />
        ))}
      </Group>
    </div>
  );
}

function RunPanel({
  run,
  canFinish,
  onEnd,
}: {
  run: Run;
  canFinish: boolean;
  onEnd: (run: Run, body: EndBody, id: string) => Promise<void>;
}) {
  const [asking, setAsking] = useState<'delivered' | 'back'>();
  const recordId = useRecordId();
  const { run: work, busy } = useWork();
  const end = (body: EndBody) => {
    setAsking(undefined);
    void work(() => onEnd(run, body, recordId(body)));
  };
  const title = titleOf(run);
  return (
    <section aria-label={title} className="panel flex flex-col gap-4 p-4">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-title break-words">{run.name ?? title}</h2>
          {run.name !== null && title !== 'Delivery' && <Hint>{title}</Hint>}
        </div>
        {run.phone !== null && (
          <a href={`tel:${run.phone}`} className={SECOND}>
            Call
          </a>
        )}
      </div>
      {run.address === null ? (
        <Hint>No address here. Ask at the counter.</Hint>
      ) : (
        <p className="text-body-lg break-words whitespace-pre-line">{run.address}</p>
      )}
      {run.phone !== null && <p>{run.phone}</p>}
      {run.lines.length > 0 && <Hint>{linesText(run.lines)}</Hint>}
      <p className="text-title">
        {run.collectPaise === 0 ? 'Paid, collect nothing' : `Collect ${rupees(run.collectPaise)}`}
      </p>
      {canFinish && (
        <div className="grid grid-cols-2 gap-3">
          <Button look="secondary" disabled={busy} onClick={() => setAsking('back')}>
            Came back
          </Button>
          <Button busy={busy} onClick={() => setAsking('delivered')}>
            Delivered
          </Button>
        </div>
      )}
      {asking === 'delivered' && (
        <CashSheet
          collectPaise={run.collectPaise}
          busy={busy}
          onClose={() => setAsking(undefined)}
          onSave={(cashPaise) => end({ step: 'delivered', deliveryId: run.id, cashPaise })}
        />
      )}
      {asking === 'back' && (
        <ReasonSheet
          title="Why does it come back?"
          reasons={BACK_REASONS.map((value) => ({ value, label: BACK_WORDS[value] }))}
          action="Bring it back"
          onClose={() => setAsking(undefined)}
          onSave={(reason) => end({ step: 'came_back', deliveryId: run.id, reason })}
        />
      )}
    </section>
  );
}
