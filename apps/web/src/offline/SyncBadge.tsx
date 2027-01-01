import type { OfflineStatus } from '@flicker/station/offline';
import { Chip, type Status } from '@flicker/ui';
import { useSyncExternalStore } from 'react';
import { offline } from './client';

export const useOfflineStatus = () => useSyncExternalStore(offline.subscribe, offline.status);

/** The most pressing thing first. */
export function badge(s: OfflineStatus): { status: Status; label: string } | undefined {
  const unsent = s.waiting + s.stuck;
  if (s.device === 'none') return undefined;
  if (s.device === 'removed') return { status: 'overdue', label: 'Device removed' };
  if (s.device === 'needs_setup') return { status: 'overdue', label: 'Set up this device' };
  if (s.stuck > 0) return { status: 'overdue', label: `${unsent} not sent` };
  if (!s.online) {
    return { status: 'offline', label: unsent > 0 ? `Offline, ${unsent} waiting` : 'Offline' };
  }
  if (unsent > 0) return { status: 'queued', label: `${unsent} waiting` };
  if (s.attention > 0) return { status: 'overdue', label: `${s.attention} to check` };
  return { status: 'synced', label: 'Synced' };
}

/** What could go wrong soon, in the words staff read. */
export function warnings(s: OfflineStatus): string[] {
  const out: string[] = [];
  const unsent = s.waiting + s.stuck;
  if (s.leftBehind > 0) {
    out.push(
      `${s.leftBehind} unsent ${s.leftBehind === 1 ? 'record' : 'records'} from before this device was changed. ` +
        'Do not clear this browser. They are sent when that restaurant sets it up again.',
    );
  }
  if (s.device !== 'ready' && s.device !== 'needs_setup') return out;
  if (s.storage === 'nearly_full') {
    out.push('This device is almost full. Free some space, or new records cannot be saved.');
  } else if (s.storage === 'not_kept' && unsent > 0 && !s.online) {
    out.push(
      'Do not clear this browser before the internet is back. Unsent records are only here.',
    );
  }
  if (s.features.state === 'expired') {
    out.push('Connect to the internet to go on working. This device was offline for 14 days.');
  } else if (s.features.state === 'ending' && !s.online) {
    const days = s.features.daysLeft;
    out.push(`Connect to the internet within ${days} ${days === 1 ? 'day' : 'days'}.`);
  }
  return out;
}

/** `link`: after sign-in, the badge opens what it is counting. */
export function SyncBadge({ link = false }: { link?: boolean }) {
  const status = useOfflineStatus();
  const shown = badge(status);
  const check = status.waiting + status.stuck === 0 && status.attention > 0;
  return (
    // A long state takes two lines on a phone, so that the title beside it keeps its words whole.
    <div role="status" aria-label="Sync" className="max-sm:max-w-28 max-sm:**:whitespace-normal">
      {shown &&
        (link ? (
          <a
            href={check ? '#/records/review' : '#/records'}
            className="flex min-h-touch items-center rounded-full"
          >
            <Chip {...shown} />
          </a>
        ) : (
          <Chip {...shown} />
        ))}
    </div>
  );
}

export function OfflineWarnings() {
  const found = warnings(useOfflineStatus());
  if (found.length === 0) return null;
  return (
    <div role="status" aria-label="Warnings" className="mb-4 flex flex-col gap-2 print:hidden">
      {found.map((text) => (
        <p
          key={text}
          className="rounded-md border border-secondary bg-secondary-container p-3 text-on-secondary-container"
        >
          {text}
        </p>
      ))}
    </div>
  );
}
