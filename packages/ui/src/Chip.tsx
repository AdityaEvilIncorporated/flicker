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
  free: { word: 'Free', Icon: Circle, look: 'bg-free text-on-free border-outline' },
  seated: { word: 'Seated', Icon: Armchair, look: 'bg-seated text-on-seated border-transparent' },
  newOrder: {
    word: 'New order',
    Icon: BellRing,
    look: 'bg-new-order text-on-new-order border-transparent',
  },
  ready: { word: 'Ready', Icon: CircleCheckBig, look: 'bg-ready text-on-ready border-transparent' },
  billDue: {
    word: 'Bill due',
    Icon: ReceiptText,
    look: 'bg-bill-due text-on-bill-due border-transparent',
  },
  paid: { word: 'Paid', Icon: Check, look: 'bg-paid text-on-paid border-transparent' },
  overdue: {
    word: 'Overdue',
    Icon: TriangleAlert,
    look: 'bg-overdue text-on-overdue border-transparent',
  },
  synced: {
    word: 'Synced',
    Icon: CloudCheck,
    look: 'bg-surface-bright text-on-surface border-outline-variant',
  },
  queued: {
    word: 'Queued',
    Icon: RefreshCw,
    look: 'bg-new-order text-on-new-order border-transparent',
  },
  offline: {
    word: 'Offline',
    Icon: CloudOff,
    look: 'bg-secondary-container text-on-secondary-container border-transparent',
  },
};

export type Status = keyof typeof STATUSES;

export function Chip({ status, label }: { status: Status; label?: string }) {
  const { word, Icon, look } = STATUSES[status];
  return (
    <span
      className={cx(
        'inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-label whitespace-nowrap',
        look,
      )}
    >
      <Icon aria-hidden className="size-4" />
      {label ?? word}
    </span>
  );
}
