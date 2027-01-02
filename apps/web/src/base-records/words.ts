/** Plain words for the codes that records, refusals and the activity log carry. */

import { reasonText } from '@flicker/dock-sdk/ui';
import { rupees } from '../rupees';

export { reasonText, rupees };

const KINDS: Record<string, string> = {
  'bar.count': 'Bottles counted',
  'bar.round': 'Drinks poured',
  'billing.bill.issue': 'New bill',
  'billing.bill.split': 'Bill split',
  'billing.charge.off': 'Service charge taken off',
  'punch-card.stamp.give': 'Punch card stamp',
  'orders.order.add': 'New order',
  'orders.order.add_lines': 'Items added to an order',
  'orders.order.cancel': 'Order cancelled',
  'orders.order.mark_paid': 'Order marked paid',
  'orders.order.set_stage': 'Order status',
  'kitchen.ticket.add': 'Kitchen ticket',
  'kitchen.items.cook': 'Cooking status',
  'kitchen.items.serve': 'Food served',
  'kitchen.course.start': 'Course started',
  'kitchen.order.told': 'Kitchen told',
  'printing.bill.printed': 'Bill printed',
  'printing.kitchen.printed': 'Kitchen slip printed',
  'tables.sitting.seat': 'Party seated',
  'tables.sitting.move': 'Party moved',
  'tables.sitting.merge': 'Tables joined',
  'tables.sitting.free': 'Table freed',
  'stock.count': 'Stock count',
  'stock.waste': 'Wastage',
  'delivery.add': 'Delivery',
  'delivery.end': 'End of a run',
};

export const kindLabel = (kind: string): string => KINDS[kind] ?? 'Saved record';

