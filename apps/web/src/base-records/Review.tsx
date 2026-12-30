import { callServer, useServer } from '@flicker/dock-sdk/ui';
import { Button, Chip, Dialog, Empty } from '@flicker/ui';
import { useState } from 'react';
import { Failure, useSend, Waiting } from '../base/parts';
import { offline } from '../offline/client';
import { describe } from './kinds';
import { Busy, CARD, useLocalRecords, useRecordKinds, useStaffNames, ViewLines } from './parts';
import { reasonText, stuckText, when } from './words';

interface Held {
  id: string;
  kind: string;
  status: 'held' | 'review';
  reason: string | null;
  staffId: string;
  madeAt: string;
  body: string | null;
}
type Decision = 'accept' | 'dismiss' | 'seen';

function read(body: string | null): unknown {
  try {
    return body === null ? undefined : JSON.parse(body);
  } catch {
    return undefined;
  }
}

export default function Review() {
  const { data, error, reload } = useServer<{ mayDecide: boolean; records: Held[] }>(
    '/api/sync/records',
  );
  const { records, status } = useLocalRecords();
  const kinds = useRecordKinds();
  const names = useStaffNames();
  const [dismissing, setDismissing] = useState<Held>();
  const { busy, error: failed, send, setError } = useSend();

  if (kinds === undefined || records === undefined) return <Busy />;
  // What the server never took: it is only on this device.
  const stuck = (records ?? []).filter((r) => r.state === 'stuck');

  const decide = (record: Held, decision: Decision) =>
    void send(async () => {
      const result = await callServer<{ status: string; reason?: string }>(
        `/api/sync/records/${record.id}/decide`,
        { method: 'POST', body: { decision } },
      );
      reload();
      void offline.refresh().catch(() => undefined);
      if (decision === 'accept' && result.status === 'held') {
        setError(`It is still held. ${reasonText(result.reason, kinds.reasonsOf(record.kind))}`);
      }
    });

  return (
    <>
      <Failure>{failed}</Failure>
      {stuck.map((record) => {
        const view = describe(record.kind, record.body, kinds.kinds);
        const who = names.get(record.staffId);
        return (
          <article
            key={record.id}
            aria-label={view.title}
            className={`${CARD} flex flex-col gap-2`}
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 className="text-title">{view.title}</h2>
                <p className="text-on-surface-variant">
                  {when(record.madeAt)}
                  {who && ` · ${who}`} · only on this device
                </p>
              </div>
              <Chip status="overdue" label="Not sent" />
            </div>
            <p>{stuckText(record.outcome?.reason, kinds.reasonsOf(record.kind))}</p>
            <ViewLines view={view} />
            <Button
              look="secondary"
              disabled={busy}
              onClick={() => void send(() => offline.markSeen(record.id))}
            >
              Mark as seen
            </Button>
            <p className="text-on-surface-variant">It stays in the list of records here.</p>
          </article>
        );
      })}
      {data === undefined ? (
        <Waiting error={error} retry={() => reload()} />
      ) : (
        <>
          {data.records.length === 0 && stuck.length === 0 && (
            <Empty title="Nothing to check">
              Records that the server could not apply show here.
            </Empty>
          )}
          {data.records.map((record) => {
            const view = describe(record.kind, read(record.body), kinds.kinds);
            const who = names.get(record.staffId);
            return (
              <article
                key={record.id}
                aria-label={view.title}
                className={`${CARD} flex flex-col gap-2`}
              >
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <h2 className="text-title">{view.title}</h2>
                    <p className="text-on-surface-variant">
                      {when(record.madeAt)}
                      {who && ` · ${who}`}
                    </p>
                  </div>
                  <Chip status="overdue" label={record.status === 'held' ? 'Held' : 'To check'} />
                </div>
                <p>
                  {record.status === 'held' ? 'Not applied. ' : 'Saved. '}
                  {reasonText(record.reason, kinds.reasonsOf(record.kind))}
                </p>
                <ViewLines view={view} />
                {data.mayDecide && record.status === 'held' && (
                  <div className="grid grid-cols-2 gap-3">
                    <Button look="secondary" disabled={busy} onClick={() => setDismissing(record)}>
                      Dismiss
                    </Button>
                    <Button disabled={busy} onClick={() => decide(record, 'accept')}>
                      Accept
                    </Button>
                  </div>
                )}
                {data.mayDecide && record.status === 'review' && (
                  <Button look="secondary" disabled={busy} onClick={() => decide(record, 'seen')}>
                    Mark as checked
                  </Button>
                )}
              </article>
            );
          })}
          {!data.mayDecide && data.records.length > 0 && (
            <p className="text-on-surface-variant">A manager decides what happens to these.</p>
          )}
          {!status.online && <p role="status">No connection. This list may be old.</p>}
        </>
      )}
      <Dialog
        open={dismissing !== undefined}
        onClose={() => setDismissing(undefined)}
        title="Dismiss this record?"
        actions={
          <>
            <Button look="secondary" onClick={() => setDismissing(undefined)}>
              Keep it
            </Button>
            <Button
              look="danger"
              onClick={() => {
                if (dismissing) decide(dismissing, 'dismiss');
                setDismissing(undefined);
              }}
            >
              Dismiss record
            </Button>
          </>
        }
      >
        <p>It will never be applied. It stays in the records.</p>
      </Dialog>
    </>
  );
}
