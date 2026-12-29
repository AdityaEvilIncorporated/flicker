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
  WARNING,
} from './parts';
import { reasonText, rupees, when } from './words';

function state(record: LocalRecord): { status: Status; label: string } {
  if (record.state === 'waiting') return { status: 'queued', label: 'Waiting' };
  if (record.state === 'stuck') return { status: 'overdue', label: 'Not sent' };
  switch (record.outcome?.status) {
    case 'held':
      return { status: 'overdue', label: 'Held' };
    case 'review':
      return { status: 'overdue', label: 'To check' };
    case 'dismissed':
      return { status: 'free', label: 'Dismissed' };
    default:
      return { status: 'synced', label: 'Sent' };
  }
}

export default function Queue() {
  const { records, status, reload } = useLocalRecords();
  const kinds = useRecordKinds();
  const names = useStaffNames();
  const [sending, setSending] = useState(false);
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

  return (
    <>
      <p role="status" className="text-on-surface-variant">
        {status.waiting + status.stuck === 0
          ? 'Everything on this device has reached the server.'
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
                  {record.state === 'stuck' && (
                    <span className="block">{reasonText(record.outcome?.reason)}</span>
                  )}
                </span>
                <Chip {...state(record)} />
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