const ACTIONS: Record<string, string> = {
  'bar.bill_made': 'Bar bill made',
  'bar.bill_paid': 'Bar bill paid',
  'bar.bill_void': 'Bar bill voided',
  'bar.bottles_received': 'Bottles received',
  'bar.counted': 'Bottles counted',
  'bar.drink_archived': 'Drink taken off the bar list',
  'bar.drink_removed': 'Drink taken off a tab',
  'bar.drink_saved': 'Drink saved',
  'bar.dry_day_added': 'Dry day added',
  'bar.dry_day_removed': 'Dry day removed',
  'bar.rules_saved': 'Bar rules changed',
  'bar.spilled': 'Breakage or spill noted',
  'bar.tab_opened': 'Bar tab opened',
  'accounts.bill_charged': 'Bill put on a customer’s account',
  'accounts.bill_taken_off': 'Bill taken off a customer’s account',
  'accounts.downloaded': 'File for the accountant downloaded',
  'accounts.entry_taken_back': 'Entry on a customer’s account taken back',
  'accounts.expense_added': 'Expense added',
  'accounts.expense_taken_back': 'Expense taken back',
  'accounts.limit_set': 'Customer’s limit changed',
  'accounts.owed_added': 'Sum added to what a customer owes',
  'accounts.paid': 'Customer paid what they owed',
  'stock.counted': 'Stock counted',
  'stock.item_archived': 'Stock item taken off the list',
  'stock.item_changed': 'Stock item changed',
  'stock.items_added': 'Stock items added',
  'stock.purchase_added': 'Purchase added',
  'stock.purchase_taken_back': 'Purchase taken back',
  'stock.recipe_saved': 'Recipe saved',
  'stock.wasted': 'Wastage recorded',
  'attendance.added': 'Hours added by hand',
  'attendance.file_added': 'Hours added from a file',
  'attendance.fixed': 'Hours corrected',
  'attendance.point_off': 'Check-in device turned off',
  'attendance.point_on': 'Check-in device turned on',
  'attendance.removed': 'Hours removed',
  'attendance.roster_published': 'Roster published',
  'attendance.tips_shared': 'Tips shared out',
  'delivery.added': 'Delivery added',
  'delivery.changed': 'Delivery changed',
  'delivery.sent': 'Delivery sent out',
  'delivery.delivered': 'Delivered',
  'delivery.came_back': 'Delivery came back',
  'delivery.cancelled': 'Delivery cancelled',
  'delivery.reopened': 'Delivery on its way again',
  'delivery.cash_handed_in': 'Rider’s cash handed in',
  'delivery.payout_added': 'App payout added',
  'delivery.payout_removed': 'App payout removed',
  'bills.issue': 'Bill made',
  'bills.service_charge_added': 'Service charge added',
  'bills.service_charge_removed': 'Service charge taken off',
  'bills.tax_changed': 'Tax settings changed',
  'agreement.accepted': 'Agreement accepted',
  'bills.void': 'Bill voided',
  'codes.replaced': 'Printed codes replaced',
  'codes.retired': 'Printed code retired',
  'credit.paid_out': 'Prepaid credit paid out',
  'credit.sold': 'Prepaid credit sold',
  'credit.undone': 'Prepaid credit entry undone',
  'credit.used': 'Paid with prepaid credit',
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
  'legal.change_asked': 'Legal details change asked',
  'legal.changed': 'Legal details changed',
  'games.begun': 'Game started',
  'games.card_given': 'Scratch card given',
  'games.changed': 'Game changed',
  'games.guest_noted': 'Bill added to a guest’s games',
  'games.guest_removed': 'Bill removed from a guest’s games',
  'games.prize_given': 'Prize handed over',
  'offers.added': 'Offer added',
  'offers.changed': 'Offer changed',
  'meals.given_again': 'Second meal at one time of day',
  'meals.paused': 'Meal plan paused',
  'meals.plan_changed': 'Meal plan on offer changed',
  'meals.plan_ended': 'Meal plan ended early',
  'meals.plan_sold': 'Meal plan paid',
  'meals.resumed': 'Meal plan goes on',
  'meals.taken_back': 'Meal taken back',
  'orders.cancel_accepted': 'Accepted order cancelled',
  'orders.practice_cancelled': 'Practice order cancelled',
  'orders.practice_line_cancelled': 'Practice order line cancelled',
  'orders.practice_marked_paid': 'Practice order marked paid',
  'orders.take': 'Order taken',
  'payments.given_back': 'Money given back',
  'payments.reverse': 'Refund',
  'payments.taken': 'Payment taken',
  'payments.undone': 'Payment taken back',
  'payments.upi_changed': 'UPI ID changed',
  'catering.entry_taken_back': 'Catering payment taken back',
  'catering.event_added': 'Catering event added',
  'catering.event_cancelled': 'Catering event cancelled',
  'catering.money_returned': 'Catering money given back',
  'catering.money_taken': 'Catering payment noted',
  'catering.quote_sent': 'Catering quote sent',
  'follow_ups.assistant_changed': 'Automatic answers changed',
  'follow_ups.birthday_changed': 'Guest’s birthday changed',
  'follow_ups.message_changed': 'Message to guests changed',
  'follow_ups.message_sent': 'Message sent to a guest',
  'follow_ups.offer_begun': 'Offer sent to guests',
  'follow_ups.offer_stopped': 'Offer to guests stopped',
  'follow_ups.rules_changed': 'Rules for messages changed',
  'follow_ups.visit_noted': 'Guest’s visit noted',
  'points.guest_noted': 'Bill added to a guest’s points',
  'points.guest_removed': 'Bill removed from a guest’s points',
  'points.rules_changed': 'Points rules changed',
  'platform.approved': 'Restaurant approved',
  'platform.data_viewed': 'Data viewed by support',
  'platform.more_days': 'More days to pay given',
  'platform.ordering_started': 'Ordering in the app turned on again by our team',
  'platform.ordering_stopped': 'Ordering in the app turned off by our team',
  'platform.plan_changed': 'Plan changed',
  'platform.messages_changed': 'Monthly limit for WhatsApp messages changed by our team',
  'platform.read_only': 'Paid features read-only until paid',
  'platform.removal_cancelled': 'Feature kept after all',
  'platform.removal_planned': 'Last day of a feature set',
  'prices.override': 'Price changed',
  'printing.copy_asked': 'Copy of a slip printed',
  'printing.logo_changed': 'Logo on bills changed',
  'printing.printer_added': 'Printer added',
  'printing.printer_changed': 'Printer changed',
  'printing.printer_removed': 'Printer removed',
  'printing.settings_changed': 'Printing choices changed',
  'qr.practice_order_accepted': 'Practice QR order accepted',
  'qr.practice_order_cancelled': 'Practice QR order cancelled',
  'qr.practice_order_marked_paid': 'Practice QR order marked paid',
  'qr.practice_order_rejected': 'Practice QR order rejected',
  'qr.practice_order_scanned': 'Practice QR order read from a phone',
  'qr.practice_place_freed': 'Practice code freed',
  'rewards.birthday_given': 'Birthday treat given',
  'rewards.taken_back': 'Reward taken back',
  'rewards.used': 'Reward used',
  'settings.changed': 'Settings changed',
  'sign_in.ended_everywhere': 'Signed out everywhere',
  'sign_in.recovery_codes_renewed': 'New recovery codes made',
  'sign_in.two_step_off': 'Two-step sign-in turned off',
  'sign_in.two_step_on': 'Two-step sign-in turned on',
  'menu.left_out': 'Dish left out at an outlet',
  'menu.outlet_price_set': 'Price of an outlet changed',
  'menu.put_back': 'Dish sold again at an outlet',
  'outlets.added': 'Outlet added',
  'outlets.closed': 'Outlet closed',
  'outlets.renamed': 'Outlet renamed',
  'outlets.reopened': 'Outlet opened again',
  'reports.downloaded': 'Report downloaded as Excel',
  'shifts.cash_moved': 'Petty cash or cash to the safe',
  'shifts.closed': 'Shift closed',
  'shifts.event_added': 'Event added to totals',
  'shifts.event_removed': 'Event removed from totals',
  'shifts.handed_over': 'Cash handed over',
  'shifts.handover_undone': 'Handover taken back',
  'shifts.move_undone': 'Petty cash taken back',
  'shifts.opened': 'Shift opened',
  'shifts.reason_given': 'Cash difference explained',
  'staff.added': 'Staff added',
  'tables.practice_bill_marked': 'Practice bill marked',
  'tables.practice_closed_unpaid': 'Practice table closed unpaid',
  'tables.practice_merged': 'Practice tables joined',
  'sync.accepted': 'Held record accepted',
  'sync.dismissed': 'Held record dismissed',
  'sync.seen': 'Record marked as checked',
  'staff.approval_given': 'Manager PIN given',
  'staff.changed': 'Staff changed',
  'stamps.birthday_changed': 'Birthday on a punch card changed',
  'stamps.given': 'Stamp given',
  'stamps.rules_changed': 'Punch card changed',
  'stamps.taken_back': 'Stamp taken back',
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

/** A refusal that came without a reason: nearly always another record under the same id. */
export const stuckText = (
  reason: string | undefined,
  own?: Readonly<Record<string, string>>,
): string =>
  reason
    ? reasonText(reason, own)
    : 'The server refused it: it has something else saved as this record. Check what is there, and enter this again if it is missing.';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** "unitPricePaise" reads as "unit price". */
const label = (key: string) =>
  key
    .replace(/Paise$/, '')
    .replaceAll(/([a-z])([A-Z])/g, '$1 $2')
    .toLowerCase();

function fields(value: unknown, key: string): string[] {
  if (value === null || value === undefined || value === '') return [];
  if (Array.isArray(value)) return value.flatMap((v) => fields(v, key));
  if (typeof value === 'object') {
    return Object.entries(value).flatMap(([k, v]) => fields(v, k));
  }
  const text = String(value);
  if (UUID.test(text)) return [];
  const shown = key.endsWith('Paise') && typeof value === 'number' ? rupees(value) : text;
  return [`${label(key)}: ${shown}`];
}

/**
 * What is in a record that no feature here can describe, so that a person can still read it and
 * enter it again. One line for each entry of a list, without the ids.
 */
export function plainLines(body: unknown): { text: string }[] {
  if (typeof body !== 'object' || body === null) return [];
  return Object.entries(body).flatMap(([key, value]) => {
    const found = Array.isArray(value)
      ? value.map((entry) => fields(entry, key).join(', '))
      : fields(value, key);
    return found.filter(Boolean).map((text) => ({ text }));
  });
}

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
