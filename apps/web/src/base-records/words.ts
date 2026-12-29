/** Plain words for the codes that records, refusals and the activity log carry. */

const REASONS: Record<string, string> = {
  accepted_differently:
    'Someone else accepted this diner’s order differently. Theirs counts, and this one stays here.',
  approval_missing: 'It needs a manager’s PIN.',
  device_removed: 'The device that made it was removed.',
  dock_off: 'That feature is switched off.',
  failed: 'The server could not apply it.',
  invalid: 'The server could not understand it.',
  kind_unknown: 'The server does not know this kind of record yet.',
  missing_record: 'What it belongs to is not there.',
  not_allowed: 'The person is not allowed to do this now.',
  paid_twice: 'It may have been paid twice.',
  person_unknown: 'The person has left or has a new PIN.',
  sold_out: 'Something in it was sold out.',
  table_closed: 'The table was already closed.',
  token_twice: 'Two orders got the same token number.',
  unreadable: 'It could not be read. It is sent again later.',
  wrong_time: 'The device’s clock was wrong.',
  a_code: 'It was taken in from a code.',
};

export const reasonText = (reason: string | undefined | null): string =>
  (reason ? REASONS[reason] : undefined) ?? 'Look at it before going on.';

const KINDS: Record<string, string> = {
  'orders.order.add': 'New order',
  'orders.order.add_lines': 'Items added to an order',
  'orders.order.mark_paid': 'Order marked paid',
  'orders.order.set_stage': 'Order status',
};

export const kindLabel = (kind: string): string => KINDS[kind] ?? 'Saved record';

const ACTIONS: Record<string, string> = {
  'bills.void': 'Bill voided',
  'codes.replaced': 'Printed codes replaced',
  'codes.retired': 'Printed code retired',
  'customer.added': 'Customer added',
  'customer.changed': 'Customer changed',
  'customer.deleted': 'Customer deleted',
  'customer.phone_shown': 'Customer phone number shown',
  'device.added': 'Device added',
  'device.changed': 'Device changed',
  'device.removed': 'Device removed',
  'device.set_up_again': 'Device set up again',
  'discounts.give': 'Discount given',
  'dock.approved': 'Feature approved',
  'dock.switch_asked': 'Feature switch asked',
  'dock.switched': 'Feature switched',
  'export.started': 'Data downloaded',
  'orders.cancel_accepted': 'Accepted order cancelled',
  'orders.take': 'Order taken',
  'payments.reverse': 'Payment reversed',
  'prices.override': 'Price changed',
  'settings.changed': 'Settings changed',
  'sign_in.ended_everywhere': 'Signed out everywhere',
  'staff.added': 'Staff added',
  'sync.accepted': 'Held record accepted',
  'sync.dismissed': 'Held record dismissed',
  'sync.seen': 'Record marked as checked',
  'staff.approval_given': 'Manager PIN given',
  'staff.changed': 'Staff changed',
  'staff.own_pin_changed': 'PIN changed',
  'staff.owner_pin_reset': 'Owner PIN reset',
};

/** A dock's newer action still reads as words: `menu.item.sold_out` becomes "Menu item sold out". */
export function actionText(action: string): string {
  const known = ACTIONS[action];
  if (known) return known;
  const words = action.replaceAll(/[._]/g, ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export const rupees = (paise: number): string =>
  `₹${(paise / 100).toLocaleString('en-IN', {
    minimumFractionDigits: paise % 100 === 0 ? 0 : 2,
    maximumFractionDigits: 2,
  })}`;

const IST = 'Asia/Kolkata';
const dayOf = (at: Date) => at.toLocaleDateString('en-CA', { timeZone: IST });

/** "20:34" today, "28 Dec, 20:34" before that. India time, like every bill. */
export function when(iso: string, now = new Date()): string {
  const at = new Date(iso);
  const time = at.toLocaleTimeString('en-GB', {
    timeZone: IST,
    hour: '2-digit',
    minute: '2-digit',
  });
  if (dayOf(at) === dayOf(now)) return time;
  const day = at.toLocaleDateString('en-GB', { timeZone: IST, day: 'numeric', month: 'short' });
  return `${day}, ${time}`;
}
