import type { QrView } from '@flicker/station/qr';
import { ErrorState, Loading } from '@flicker/ui';
import { useEffect, useState } from 'react';
import { offline } from '../offline/client';
import { useOfflineStatus } from '../offline/SyncBadge';
import { loadRecords, type RecordsModule } from './kinds';
import { rupees } from './words';

export function useRecordKinds() {
  const [kinds, setKinds] = useState<Required<RecordsModule>>();
  useEffect(() => void loadRecords().then(setKinds), []);
  return kinds;
}

/**
 * This device's own records, read again whenever the numbers on the badge change. `null` when this
 * browser keeps none, such as an owner signed in by email.
 */
export function useLocalRecords() {
  const status = useOfflineStatus();
  const [records, setRecords] = useState<Awaited<ReturnType<typeof offline.records>> | null>();
  const [turn, setTurn] = useState(0);
  const { waiting, stuck, syncing, device, attention } = status;
  useEffect(() => {
    let current = true;
    offline.records().then(
      (all) => current && setRecords(all),
      () => current && setRecords(null),
    );
    return () => void (current = false);
  }, [waiting, stuck, syncing, device, attention, turn]);
  return { records, status, reload: () => setTurn((n) => n + 1) };
}

/** Names of the staff this device knows, for records that carry only an id. */
export function useStaffNames() {
  const [names, setNames] = useState<ReadonlyMap<string, string>>(new Map());
  useEffect(() => {
    void offline.people().then(
      (people) => setNames(new Map(people.map((p) => [p.staffId, p.name]))),
      () => undefined,
    );
  }, []);
  return names;
}

/** For a page that works only on a device of the restaurant. */
export function NotADevice() {
  return (
    <ErrorState title="This browser keeps no records">
      Only a phone or till that the owner has set up for staff can do this.
    </ErrorState>
  );
}

export const Busy = () => <Loading rows={2} />;

export function ViewLines({ view }: { view: QrView }) {
  if (view.lines.length === 0 && view.totalPaise === undefined) return null;
  return (
    <ul className="divide-y divide-outline-variant border-t border-outline-variant">
      {view.lines.map((line, n) => (
        <li key={n} className="flex justify-between gap-3 py-2">
          <span className="min-w-0 break-words">{line.text}</span>
          {line.amountPaise !== undefined && (
            <span className="shrink-0 font-semibold">{rupees(line.amountPaise)}</span>
          )}
        </li>
      ))}
      {view.totalPaise !== undefined && (
        <li className="flex justify-between gap-3 py-2 text-title">
          <span>Total</span>
          <span>{rupees(view.totalPaise)}</span>
        </li>
      )}
    </ul>
  );
}

export const CARD = 'rounded-md border border-outline-variant bg-surface-bright p-4';
export const WARNING =
  'rounded-md border border-secondary bg-secondary-container p-3 text-on-secondary-container';
export const BUTTON_LINK =
  'inline-flex min-h-touch items-center justify-center gap-2 rounded border border-outline bg-surface-bright px-4 py-2 text-label-lg';
