import type { Order } from '../staff/model';

export const PREORDERS_HREF = '#/d/orders/preorders';
export const NEW_PREORDER_HREF = '#/d/orders/pad/preorder';

export type Preorder = Order & {
  /** Sent by a diner, and nobody here has said yes. */
  waiting: boolean;
  customerName: string | null;
  /** What the diner typed. */
  guestName: string | null;
};

const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' });
const dayName = new Intl.DateTimeFormat('en-IN', {
  weekday: 'short',
  day: 'numeric',
  month: 'short',
  timeZone: 'Asia/Kolkata',
});
const time = new Intl.DateTimeFormat('en-IN', {
  hour: 'numeric',
  minute: '2-digit',
  timeZone: 'Asia/Kolkata',
});

export function whenText(pickupAt: string | null, now = new Date()): string {
  if (pickupAt === null) return 'As soon as possible';
  const at = new Date(pickupAt);
  const tomorrow = new Date(now.getTime() + 86_400_000);
  const named =
    day.format(at) === day.format(now)
      ? 'Today'
      : day.format(at) === day.format(tomorrow)
        ? 'Tomorrow'
        : dayName.format(at);
  return `${named} · ${time.format(at)}`;
}

/** Today's and what is overdue, apart from later days. */
export const isForToday = (p: Preorder, now = new Date()): boolean =>
  p.pickupAt === null || day.format(new Date(p.pickupAt)) <= day.format(now);
