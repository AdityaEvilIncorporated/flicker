import {
  Armchair,
  BellRing,
  Check,
  CircleCheckBig,
  Circle,
  CloudCheck,
  CloudOff,
  ReceiptText,
  RefreshCw,
  TriangleAlert,
} from 'lucide-react';
import { cx } from './cx';

/** Every status is an icon and a word, never colour alone. */
export const STATUSES = {
  free: { word: 'Free', Icon: Circle, look: 'bg-surface-mid text-on-surface' },
  seated: { word: 'Seated', Icon: Armchair, look: 'bg-seated text-on-seated' },
  newOrder: {
    word: 'New order',
    Icon: BellRing,
    look: 'bg-new-order text-on-new-order',
  },
  ready: { word: 'Ready', Icon: CircleCheckBig, look: 'bg-ready text-on-ready' },
  billDue: {
    word: 'Bill due',
    Icon: ReceiptText,
    look: 'bg-bill-due text-on-bill-due',
  },
  paid: { word: 'Paid', Icon: Check, look: 'bg-paid text-on-paid' },
  overdue: {
    word: 'Overdue',
    Icon: TriangleAlert,
    look: 'bg-overdue text-on-overdue',
  },
  synced: {
    word: 'Synced',
    Icon: CloudCheck,
    look: 'text-on-surface-variant',
  },
  queued: {
    word: 'Queued',
    Icon: RefreshCw,
    look: 'bg-new-order text-on-new-order',
  },
  offline: {
    word: 'Offline',
    Icon: CloudOff,
    look: 'bg-secondary-container text-on-secondary-container',
  },
};

export type Status = keyof typeof STATUSES;

export function Chip({ status, label }: { status: Status; label?: string }) {
  const { word, Icon, look } = STATUSES[status];
  return (
    <span
      className={cx(
        'inline-flex items-center gap-1.5 rounded-sm px-2 py-1 text-label whitespace-nowrap',
        look,
      )}
    >
      <Icon aria-hidden className="size-4" />
      {label ?? word}
    </span>
  );
}
