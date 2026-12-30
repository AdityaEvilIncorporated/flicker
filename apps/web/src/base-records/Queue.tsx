import { callServer } from '@flicker/dock-sdk/ui';
import type { LocalRecord } from '@flicker/station/offline';
import { Button, Chip, Empty, type Status } from '@flicker/ui';
import { QrCode, RefreshCw, ScanLine } from 'lucide-react';
import { useEffect, useState } from 'react';
import { LIST } from '../base/parts';
import { offline } from '../offline/client';
import { describe } from './kinds';
import {
  Busy,
  BUTTON_LINK,
  NotADevice,
  useLocalRecords,
  useRecordKinds,
  useStaffNames,
  ViewLines,
  WARNING,
} from './parts';
import { rupees, stuckText, when } from './words';

/** The most the server lists at once: `LIST_LIMIT` in station/offline/server/service.ts. */
const LIST_LIMIT = 200;

/** What the server says is still open, asked after these records were read. */
interface Open {
  readonly of: readonly LocalRecord[];
  readonly mayDecide: boolean;
  readonly records: readonly { readonly id: string; readonly status: 'held' | 'review' }[];
}

/**
 * The device's own copy never changes once a record is sent, so only the server can say whether
 * one is still held.
 */
function useOpen(records: readonly LocalRecord[] | null | undefined) {
  const [open, setOpen] = useState<Open>();
  useEffect(() => {
    if (!records?.some((r) => r.state === 'sent')) return undefined;
    let current = true;
    void callServer<Omit<Open, 'of'>>('/api/sync/records', { background: true }).then(
      (answer) => current && setOpen({ ...answer, of: records }),
      () => current && setOpen(undefined),
    );
    return () => void (current = false);
  }, [records]);
  // An older answer says nothing about a record that was sent since.
  return open && open.of === records ? open : undefined;
}

function state(
  record: LocalRecord,
  open: Open | undefined,
  me: string | undefined,
): { status: Status; label: string } {
  if (record.state === 'waiting') return { status: 'queued', label: 'Waiting' };
  if (record.state === 'stuck') return { status: 'overdue', label: 'Not sent' };
  if (record.state === 'seen') return { status: 'free', label: 'Not sent, seen' };
  const then = record.outcome?.status;
  if (then === 'dismissed') return { status: 'free', label: 'Dismissed' };
  if (then !== 'held' && then !== 'review') return { status: 'synced', label: 'Sent' };
  const label = then === 'held' ? 'Held' : 'To check';
  const now = open?.records.find((r) => r.id === record.id);
  if (now) return { status: 'overdue', label: now.status === 'held' ? 'Held' : 'To check' };
  // Missing from the list means decided only for someone who would have been shown it.
  const complete =
    open && open.records.length < LIST_LIMIT && (open.mayDecide || record.staffId === me);
  return complete
    ? { status: 'free', label: 'Decided' }
    : { status: 'overdue', label: `${label} when sent` };
}

export default function Queue() {
  const { records, status, reload } = useLocalRecords();
  const kinds = useRecordKinds();
  const names = useStaffNames();
  const [sending, setSending] = useState(false);
  const open = useOpen(records);
  const [me, setMe] = useState<string>();
  useEffect(() => void offline.person().then((p) => setMe(p?.staffId)), []);
  // What waits for a decision is only heard from the server, else up to a minute late.
  useEffect(() => void offline.refresh().catch(() => undefined), []);

  if (records === undefined || kinds === undefined) return <Busy />;
  if (records === null) return <NotADevice />;

  const toCheck = status.attention + status.stuck;
  const sendNow = async () => {
    setSending(true);
    await offline.refresh().catch(() => undefined);
    setSending(false);
    reload();
  };
  const newest = [...records].reverse();
  const refused = records.some((r) => r.state === 'seen');

  return (
    <>
      <p role="status" className="text-on-surface-variant">
        {status.waiting + status.stuck === 0
          ? refused
            ? 'Nothing is waiting. What the server refused is marked below.'
            : 'Everything on this device has reached the server.'
          : `${status.waiting + status.stuck} not yet on the server.`}
        {!status.online && ' No connection.'}
      </p>
      {toCheck > 0 && (
        <div className={`${WARNING} flex items-center justify-between gap-3`}>
          <p>{toCheck === 1 ? '1 record needs a look.' : `${toCheck} records need a look.`}</p>
          <a href="#/records/review" className={BUTTON_LINK}>
            Review
          </a>
        </div>
      )}
      {newest.length === 0 ? (
        <Empty title="Nothing saved here lately">
          Records made on this device show here until a few days after they are sent.
        </Empty>
      ) : (
        <ul aria-label="Records" className={LIST}>
          {newest.map((record) => {
            const view = describe(record.kind, record.body, kinds.kinds);
            return (
              <li key={record.id} className="flex items-start gap-3 px-4 py-3">
                <span className="min-w-0 grow">
                  <span className="block text-title break-words">{view.title}</span>
                  <span className="block break-words text-on-surface-variant">
                    {[
                      when(record.madeAt),
                      names.get(record.staffId),
                      record.received ? 'from a code' : undefined,
                      view.totalPaise === undefined ? undefined : rupees(view.totalPaise),
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </span>
                  {(record.state === 'stuck' || record.state === 'seen') && (
                    <>
                      <span className="block">
                        {stuckText(record.outcome?.reason, kinds.reasonsOf(record.kind))}
                      </span>
                      <ViewLines view={view} />
                    </>
                  )}
                </span>
                <Chip {...state(record, open, me)} />
              </li>
            );
          })}
        </ul>
      )}
      {status.waiting > 0 && (
        <Button
          block
          busy={sending}
          disabled={!status.online}
          icon={<RefreshCw aria-hidden className="size-5" />}
          onClick={() => void sendNow()}
        >
          Send now
        </Button>
      )}
      <div className="grid grid-cols-2 gap-3">
        <a href="#/records/send" className={BUTTON_LINK}>
          <QrCode aria-hidden className="size-5" />
          Send by QR
        </a>
        <a href="#/records/scan" className={BUTTON_LINK}>
          <ScanLine aria-hidden className="size-5" />
          Scan
        </a>
      </div>
    </>
  );
}
